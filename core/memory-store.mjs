// Filesystem operations for project memory directories: listing, head metadata
// reading, safe path resolution, topic reading, and atomic deletion.
import {
	closeSync,
	openSync,
	readFileSync,
	readdirSync,
	readSync,
	renameSync,
	statSync,
	unlinkSync,
	writeFileSync,
} from "node:fs";
import { isAbsolute, join, relative, resolve } from "node:path";
import { MEMORY_INDEX_NAME } from "./paths.mjs";
import { buildTopics, parseModified, removeIndexEntry, splitFrontmatter } from "./memory-index.mjs";

const FRONTMATTER_HEAD_BYTES = 4_096;

/**
 * List regular files in `memoryDir` via `statSync` (deliberately follows
 * symlinks, skipping broken symlinks and subdirectories).
 */
export function listMemoryFiles(memoryDir) {
	let names;
	try {
		names = readdirSync(memoryDir);
	} catch {
		return undefined;
	}
	const files = [];
	for (const name of names) {
		try {
			const info = statSync(join(memoryDir, name));
			if (!info.isFile()) continue;
			files.push({ name, size: info.size, mtimeMs: info.mtimeMs });
		} catch {
			// Vanished or broken symlink: omit so indexed lines show as missing.
		}
	}
	return files;
}

/** Read the memory dir into topic rows. Never throws; missing dir = no topics. */
export function loadTopics(memoryDir) {
	let indexText = "";
	try {
		indexText = readFileSync(join(memoryDir, MEMORY_INDEX_NAME), "utf8");
	} catch {
		indexText = "";
	}
	const files = listMemoryFiles(memoryDir);
	return buildTopics(indexText, files, loadMeta(memoryDir, files));
}

function readHead(path) {
	let fd;
	try {
		fd = openSync(path, "r");
		const buffer = Buffer.allocUnsafe(FRONTMATTER_HEAD_BYTES);
		const bytes = readSync(fd, buffer, 0, FRONTMATTER_HEAD_BYTES, 0);
		return buffer.toString("utf8", 0, bytes);
	} catch {
		return undefined;
	} finally {
		if (fd !== undefined) {
			try {
				closeSync(fd);
			} catch {
				// best-effort close
			}
		}
	}
}

/** Read frontmatter from the head of every `.md` memory file. */
export function loadMeta(memoryDir, files) {
	if (files === undefined) return undefined;
	const meta = new Map();
	for (const entry of files) {
		if (!entry.name.toLowerCase().endsWith(".md") || entry.name === MEMORY_INDEX_NAME) continue;
		const head = readHead(join(memoryDir, entry.name));
		if (head === undefined) continue;
		const doc = splitFrontmatter(head);
		meta.set(entry.name, {
			frontmatter: doc.frontmatter,
			modifiedMs: parseModified(doc.frontmatter?.modified),
		});
	}
	return meta;
}

/**
 * Resolve `file` inside `dir`, or undefined when it escapes `dir`
 * (absolute paths, `..` traversal, empty string, null bytes, or `MEMORY.md`).
 */
export function resolveInside(dir, file) {
	if (typeof file !== "string" || file === "" || file.includes("\0") || isAbsolute(file)) {
		return undefined;
	}
	const root = resolve(dir);
	const target = resolve(root, file);
	const rel = relative(root, target);
	if (rel === "" || rel === MEMORY_INDEX_NAME || rel.startsWith("..") || isAbsolute(rel)) {
		return undefined;
	}
	return target;
}

/** Validate a relative `.md` topic path inside a memory dir. */
export function isSafeMemoryFilename(filename) {
	if (typeof filename !== "string") return false;
	const trimmed = filename.trim();
	if (!trimmed || trimmed !== filename || trimmed.includes("\\") || trimmed.includes("\0")) return false;
	if (!trimmed.toLowerCase().endsWith(".md") || trimmed === MEMORY_INDEX_NAME) return false;
	return resolveInside("/memory-root", trimmed) !== undefined;
}

/** Read one memory file. A failed read is returned as data, not thrown. */
export function readTopicBody(memoryDir, file) {
	const target = resolveInside(memoryDir, file);
	if (target === undefined) return { ok: false, error: "unsafe path in MEMORY.md" };
	try {
		return { ok: true, text: readFileSync(target, "utf8") };
	} catch {
		return { ok: false, error: "file is missing" };
	}
}

/** Atomically overwrite a file while preserving its existing mode. */
export function writeFileAtomic(filePath, text) {
	const temp = `${filePath}.tmp-${process.pid}-${Date.now()}`;
	let mode;
	try {
		mode = statSync(filePath).mode;
	} catch {
		mode = undefined;
	}
	try {
		writeFileSync(temp, text, mode === undefined ? "utf8" : { encoding: "utf8", mode });
		renameSync(temp, filePath);
	} catch (err) {
		try {
			unlinkSync(temp);
		} catch {
			// best-effort cleanup
		}
		throw err;
	}
}

function describeError(err) {
	return err instanceof Error ? err.message : String(err);
}

/**
 * Delete one memory topic: unlink the file, then atomically drop every
 * `MEMORY.md` line pointing at it.
 */
export function deleteTopic(memoryDir, topic) {
	const target = resolveInside(memoryDir, topic.file);
	if (target === undefined) return { ok: false, error: "unsafe path in MEMORY.md" };
	try {
		unlinkSync(target);
	} catch (err) {
		if (err?.code !== "ENOENT") {
			return { ok: false, error: describeError(err) };
		}
	}
	if (!topic.indexed) return { ok: true };

	const indexPath = join(memoryDir, MEMORY_INDEX_NAME);
	let indexText;
	try {
		indexText = readFileSync(indexPath, "utf8");
	} catch {
		return { ok: true };
	}
	const updated = removeIndexEntry(indexText, topic.file);
	if (updated === indexText) return { ok: true };
	try {
		writeFileAtomic(indexPath, updated);
	} catch (err) {
		return {
			ok: false,
			error: `file deleted, but MEMORY.md was not updated: ${describeError(err)}`,
		};
	}
	return { ok: true };
}

/** UTF-8 byte length of a string. */
export function byteLength(text) {
	return Buffer.byteLength(text, "utf8");
}

/** Human-readable byte size (`623 B`, `1.2 KB`, `3.4 MB`). */
export function formatBytes(bytes) {
	if (bytes < 1024) return `${bytes} B`;
	const kb = bytes / 1024;
	if (kb < 1024) return `${kb < 10 ? kb.toFixed(1) : Math.round(kb)} KB`;
	return `${(kb / 1024).toFixed(1)} MB`;
}
