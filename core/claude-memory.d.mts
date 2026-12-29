import type { ClaudeMemoryConfig } from "./paths.mjs";

export declare const CLAUDE_CONFIG_DIR_ENV: "CLAUDE_CONFIG_DIR";
export declare function claudeConfigDir(env?: NodeJS.ProcessEnv, home?: string): string;
export declare function expandHome(targetPath: string, home?: string): string;
export declare function normalizeClaudeMemoryConfig(
	raw: unknown,
	configDir: string,
	home?: string,
): ClaudeMemoryConfig;
export declare function resolveClaudeMemoryConfig(
	env?: NodeJS.ProcessEnv,
	home?: string,
): ClaudeMemoryConfig;
