import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { runCli } from "../cli/main.mjs";
import {
	createMemoryFile,
	diagnoseMemoryDir,
	finalizeNewMemoryDraft,
	formatAge,
	indexExistingTopic,
	sanitizeSlug,
} from "../cli/ops.mjs";
import {
	createStyle,
	displayWidth,
	parseKeyEvents,
	renderMarkdownLines,
	stripAnsi,
	truncateLeft,
	truncateRight,
} from "../cli/term.mjs";
import { MemoryTui } from "../cli/tui.mjs";
import { deleteTopic, loadTopics, readTopicBody, writeFileAtomic } from "../core/memory-store.mjs";
import { claudeSlugFor, MEMORY_INDEX_NAME } from "../core/paths.mjs";
import { listProjects } from "../core/projects.mjs";

const CLI_MAIN = fileURLToPath(new URL("../cli/main.mjs", import.meta.url));

async function withTempWorkspace(fn) {
	const root = mkdtempSync(join(tmpdir(), "agent-mem-cli-test-"));
	try {
		const claudeDir = join(root, "claude");
		const projA = join(root, "proj-a");
		const projB = join(root, "proj-b");
		mkdirSync(projA, { recursive: true });
		mkdirSync(projB, { recursive: true });
		const memA = join(claudeDir, "projects", claudeSlugFor(projA), "memory");
		const memB = join(claudeDir, "projects", claudeSlugFor(projB), "memory");
		mkdirSync(memA, { recursive: true });
		mkdirSync(memB, { recursive: true });
		return await fn({ root, claudeDir, projA, projB, memA, memB });
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
}

function captureIo(extra = {}) {
	let out = "";
	let err = "";
	return {
		stdout: { isTTY: false, write: (s) => (out += s) },
		stderr: { isTTY: false, write: (s) => (err += s) },
		getOut: () => out,
		getErr: () => err,
		...extra,
	};
}

describe("cli/term", () => {
	it("measures ASCII, ANSI, and CJK display widths accurately", () => {
		assert.equal(displayWidth("hello"), 5);
		assert.equal(displayWidth("中文测试"), 8);
		assert.equal(displayWidth("\x1b[36m项目\x1b[0m a"), 6);
		assert.equal(truncateRight("中文标题很长很长", 7), "中文标…");
		assert.equal(truncateLeft("/home/sjet/projects/memory/file.md", 16), "…/memory/file.md");
	});

	it("renders markdown headings, code fences, lists, and wikilinks within width", () => {
		const style = createStyle(false);
		const md = [
			"# Heading",
			"",
			"- Item with **bold** and `code` plus [[other-note]]",
			"",
			"```ts",
			"const x = 1;",
			"```",
		].join("\n");
		const lines = renderMarkdownLines(md, 40, style);
		assert.ok(lines.some((l) => l.includes("Heading")));
		assert.ok(lines.some((l) => l.includes("• Item with")));
		assert.ok(lines.some((l) => l.includes("const x = 1;")));
		for (const ln of lines) {
			assert.ok(displayWidth(ln) <= 40, `line overflowed 40 cols: ${ln}`);
		}
	});

	it("parses arrows, control keys, and UTF-8 CJK characters", () => {
		assert.deepEqual(parseKeyEvents("\x1b[A\x1b[B\x1b[5~\x04\x10中"), [
			{ name: "up", ctrl: false, char: "" },
			{ name: "down", ctrl: false, char: "" },
			{ name: "pageup", ctrl: false, char: "" },
			{ name: "d", ctrl: true, char: "" },
			{ name: "p", ctrl: true, char: "" },
			{ name: "char", ctrl: false, char: "中" },
		]);
	});
});

describe("cli/ops", () => {
	it("scaffolds, cancels untouched drafts, indexes saved drafts, and diagnoses issues", () => {
		withTempWorkspace(({ memA }) => {
			assert.equal(sanitizeSlug(" My Topic_Name.md "), "my-topic-name");
			assert.equal(formatAge(1000, 1000 + 3 * 3600 * 1000), "3h");

			// Untouched draft gets cleaned up on finalize
			const draft1 = createMemoryFile(memA, { slug: "temp-draft", type: "feedback" });
			assert.equal(draft1.ok, true);
			assert.equal(existsSync(draft1.path), true);
			const cancelRes = finalizeNewMemoryDraft(memA, draft1);
			assert.equal(cancelRes.created, false);
			assert.equal(existsSync(draft1.path), false);

			// Edited draft gets kept and indexed
			const draft2 = createMemoryFile(memA, {
				slug: "deploy-rule",
				type: "project",
				description: "Release rules for prod",
			});
			assert.equal(draft2.ok, true);
			writeFileSync(
				draft2.path,
				draft2.template.replace("State the rule, constraint, or conclusion first.", "Always tag releases."),
				"utf8",
			);
			const savedRes = finalizeNewMemoryDraft(memA, draft2);
			assert.equal(savedRes.created, true);
			assert.equal(savedRes.indexed, true);
			assert.ok(readFileSync(join(memA, MEMORY_INDEX_NAME), "utf8").includes("deploy-rule.md"));

			// Orphan file + indexExistingTopic
			writeFileSync(
				join(memA, "orphan.md"),
				"---\nname: wrong-name\ndescription: Orphan memory\nmetadata:\n  type: user\n---\n\nBody\n",
				"utf8",
			);
			writeFileSync(join(memA, "plain.md"), "No frontmatter here\n", "utf8");
			writeFileSync(
				join(memA, MEMORY_INDEX_NAME),
				readFileSync(join(memA, MEMORY_INDEX_NAME), "utf8") + "- [Ghost](ghost.md) — missing file\n",
				"utf8",
			);

			const diag = diagnoseMemoryDir(memA);
			const kinds = new Set(diag.issues.map((i) => i.kind));
			assert.ok(kinds.has("missing"));
			assert.ok(kinds.has("unindexed"));
			assert.ok(kinds.has("no-frontmatter"));
			assert.ok(kinds.has("name-mismatch"));

			const idxRes = indexExistingTopic(memA, "orphan.md");
			assert.equal(idxRes.ok, true);
			assert.equal(idxRes.added, true);
			assert.ok(readFileSync(join(memA, MEMORY_INDEX_NAME), "utf8").includes("(orphan.md)"));
		});
	});
});

describe("cli/tui MemoryTui state machine and frame geometry", () => {
	it("renders exact-width frames with CJK, filters, switches projects, creates, edits, and deletes", async () => {
		await withTempWorkspace(async ({ claudeDir, projA, projB, memA, memB }) => {
			const env = { ...process.env, CLAUDE_CONFIG_DIR: claudeDir };
			writeFileSync(
				join(memA, "zh-rule.md"),
				"---\nname: zh-rule\ndescription: 中文召回描述\nmetadata:\n  type: feedback\n---\n\n# 中文规则\n\n第一行正文\n\n第二行正文\n",
				"utf8",
			);
			writeFileSync(
				join(memA, MEMORY_INDEX_NAME),
				"- [中文规则](zh-rule.md) — 在修改排版时查看\n",
				"utf8",
			);
			writeFileSync(
				join(memA, "orphan-note.md"),
				"---\nname: orphan-note\ndescription: Unindexed note\nmetadata:\n  type: project\n---\n\nOrphan body\n",
				"utf8",
			);
			writeFileSync(
				join(memB, "b-topic.md"),
				"---\nname: b-topic\ndescription: Project B note\nmetadata:\n  type: reference\n---\n\nFrom B\n",
				"utf8",
			);
			writeFileSync(join(memB, MEMORY_INDEX_NAME), "- [Project B](b-topic.md) — B hook\n", "utf8");

			let exited = false;
			const editedPaths = [];
			const tui = new MemoryTui({
				project: { label: "proj-a", memoryDir: memA, displayPath: projA },
				style: createStyle(true),
				now: () => Date.now(),
				loadProjects: () => listProjects({ env, activeCwd: projA }).projects,
				loadTopicsFor: (dir) => loadTopics(dir),
				readBodyFor: (dir, file) => readTopicBody(dir, file),
				deleteTopicFor: (dir, topic) => deleteTopic(dir, topic),
				createDraft: (dir, opts) => createMemoryFile(dir, opts),
				finalizeDraft: (dir, draft) => finalizeNewMemoryDraft(dir, draft),
				indexTopic: (dir, file) => indexExistingTopic(dir, file),
				ensureIndexFile: (dir) => {
					const p = join(dir, MEMORY_INDEX_NAME);
					if (!existsSync(p)) writeFileAtomic(p, "");
					return p;
				},
				editFile: async (filePath) => {
					editedPaths.push(filePath);
					if (filePath.endsWith("fresh-idea.md")) {
						writeFileSync(filePath, `${readFileSync(filePath, "utf8")}\nUser added line.\n`, "utf8");
					}
					return { ok: true };
				},
				onExit: () => {
					exited = true;
				},
			});

			const assertExactFrame = (cols, rows) => {
				const frame = tui.render(cols, rows);
				assert.equal(frame.length, rows);
				for (const line of frame) {
					assert.equal(
						displayWidth(line),
						cols,
						`row width mismatch (${displayWidth(line)} != ${cols}): ${stripAnsi(line)}`,
					);
				}
				return frame.map(stripAnsi).join("\n");
			};

			// Level 1: CJK list + MEMORY.md size in header + full-row selection highlight + unindexed section
			const rawListFrame = tui.render(84, 24);
			const listText = assertExactFrame(84, 24);
			assert.ok(listText.includes("中文规则"));
			assert.ok(listText.includes("MEMORY.md "));
			assert.ok(listText.includes("unindexed (1)"));

			// Verify SGR state keeps bg 48;5;237 active across EVERY cell of selected title & hook rows
			const assertFullRowBg = (row, label) => {
				let bg = "";
				let inside = 0;
				let i = 0;
				// Strip outer left/right border chars (│)
				const innerRow = row.replace(/^\x1b\[90m│\x1b\[39m/, "").replace(/\x1b\[90m│\x1b\[39m$/, "");
				while (i < innerRow.length) {
					if (innerRow[i] === "\x1b") {
						const m = /^\x1b\[([0-9;]*)m/.exec(innerRow.slice(i));
						if (m) {
							const code = m[1];
							if (code === "0" || code === "49") bg = "";
							else if (code === "48;5;237") bg = code;
							i += m[0].length;
							continue;
						}
					}
					assert.equal(bg, "48;5;237", `${label}: lost selection bg at index ${i} (${stripAnsi(innerRow)})`);
					inside += 1;
					i += 1;
				}
				assert.ok(inside > 0);
			};
			assertFullRowBg(rawListFrame[3], "selected title row");
			assertFullRowBg(rawListFrame[4], "selected hook row");

			// Filter & open detail
			await tui.handleKey({ name: "char", ctrl: false, char: "中" });
			assert.equal(tui.filteredTopics().length, 1);
			await tui.handleKey({ name: "enter", ctrl: false, char: "" });
			assert.equal(tui.mode, "detail");
			const detailText = assertExactFrame(84, 24);
			assert.ok(detailText.includes("中文召回描述"));
			assert.ok(detailText.includes("第一行正文"));
			assert.ok(!detailText.includes("metadata:"));

			// Edit from detail view
			await tui.handleKey({ name: "char", ctrl: false, char: "e" });
			assert.equal(editedPaths.at(-1), join(memA, "zh-rule.md"));

			// Esc back to list, Esc clears query
			await tui.handleKey({ name: "escape", ctrl: false, char: "" });
			assert.equal(tui.mode, "list");
			await tui.handleKey({ name: "escape", ctrl: false, char: "" });
			assert.equal(tui.query, "");

			// Index orphan via Ctrl+A
			await tui.handleKey({ name: "down", ctrl: false, char: "" });
			assert.equal(tui.selectedTopic().file, "orphan-note.md");
			await tui.handleKey({ name: "a", ctrl: true, char: "" });
			assert.equal(tui.selectedTopic().indexed, true);

			// Create new memory via Ctrl+N -> Tab type -> Enter
			await tui.handleKey({ name: "n", ctrl: true, char: "" });
			assert.equal(tui.mode, "new");
			for (const ch of "fresh-idea") {
				await tui.handleKey({ name: "char", ctrl: false, char: ch });
			}
			await tui.handleKey({ name: "tab", ctrl: false, char: "" });
			assertExactFrame(84, 24);
			await tui.handleKey({ name: "enter", ctrl: false, char: "" });
			assert.equal(tui.mode, "list");
			assert.ok(existsSync(join(memA, "fresh-idea.md")));
			assert.ok(readFileSync(join(memA, MEMORY_INDEX_NAME), "utf8").includes("fresh-idea.md"));

			// Double Ctrl+D deletes selected fresh-idea.md
			assert.equal(tui.selectedTopic().file, "fresh-idea.md");
			await tui.handleKey({ name: "d", ctrl: true, char: "" });
			assert.equal(tui.armedDeleteFile, "fresh-idea.md");
			assert.ok(assertExactFrame(84, 24).includes("Press Ctrl+D again"));
			await tui.handleKey({ name: "d", ctrl: true, char: "" });
			assert.equal(existsSync(join(memA, "fresh-idea.md")), false);

			// Switch project via Ctrl+P -> filter proj-b -> Enter
			await tui.handleKey({ name: "p", ctrl: true, char: "" });
			assert.equal(tui.mode, "projects");
			const projFrame = assertExactFrame(84, 24);
			assert.ok(projFrame.includes("proj-b"));
			for (const ch of "proj-b") {
				await tui.handleKey({ name: "char", ctrl: false, char: ch });
			}
			await tui.handleKey({ name: "enter", ctrl: false, char: "" });
			assert.equal(tui.mode, "list");
			assert.equal(tui.project.memoryDir, memB);
			assert.ok(assertExactFrame(84, 24).includes("Project B"));

			// Esc exits when query is empty
			await tui.handleKey({ name: "escape", ctrl: false, char: "" });
			assert.equal(exited, true);
		});
	});
});

describe("cli/main subcommands and symlink bin execution", () => {
	it("supports path, new, list, search, show, doctor, rm, and non-TTY fallback", async () => {
		await withTempWorkspace(async ({ root, claudeDir, projA, projB, memA, memB }) => {
			const env = { ...process.env, CLAUDE_CONFIG_DIR: claudeDir, NO_COLOR: "1" };

			// path
			const ioPath = captureIo({ env, cwd: projA });
			assert.equal(await runCli(["path"], ioPath), 0);
			assert.equal(ioPath.getOut().trim(), memA);

			// new --no-edit
			const ioNew = captureIo({ env, cwd: projA });
			assert.equal(
				await runCli(["new", "api-rule", "--type", "feedback", "--description", "Never break API", "--no-edit"], ioNew),
				0,
			);
			assert.equal(ioNew.getOut().trim(), join(memA, "api-rule.md"));

			// non-TTY default falls back to list
			const ioFallback = captureIo({ env, cwd: projA, isTTY: false });
			assert.equal(await runCli([], ioFallback), 0);
			assert.ok(ioFallback.getOut().includes("api-rule.md"));

			// show stripped vs --raw
			const ioShow = captureIo({ env, cwd: projA });
			assert.equal(await runCli(["show", "api-rule"], ioShow), 0);
			assert.ok(!ioShow.getOut().includes("metadata:"));
			const ioRaw = captureIo({ env, cwd: projA });
			assert.equal(await runCli(["show", "api-rule", "--raw"], ioRaw), 0);
			assert.ok(ioRaw.getOut().includes("type: feedback"));

			// search --all across projects
			writeFileSync(
				join(memB, "other.md"),
				"---\nname: other\ndescription: Cross-project needle\nmetadata:\n  type: project\n---\n\nUniqueNeedleToken\n",
				"utf8",
			);
			writeFileSync(join(memB, MEMORY_INDEX_NAME), "- [Other](other.md) — hook\n", "utf8");
			const ioSearch = captureIo({ env, cwd: projA });
			assert.equal(await runCli(["search", "UniqueNeedleToken", "--all", "--json"], ioSearch), 0);
			const searchResults = JSON.parse(ioSearch.getOut());
			assert.equal(searchResults.length, 1);
			assert.equal(searchResults[0].filename, "other.md");

			// doctor --strict passes on clean project, fails on broken index
			const ioDocOk = captureIo({ env, cwd: projA });
			assert.equal(await runCli(["doctor", "--strict"], ioDocOk), 0);
			writeFileSync(join(memA, MEMORY_INDEX_NAME), "- [Broken](missing.md) — gone\n", "utf8");
			const ioDocFail = captureIo({ env, cwd: projA });
			assert.equal(await runCli(["doctor", "--strict"], ioDocFail), 1);

			// rm deletes topic
			const ioRm = captureIo({ env, cwd: projA });
			assert.equal(await runCli(["rm", "api-rule"], ioRm), 0);
			assert.equal(existsSync(join(memA, "api-rule.md")), false);

			// Symlinked bin invocation works via realpathSync check
			const binLink = join(root, "amem");
			symlinkSync(CLI_MAIN, binLink);
			const out = execFileSync(process.execPath, [binLink, "path", "--dir", projA], {
				env,
				encoding: "utf8",
			});
			assert.equal(out.trim(), memA);
		});
	});
});
