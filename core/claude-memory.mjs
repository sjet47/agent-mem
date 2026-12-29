// Filesystem/env half of the memory location: mirrors Claude Code's
// `$CLAUDE_CONFIG_DIR` (else `~/.claude`) and `autoMemoryDirectory` user setting
// so Claude Code, pi, dsh, and agy all land on the exact same directory.
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";

export const CLAUDE_CONFIG_DIR_ENV = "CLAUDE_CONFIG_DIR";

/** Claude Code's config dir: `$CLAUDE_CONFIG_DIR`, else `<home>/.claude`. */
export function claudeConfigDir(env = process.env, home = homedir()) {
	const configured = env[CLAUDE_CONFIG_DIR_ENV]?.trim();
	if (configured !== undefined && configured !== "") return expandHome(configured, home);
	return join(home, ".claude");
}

/** Expand a leading `~/` (the only expansion Claude Code performs on it). */
export function expandHome(targetPath, home = homedir()) {
	if (targetPath === "~") return resolve(home);
	if (targetPath.startsWith("~/")) return resolve(join(home, targetPath.slice(2)));
	return resolve(targetPath);
}

/**
 * Normalize a parsed Claude Code settings object into the memory config.
 * Unknown or mistyped values fall back to the default layout.
 */
export function normalizeClaudeMemoryConfig(raw, configDir, home = homedir()) {
	if (typeof raw !== "object" || raw === null) return { configDir };
	const value = raw.autoMemoryDirectory;
	if (typeof value !== "string" || value.trim() === "") return { configDir };
	return { configDir, autoMemoryDirectory: expandHome(value.trim(), home) };
}

/** Read `<configDir>/settings.json`; unreadable or malformed means defaults. */
export function resolveClaudeMemoryConfig(env = process.env, home = homedir()) {
	const configDir = claudeConfigDir(env, home);
	try {
		const raw = JSON.parse(readFileSync(join(configDir, "settings.json"), "utf8"));
		return normalizeClaudeMemoryConfig(raw, configDir, home);
	} catch {
		return { configDir };
	}
}
