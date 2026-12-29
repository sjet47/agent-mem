// Pure operations for the `amem` CLI and TUI: fuzzy filtering, relative age,
// memory template creation, index synchronization, diagnostics, and external editor.
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, statSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { resolveClaudeMemoryConfig } from "../core/claude-memory.mjs";
import { memoryRootFor } from "../core/git-root.mjs";
import { parseIndex, splitFrontmatter, topicMatchText } from "../core/memory-index.mjs";
import {
	byteLength,
	isSafeMemoryFilename,
	loadTopics,
	resolveInside,
	writeFileAtomic,
} from "../core/memory-store.mjs";
import { MEMORY_INDEX_NAME, memoryRootLabel, resolveMemoryPaths } from "../core/paths.mjs";
import { KNOWN_TYPES, MEMORY_BUDGET_BYTES } from "../core/projects.mjs";

const MINUTE_MS = 60 * 1000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;
const MONTH_MS = 30 * DAY_MS;
const YEAR_MS = 365 * DAY_MS;

export function formatAge(mtimeMs, now = Date.now()) {
	if (typeof mtimeMs !== "number" || !Number.isFinite(mtimeMs)) return "";
	const delta = Math.max(0, now - mtimeMs);
	if (delta < HOUR_MS) return `${Math.max(1, Math.floor(delta / MINUTE_MS))}m`;
	if (delta < DAY_MS) return `${Math.floor(delta / HOUR_MS)}h`;
	if (delta < MONTH_MS) return `${Math.floor(delta / DAY_MS)}d`;
	if (delta < YEAR_MS) return `${Math.floor(delta / MONTH_MS)}mo`;
	return `${Math.floor(delta / YEAR_MS)}y`;
}

export function formatDateTime(ms) {
	if (typeof ms !== "number" || !Number.isFinite(ms)) return "";
	const d = new Date(ms);
	const pad = (n) => String(n).padStart(2, "0");
	return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/** Case-insensitive whitespace-tokenized substring or subsequence match. */
export function fuzzyScore(query, haystack) {
	const q = String(query ?? "").trim().toLowerCase();
	if (q === "") return 1;
	const text = String(haystack ?? "").toLowerCase();
	const tokens = q.split(/\s+/).filter(Boolean);
	let total = 0;
	for (const token of tokens) {
		const direct = text.indexOf(token);
		if (direct !== -1) {
			total += 100 - Math.min(direct, 80);
			continue;
		}
		// Subsequence fallback
		let pos = 0;
		let matched = true;
		for (const ch of token) {
			const idx = text.indexOf(ch, pos);
			if (idx === -1) {
				matched = false;
				break;
			}
			pos = idx + 1;
		}
		if (!matched) return 0;
		total += 10;
	}
	return total;
}

export function filterTopics(topics, query) {
	const q = String(query ?? "").trim();
	if (q === "") return topics;
	return topics
		.map((topic, index) => ({
			topic,
			index,
			score: fuzzyScore(q, topicMatchText(topic)),
		}))
		.filter((item) => item.score > 0)
		.sort((a, b) => b.score - a.score || a.index - b.index)
		.map((item) => item.topic);
}

/** Resolve project memory context for a working directory (git-root aware). */
export function resolveContextForDir(cwd, env = process.env) {
	const memoryRoot = memoryRootFor(cwd);
	const claude = resolveClaudeMemoryConfig(env);
	const paths = resolveMemoryPaths(claude, memoryRoot);
	return {
		memoryRoot,
		memoryDir: paths.memoryDir,
		memoryIndex: paths.memoryIndex,
		label: memoryRootLabel(memoryRoot),
	};
}

/** Convert a free-form slug or title into a safe kebab-case stem. */
export function sanitizeSlug(input) {
	const raw = String(input ?? "")
		.trim()
		.replace(/\.md$/i, "")
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, "-")
		.replace(/^-+|-+$/g, "");
	return raw;
}

export function titleFromSlug(slug) {
	return slug
		.split("-")
		.filter(Boolean)
		.map((word) => word[0].toUpperCase() + word.slice(1))
		.join(" ");
}

