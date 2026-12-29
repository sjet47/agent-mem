// Pure path math for agent-mem. No fs, no external deps.
//
// Memory directory matches Claude Code's auto-memory layout so Claude Code, pi,
// dsh, and agy all read and write the same project memories:
// 1. `<config>/projects/<slug>/memory` (or `autoMemoryDirectory` when configured);
// 2. `<slug>` = resolved path with every char outside `[A-Za-z0-9]` replaced by `-`
//    (case kept, runs not collapsed), plus `-<base36 Java hashCode>` past 200 chars;
// 3. keyed on the enclosing git repo's main worktree (see git-root.mjs).
import { homedir } from "node:os";
import { join, resolve, sep } from "node:path";

export const MEMORY_INDEX_NAME = "MEMORY.md";
export const CLAUDE_PROJECTS_DIR = "projects";
export const CLAUDE_MEMORY_DIR_NAME = "memory";

/**
 * Claude Code's project key for a directory:
 * `/home/sjet/repo/agent-mem` -> `-home-sjet-repo-agent-mem`.
 * Past 200 characters, appends `-<base36(abs(javaHash(base)))>`.
 */
export function claudeSlugFor(dir) {
	const base = resolve(dir);
	const sanitized = base.replace(/[^a-zA-Z0-9]/g, "-");
	if (sanitized.length <= 200) return sanitized;
	return `${sanitized.slice(0, 200)}-${Math.abs(javaHash(base)).toString(36)}`;
}

/** Java's `String.hashCode`, used by Claude Code for the truncation suffix. */
function javaHash(text) {
	let hash = 0;
	for (let index = 0; index < text.length; index += 1) {
		hash = (Math.imul(hash, 31) + text.charCodeAt(index)) | 0;
	}
	return hash;
}

/**
 * Short display label for a memory root: `/home/sjet/repo/agent-mem` ->
 * `~/repo/agent-mem`. Derived from the real path, not the lossy slug.
 */
export function memoryRootLabel(memoryRoot, home = homedir()) {
	const resolved = resolve(memoryRoot);
	if (home === "") return resolved;
	const root = resolve(home);
	if (resolved === root) return "~";
	return resolved.startsWith(root + sep) ? `~${resolved.slice(root.length)}` : resolved;
}

/**
 * Where Claude Code keeps one project's memories. `autoMemoryDirectory` wins
 * when set: Claude Code then uses that one directory for every project.
 */
export function memoryDirFor(config, memoryRoot) {
	if (config.autoMemoryDirectory !== undefined) return config.autoMemoryDirectory;
	return join(
		config.configDir,
		CLAUDE_PROJECTS_DIR,
		claudeSlugFor(memoryRoot),
		CLAUDE_MEMORY_DIR_NAME,
	);
}

/** Resolve both `memoryDir` and `memoryIndex` for a given memory root. */
export function resolveMemoryPaths(config, memoryRoot) {
	const memoryDir = memoryDirFor(config, memoryRoot);
	return {
		memoryDir,
		memoryIndex: join(memoryDir, MEMORY_INDEX_NAME),
	};
}

/** Numeric OS user id; 0 on runtimes without `process.getuid`. */
export function currentUid() {
	return typeof process.getuid === "function" ? process.getuid() : 0;
}
