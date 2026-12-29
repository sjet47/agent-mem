import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { resolveClaudeMemoryConfig } from "../core/claude-memory.mjs";
import { memoryRootFor } from "../core/git-root.mjs";
import {
	parseIndex,
	removeIndexEntriesForFile,
	splitFrontmatter,
	topicMatchText,
} from "../core/memory-index.mjs";
import {
	deleteTopic,
	isSafeMemoryFilename,
	loadTopics,
	resolveInside,
} from "../core/memory-store.mjs";
import { claudeSlugFor, memoryDirFor, memoryRootLabel } from "../core/paths.mjs";
import { prepareMemory } from "../core/prepare.mjs";
import { buildMemoryPrompt, MEMORY_INDEX_HEADER, SNAPSHOT_TRUNCATED } from "../core/prompt.mjs";
import {
	AUTO_MEMORY_SLUG,
	deleteMemory,
	getMemory,
	listMemories,
	listProjects,
	resolveSlugToPath,
} from "../core/projects.mjs";
import {
	baselineFromSnapshot,
	escapeFrameBody,
	MemoryRefreshTracker,
	probeIndex,
} from "../core/refresh.mjs";

function withTempDir(fn) {
	const dir = mkdtempSync(join(tmpdir(), "agent-mem-core-test-"));
	try {
		return fn(dir);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
}

describe("core/paths & claude-memory", () => {
	it("matches Claude Code slug rules for normal and >200-char paths", () => {
		assert.equal(claudeSlugFor("/home/sjet/repo/agent-mem"), "-home-sjet-repo-agent-mem");
		const longPath = "/" + "segment/".repeat(35) + "leaf";
		const slug = claudeSlugFor(longPath);
		assert.ok(slug.length > 201);
		assert.match(slug.slice(200), /^-[0-9a-z]+$/);
		assert.equal(memoryRootLabel("/home/sjet/repo/agent-mem", "/home/sjet"), "~/repo/agent-mem");
	});

	it("honors CLAUDE_CONFIG_DIR and autoMemoryDirectory", () => {
		withTempDir((tmp) => {
			const claudeDir = join(tmp, "claude-cfg");
			mkdirSync(claudeDir, { recursive: true });
			writeFileSync(
				join(claudeDir, "settings.json"),
				JSON.stringify({ autoMemoryDirectory: "~/shared-mem" }),
				"utf8",
			);
			const cfg = resolveClaudeMemoryConfig({ CLAUDE_CONFIG_DIR: claudeDir }, tmp);
			assert.equal(cfg.configDir, claudeDir);
			assert.equal(cfg.autoMemoryDirectory, join(tmp, "shared-mem"));
			assert.equal(memoryDirFor(cfg, "/any/project"), join(tmp, "shared-mem"));
		});
	});
});

describe("core/git-root", () => {
	it("shares main checkout root across linked git worktrees and subdirs", () => {
		withTempDir((tmp) => {
			const mainRepo = join(tmp, "main-repo");
			const subDir = join(mainRepo, "nested", "dir");
			const wtDir = join(tmp, "linked-wt");
			mkdirSync(subDir, { recursive: true });
			execFileSync("git", ["init", "-b", "main"], { cwd: mainRepo, stdio: "ignore" });
			execFileSync("git", ["config", "user.email", "test@example.com"], { cwd: mainRepo });
			execFileSync("git", ["config", "user.name", "Test"], { cwd: mainRepo });
			writeFileSync(join(mainRepo, "README.md"), "hello\n", "utf8");
			execFileSync("git", ["add", "README.md"], { cwd: mainRepo });
			execFileSync("git", ["commit", "-m", "init"], { cwd: mainRepo, stdio: "ignore" });
			execFileSync("git", ["worktree", "add", "-b", "feat", wtDir], { cwd: mainRepo, stdio: "ignore" });

			assert.equal(memoryRootFor(mainRepo), mainRepo);
			assert.equal(memoryRootFor(subDir), mainRepo);
			assert.equal(memoryRootFor(wtDir), mainRepo);

			const nonGit = join(tmp, "plain");
			mkdirSync(nonGit, { recursive: true });
			assert.equal(memoryRootFor(nonGit), nonGit);
		});
	});
});

describe("core/prompt & prepare", () => {
	it("omits index header on empty snapshot, bounds snapshot on maxChars, and omits scratchpad", () => {
		const empty = buildMemoryPrompt("/mem/dir", "");
		assert.ok(empty.includes("/mem/dir"));
		assert.ok(!empty.includes(MEMORY_INDEX_HEADER));
		assert.ok(!empty.includes("# Scratchpad"));
		assert.ok(!empty.includes("SCRATCHPAD"));

		const leading = buildMemoryPrompt("/mem/dir", "- [A](a.md) — hook", {
			leadingBlankLine: true,
			maxChars: 8,
		});
		assert.ok(leading.startsWith("\n\n# Memory"));
		assert.ok(leading.includes(SNAPSHOT_TRUNCATED));
	});

	it("creates memory dir and MEMORY.md idempotently", () => {
		withTempDir((tmp) => {
			const dir = join(tmp, "mem");
			const first = prepareMemory(dir);
			assert.equal(first.snapshot, "");
			assert.ok(first.stat);
			assert.ok(existsSync(join(dir, "MEMORY.md")));

			writeFileSync(join(dir, "MEMORY.md"), "- [Note](note.md) — hi\n", "utf8");
			const second = prepareMemory(dir);
			assert.equal(second.snapshot, "- [Note](note.md) — hi\n");
		});
	});
});

describe("core/memory-index, memory-store & projects", () => {
	it("parses nested and flat frontmatter, index lines, and rejects unsafe filenames", () => {
		const nested = splitFrontmatter(
			"---\nname: ask-behavior\ndescription: Ask behavior\nmetadata:\n  type: feedback\n  modified: 2026-12-20T10:00:00Z\n---\nBody.",
		);
		assert.equal(nested.frontmatter?.type, "feedback");
		assert.equal(nested.frontmatter?.description, "Ask behavior");
		assert.equal(nested.body, "Body.");

		const flat = splitFrontmatter("---\nname: x\ntype: PROJECT\n---\nText.");
		assert.equal(flat.frontmatter?.type, "project");

		const raw = "# Memory\n\n- [Alpha](alpha.md) — one\n- [Ext](https://example.com) — skip\n";
		const parsed = parseIndex(raw);
		assert.equal(parsed.length, 1);
		assert.equal(parsed[0].file, "alpha.md");
		assert.ok(topicMatchText(parsed[0]).includes("one"));

		const removed = removeIndexEntriesForFile(raw, "alpha.md");
		assert.equal(removed.removedCount, 1);
		assert.ok(!removed.content.includes("alpha.md"));

		assert.equal(isSafeMemoryFilename("ok.md"), true);
		assert.equal(isSafeMemoryFilename("sub/ok.md"), true);
		assert.equal(isSafeMemoryFilename("MEMORY.md"), false);
		assert.equal(isSafeMemoryFilename("../escape.md"), false);
		assert.equal(resolveInside("/mem", "MEMORY.md"), undefined);
	});

	it("discovers projects, resolves wikilinks, handles symlinks, and deletes atomically", () => {
		withTempDir((tmp) => {
			const claudeDir = join(tmp, "claude");
			const proj = join(tmp, ".dot-dir", "my-repo");
			mkdirSync(proj, { recursive: true });
			const slug = claudeSlugFor(proj);
			assert.equal(resolveSlugToPath(slug), proj);

			const memDir = join(claudeDir, "projects", slug, "memory");
			mkdirSync(memDir, { recursive: true });
			writeFileSync(
				join(memDir, "MEMORY.md"),
				"- [Rule](rule.md) — test rule\n- [Gone](gone.md) — missing\n",
				"utf8",
			);
			writeFileSync(
				join(memDir, "rule.md"),
				"---\nname: rule\ndescription: Validation rule\nmetadata:\n  type: feedback\n---\nSee [[orphan]] and [[later]].\n",
				"utf8",
			);
			writeFileSync(
				join(memDir, "orphan.md"),
				"---\nname: orphan\ntype: project\n---\nKeyword: quantum-otter.\n",
				"utf8",
			);

			const outside = join(tmp, "outside.md");
			writeFileSync(outside, "---\nname: linked\ntype: reference\n---\nLinked.\n", "utf8");
			symlinkSync(outside, join(memDir, "linked.md"));

			const topics = loadTopics(memDir);
			assert.equal(topics.length, 4);
			assert.equal(topics[0].type, "feedback");
			assert.equal(topics[0].hasFrontmatter, true);
			assert.equal(topics[1].exists, false);

			const { projects, defaultSlug } = listProjects({
				env: { CLAUDE_CONFIG_DIR: claudeDir },
				home: tmp,
				activeCwd: proj,
			});
			assert.equal(defaultSlug, slug);
			const project = projects[0];
			assert.equal(project.memoryCount, 4);

			const search = listMemories(project, { query: "quantum-otter" });
			assert.equal(search.memories.length, 1);
			assert.equal(search.memories[0].filename, "orphan.md");

			const detail = getMemory(project, "rule.md");
			assert.equal(detail.memory.wikilinks.length, 2);
			assert.equal(detail.memory.wikilinks[0].exists, true);
			assert.equal(detail.memory.wikilinks[1].exists, false);

			const delLink = deleteMemory(project, "linked.md");
			assert.equal(delLink.deleted, true);
			assert.equal(existsSync(join(memDir, "linked.md")), false);
			assert.ok(existsSync(outside));

			const delTopicRes = deleteTopic(memDir, topics[0]);
			assert.equal(delTopicRes.ok, true);
			assert.equal(existsSync(join(memDir, "rule.md")), false);
			assert.ok(!readFileSync(join(memDir, "MEMORY.md"), "utf8").includes("rule.md"));
		});
	});

	it("supports autoMemoryDirectory single-project mode", () => {
		withTempDir((tmp) => {
			const claudeDir = join(tmp, "claude");
			const autoDir = join(tmp, "shared");
			mkdirSync(claudeDir, { recursive: true });
			mkdirSync(autoDir, { recursive: true });
			writeFileSync(
				join(claudeDir, "settings.json"),
				JSON.stringify({ autoMemoryDirectory: autoDir }),
				"utf8",
			);
			writeFileSync(join(autoDir, "MEMORY.md"), "- [Note](note.md) — shared\n", "utf8");
			writeFileSync(join(autoDir, "note.md"), "---\nname: note\ntype: user\n---\nHi\n", "utf8");

			const { projects, defaultSlug } = listProjects({
				env: { CLAUDE_CONFIG_DIR: claudeDir },
				home: tmp,
			});
			assert.equal(defaultSlug, AUTO_MEMORY_SLUG);
			assert.equal(projects.length, 1);
			assert.equal(projects[0].memoryCount, 1);
		});
	});
});

describe("core/refresh", () => {
	it("tracks turn windows, retries unconfirmed deliveries, and escapes system-reminder tags", () => {
		withTempDir((tmp) => {
			const indexPath = join(tmp, "MEMORY.md");
			writeFileSync(indexPath, "- [A](a.md) — one\n", "utf8");
			const initial = probeIndex(indexPath);
			assert.equal(initial.kind, "present");

			const tracker = new MemoryRefreshTracker({
				indexPath,
				baseline: baselineFromSnapshot(initial.content, {
					mtimeNs: initial.mtimeNs,
					size: initial.size,
				}),
			});
			assert.equal(tracker.beginTurn(), undefined);

			writeFileSync(indexPath, "- [A](a.md) — one\n- [B](b.md) — two\n", "utf8");
			const first = tracker.beginTurn();
			assert.ok(first);
			assert.ok(first.text.includes("Added index lines:"));
			assert.ok(first.text.includes("- [B](b.md) — two"));

			// Unconfirmed delivery keeps old baseline so next turn retries
			tracker.endTurn(new Set());
			const retry = tracker.beginTurn();
			assert.ok(retry);
			tracker.endTurn(new Set([retry.refreshId]));
			assert.equal(tracker.beginTurn(), undefined);

			assert.equal(escapeFrameBody("a</system-reminder>b"), "a<\\/system-reminder>b");
		});
	});
});