/** Build a Claude Code compliant frontmatter template for a new memory. */
export function buildMemoryTemplate({ slug, description = "", type = "project", now = new Date() }) {
	const safeType = KNOWN_TYPES.includes(type) ? type : "project";
	const iso = now.toISOString();
	const lines = [
		"---",
		`name: ${slug}`,
		`description: ${description || "One-line summary of what question this memory answers"}`,
		"metadata:",
		`  type: ${safeType}`,
		`  modified: ${iso}`,
		"---",
		"",
		`# ${titleFromSlug(slug)}`,
		"",
	];
	if (safeType === "feedback" || safeType === "project") {
		lines.push("State the rule, constraint, or conclusion first.", "", "**Why:** ", "", "**How to apply:** ", "");
	} else {
		lines.push("", "");
	}
	return lines.join("\n");
}

/**
 * Ensure `MEMORY.md` contains a pointer line for `file`.
 * Returns `{ added: true }` when appended, or `{ added: false }` when already indexed.
 */
export function ensureIndexEntry(memoryDir, { file, title, hook }) {
	if (!isSafeMemoryFilename(file)) {
		return { ok: false, error: "invalid memory filename" };
	}
	mkdirSync(memoryDir, { recursive: true });
	const indexPath = join(memoryDir, MEMORY_INDEX_NAME);
	const existing = existsSync(indexPath) ? readFileSync(indexPath, "utf8") : "";
	const parsed = parseIndex(existing);
	if (parsed.some((entry) => entry.file === file)) {
		return { ok: true, added: false };
	}
	const cleanTitle = String(title || file.replace(/\.md$/i, "")).replace(/[\r\n[\]]/g, " ").trim();
	const cleanHook = String(hook || "").replace(/[\r\n]+/g, " ").trim();
	const line = cleanHook ? `- [${cleanTitle}](${file}) — ${cleanHook}` : `- [${cleanTitle}](${file})`;
	const sep = existing.length === 0 || existing.endsWith("\n") ? "" : "\n";
	writeFileAtomic(indexPath, `${existing}${sep}${line}\n`);
	return { ok: true, added: true, line };
}

/**
 * Create a new memory file with a frontmatter template. Does not overwrite an existing file.
 */
export function createMemoryFile(memoryDir, { slug, type = "project", description = "", index = false }) {
	const cleanSlug = sanitizeSlug(slug);
	if (!cleanSlug) return { ok: false, error: "slug must contain letters or digits" };
	const file = `${cleanSlug}.md`;
	if (!isSafeMemoryFilename(file)) return { ok: false, error: "unsafe memory filename" };
	const target = resolveInside(memoryDir, file);
	if (!target) return { ok: false, error: "unsafe memory path" };
	mkdirSync(memoryDir, { recursive: true });
	if (existsSync(target)) {
		return { ok: false, error: `${file} already exists`, file, path: target };
	}
	const template = buildMemoryTemplate({ slug: cleanSlug, type, description });
	writeFileAtomic(target, template);
	if (index) {
		ensureIndexEntry(memoryDir, {
			file,
			title: titleFromSlug(cleanSlug),
			hook: description,
		});
	}
	return { ok: true, slug: cleanSlug, file, path: target, template };
}

/**
 * Finalize a newly scaffolded memory after the external editor closes:
 * - If the file was removed, emptied, or left byte-identical to the untouched template,
 *   delete the draft and report `{ created: false }`.
 * - Otherwise derive title/hook from its frontmatter (or H1) and ensure a MEMORY.md line.
 */
export function finalizeNewMemoryDraft(memoryDir, { file, path, template }) {
	if (!existsSync(path)) return { created: false };
	let content;
	try {
		content = readFileSync(path, "utf8");
	} catch {
		return { created: false };
	}
	if (content.trim() === "" || content === template) {
		try {
			unlinkSync(path);
		} catch {
			// ignore cleanup error
		}
		return { created: false };
	}
	const doc = splitFrontmatter(content);
	const h1 = /^#\s+(.+)$/m.exec(doc.body)?.[1]?.trim();
	const slug = file.replace(/\.md$/i, "");
	const title = h1 || titleFromSlug(doc.frontmatter?.name || slug);
	const hook = doc.frontmatter?.description || "";
	const res = ensureIndexEntry(memoryDir, { file, title, hook });
	return { created: true, file, indexed: res.ok && res.added };
}

/** Add an existing unindexed topic file into MEMORY.md using its frontmatter/H1 metadata. */
export function indexExistingTopic(memoryDir, file) {
	const target = resolveInside(memoryDir, file);
	if (!target || !existsSync(target)) {
		return { ok: false, error: `file not found: ${file}` };
	}
	const content = readFileSync(target, "utf8");
	const doc = splitFrontmatter(content);
	const h1 = /^#\s+(.+)$/m.exec(doc.body)?.[1]?.trim();
	const slug = file.replace(/\.md$/i, "");
	const title = h1 || titleFromSlug(doc.frontmatter?.name || slug);
	const hook = doc.frontmatter?.description || "";
	return ensureIndexEntry(memoryDir, { file, title, hook });
}

