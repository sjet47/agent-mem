export declare const MEMORY_INDEX_NAME: "MEMORY.md";
export declare const CLAUDE_PROJECTS_DIR: "projects";
export declare const CLAUDE_MEMORY_DIR_NAME: "memory";

export interface ClaudeMemoryConfig {
	configDir: string;
	autoMemoryDirectory?: string;
}

export interface MemoryPaths {
	memoryDir: string;
	memoryIndex: string;
}

export declare function claudeSlugFor(dir: string): string;
export declare function memoryRootLabel(memoryRoot: string, home?: string): string;
export declare function memoryDirFor(config: ClaudeMemoryConfig, memoryRoot: string): string;
export declare function resolveMemoryPaths(config: ClaudeMemoryConfig, memoryRoot: string): MemoryPaths;
export declare function currentUid(): number;
