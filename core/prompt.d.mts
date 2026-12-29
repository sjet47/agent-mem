export declare const MEMORY_DIR_PLACEHOLDER: "<MEMORY_DIR>";
export declare const MEMORY_INDEX_HEADER: "## Memory index";
export declare const SNAPSHOT_TRUNCATED: string;
export declare const RULES_TEXT: string;

export interface BuildMemoryPromptOptions {
	maxChars?: number;
	leadingBlankLine?: boolean;
}

export declare function buildMemoryPrompt(
	memoryDir: string,
	snapshot: string,
	options?: BuildMemoryPromptOptions,
): string;