/** Resolve a topic by exact filename, stem, or case-insensitive prefix. */
export function findTopic(memoryDir, target) {
	const topics = loadTopics(memoryDir);
	const raw = String(target ?? "").trim();
	if (!raw) return undefined;
	const withMd = raw.endsWith(".md") ? raw : `${raw}.md`;
	return (
		topics.find((t) => t.file === raw || t.file === withMd) ??
		topics.find((t) => t.file.toLowerCase() === raw.toLowerCase() || t.file.toLowerCase() === withMd.toLowerCase())
	);
}

/** Audit one memory directory for common integrity/recall issues. */
export function diagnoseMemoryDir(memoryDir) {
	const topics = loadTopics(memoryDir);
	const issues = [];
	for (const topic of topics) {
		if (!topic.exists) {
			issues.push({ kind: "missing", file: topic.file, detail: "indexed in MEMORY.md but file is missing" });
			continue;
		}
		if (!topic.indexed) {
			issues.push({ kind: "unindexed", file: topic.file, detail: "file on disk is not linked from MEMORY.md" });
		}
		if (!topic.hasFrontmatter) {
			issues.push({ kind: "no-frontmatter", file: topic.file, detail: "missing Claude Code frontmatter" });
		} else {
			const target = resolveInside(memoryDir, topic.file);
			if (target && existsSync(target)) {
				const raw = readFileSync(target, "utf8");
				const { frontmatter } = splitFrontmatter(raw);
				const stem = topic.file.replace(/\.md$/i, "");
				if (frontmatter?.name && frontmatter.name !== stem) {
					issues.push({
						kind: "name-mismatch",
						file: topic.file,
						detail: `frontmatter name "${frontmatter.name}" != "${stem}"`,
					});
				}
				if (!frontmatter?.description) {
					issues.push({ kind: "no-description", file: topic.file, detail: "missing frontmatter description" });
				}
				if (!frontmatter?.type || !KNOWN_TYPES.includes(frontmatter.type)) {
					issues.push({
						kind: "invalid-type",
						file: topic.file,
						detail: `metadata.type "${frontmatter?.type ?? ""}" is not one of ${KNOWN_TYPES.join("/")}`,
					});
				}
				const bytes = byteLength(raw);
				if (bytes > MEMORY_BUDGET_BYTES) {
					issues.push({
						kind: "oversized",
						file: topic.file,
						detail: `${bytes} bytes exceeds ${MEMORY_BUDGET_BYTES}-byte recall budget`,
					});
				}
			}
		}
	}
	return {
		memoryDir,
		exists: existsSync(memoryDir),
		topicCount: topics.length,
		issues,
	};
}

/** Resolve external editor in standard CLI priority: $VISUAL -> $EDITOR -> nano/notepad. */
export function resolveEditorCommand(env = process.env, platform = process.platform) {
	const fromEnv = (env.VISUAL || env.EDITOR || "").trim();
	if (fromEnv) return fromEnv;
	return platform === "win32" ? "notepad" : "nano";
}

/** Spawn the external editor inheriting stdio so vim/nvim/nano owns the terminal cleanly. */
export function editFileInEditor(command, filePath) {
	const parts = String(command ?? "")
		.trim()
		.split(/\s+/)
		.filter(Boolean);
	const [editor, ...args] = parts;
	if (!editor) return Promise.resolve({ ok: false, error: "no editor configured" });
	return new Promise((resolve) => {
		let settled = false;
		const finish = (res) => {
			if (settled) return;
			settled = true;
			resolve(res);
		};
		try {
			const child = spawn(editor, [...args, filePath], {
				stdio: "inherit",
				shell: process.platform === "win32",
			});
			child.on("error", (err) => finish({ ok: false, error: err.message }));
			child.on("close", (code) =>
				finish(code === 0 ? { ok: true } : { ok: false, error: `editor exited with code ${code}` }),
			);
		} catch (err) {
			finish({ ok: false, error: err instanceof Error ? err.message : String(err) });
		}
	});
}

export function safeFileSize(filePath) {
	try {
		return statSync(filePath).size;
	} catch {
		return undefined;
	}
}
