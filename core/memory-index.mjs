// Pure model for MEMORY.md index parsing, frontmatter splitting, and topic rows.
// No fs, no harness imports — shared across agy, pi, and dsh.
import { MEMORY_INDEX_NAME } from "./paths.mjs";

/** `- [Title](file.md) — hook`; bullet (`-`, `*`, `+`) or numbered (`1.`, `1)`) list item. */
const INDEX_LINE = /^\s*(?:[-*+]|\d+[.)])\s+\[([^\]]*)\]\(([^)]+)\)\s*(.*)$/;
/** Separator between the link and the hook text: `— hook`, `- hook`, `: hook`, `· hook`, `| hook`. */
const HOOK_SEPARATOR = /^\s*[—–\-:·|]+\s*/;
/** `scheme:` prefixes (http:, mailto:, …) and bare anchors are not memory files. */
const EXTERNAL_LINK = /^(?:[a-z][a-z0-9+.-]*:|#)/i;
/** Markdown link titles: `[t](file.md "Title")` — keep only the target. */
const LINK_TITLE = /^(\S+)\s+["']/;

/** Opening `---` on the first line; a leading blank line disqualifies the block. */
const FRONTMATTER_OPEN = /^---[ \t]*\r?\n/;
/** Closing `---` line, alone on a line. */
const FRONTMATTER_CLOSE = /\r?\n---[ \t]*(?:\r?\n|$)/;
/** One `key: value` line of the frontmatter block. */
const FRONTMATTER_FIELD = /^([A-Za-z_][\w-]*)[ \t]*:[ \t]*(.*)$/;

/** Strip the separator that follows the link: `— hook` -> `hook`. */
export function stripHook(raw) {
	return raw.replace(HOOK_SEPARATOR, "").trim();
}

/**
 * Normalize a markdown link target to a path relative to the memory dir,
 * or undefined when it is not a memory file.
 */
export function normalizeLink(raw) {
	if (typeof raw !== "string") return undefined;
	let link = raw.trim();
	const angle = /^<(.*)>$/.exec(link);
	if (angle) link = angle[1].trim();
	const title = LINK_TITLE.exec(link);
	if (title) link = title[1];
	try {
		link = decodeURIComponent(link);
	} catch {
		// Malformed escapes: keep the raw target rather than dropping the line.
	}
	link = link.replace(/^\.\//, "");
	if (link === "" || EXTERNAL_LINK.test(link)) return undefined;
	return link;
}

/** Index lines in file order, deduplicated by target file. */
export function parseIndex(indexText) {
	const topics = [];
	const seen = new Set();
	for (const line of indexText.split("\n")) {
		const match = INDEX_LINE.exec(line);
		if (!match) continue;
		const file = normalizeLink(match[2]);
		if (file === undefined || seen.has(file)) continue;
		seen.add(file);
		topics.push({
			title: match[1].trim() || file,
			file,
			hook: stripHook(match[3]),
			indexed: true,
			exists: true,
		});
	}
	return topics;
}

/**
 * `MEMORY.md` with every index line pointing at `file` removed — all other
 * lines are kept byte-for-byte (order, formatting, trailing newline).
 */
export function removeIndexEntry(indexText, file) {
	return indexText
		.split("\n")
		.filter((line) => {
			const match = INDEX_LINE.exec(line);
			return match === null || normalizeLink(match[2]) !== file;
		})
		.join("\n");
}

/**
 * Like `removeIndexEntry`, also returning how many lines were removed and
 * collapsing an all-whitespace remainder to `""`.
 */
export function removeIndexEntriesForFile(indexText, file) {
	let removedCount = 0;
	const kept = indexText.split("\n").filter((line) => {
		const match = INDEX_LINE.exec(line);
		if (match !== null && normalizeLink(match[2]) === file) {
			removedCount += 1;
			return false;
		}
		return true;
	});
	if (removedCount === 0) return { content: indexText, removedCount: 0 };
	const joined = kept.join("\n");
	return {
		content: joined.trim() === "" ? "" : joined,
		removedCount,
	};
}

function applyMeta(topic, meta, mtimeMs) {
	topic.modifiedMs = meta?.modifiedMs ?? mtimeMs;
	topic.hasFrontmatter = meta?.frontmatter !== undefined;
	if (meta?.frontmatter === undefined) return;
	topic.type = meta.frontmatter.type;
	topic.description = meta.frontmatter.description;
}

/**
 * Topic rows for browsers: index entries (order preserved) followed by
 * unindexed `.md` files sorted by name.
 */
export function buildTopics(indexText, files, meta) {
	const indexed = parseIndex(indexText);
	const listed = files === undefined ? undefined : new Map(files.map((entry) => [entry.name, entry]));
	for (const topic of indexed) {
		if (listed === undefined || topic.file.includes("/")) continue;
		const info = listed.get(topic.file);
		topic.exists = info !== undefined;
		if (info !== undefined) {
			topic.size = info.size;
			topic.mtimeMs = info.mtimeMs;
			applyMeta(topic, meta?.get(topic.file), info.mtimeMs);
		}
	}
	const indexedFiles = new Set(indexed.map((topic) => topic.file));
	const orphans = (files ?? [])
		.filter(
			(entry) =>
				entry.name.toLowerCase().endsWith(".md") &&
				entry.name !== MEMORY_INDEX_NAME &&
				!indexedFiles.has(entry.name),
		)
		.sort((a, b) => a.name.localeCompare(b.name))
		.map((entry) => {
			const topic = {
				title: entry.name,
				file: entry.name,
				hook: "",
				indexed: false,
				exists: true,
				size: entry.size,
				mtimeMs: entry.mtimeMs,
			};
			applyMeta(topic, meta?.get(entry.name), entry.mtimeMs);
			return topic;
		});
	return [...indexed, ...orphans];
}

/** Text a topic is searched by: title, file name, hook, type, and description. */
export function topicMatchText(topic) {
	const base = topic.indexed ? `${topic.title} ${topic.file} ${topic.hook}` : topic.file;
	const extra = [topic.type, topic.description].filter(Boolean).join(" ");
	return extra === "" ? base : `${base} ${extra}`;
}

/** Parse a frontmatter timestamp; anything unparsable stays undefined. */
export function parseModified(value) {
	if (typeof value !== "string" || value.trim() === "") return undefined;
	const parsed = Date.parse(value.trim());
	return Number.isNaN(parsed) ? undefined : parsed;
}

function unquote(value) {
	const trimmed = value.trim();
	const quoted = /^(["'])([\s\S]*)\1$/.exec(trimmed);
	return quoted ? quoted[2] : trimmed;
}

/**
 * Split a memory file into its frontmatter fields and body.
 * Lenient on partial/missing frontmatter and accepts `type`/`modified` both
 * nested under `metadata:` and at top level.
 */
export function splitFrontmatter(text) {
	const open = FRONTMATTER_OPEN.exec(text);
	if (!open) return { body: text };
	const rest = text.slice(open[0].length);
	const close = FRONTMATTER_CLOSE.exec(rest);
	if (!close) return { body: text };
	const block = rest.slice(0, close.index);
	const body = rest.slice(close.index + close[0].length);
	const frontmatter = {};
	let nested;
	for (const line of block.split(/\r?\n/)) {
		const trimmed = line.trim();
		if (trimmed === "" || trimmed.startsWith("#")) continue;
		const indented = /^[ \t]/.test(line);
		const field = FRONTMATTER_FIELD.exec(trimmed);
		if (field === null) continue;
		const key = field[1].toLowerCase();
		const value = unquote(field[2]);
		if (!indented) {
			nested = key === "metadata" && value === "" ? "metadata" : undefined;
			if (key === "name" && value !== "") frontmatter.name = value;
			else if (key === "description" && value !== "") frontmatter.description = value;
			else if (key === "type" && value !== "") frontmatter.type = value.toLowerCase();
			else if (key === "modified" && value !== "") frontmatter.modified = value;
		} else if (nested === "metadata") {
			if (key === "type" && value !== "") frontmatter.type = value.toLowerCase();
			else if (key === "modified" && value !== "") frontmatter.modified = value;
		}
	}
	return Object.keys(frontmatter).length === 0 ? { body } : { frontmatter, body };
}
