export interface MemoryFileInfo {
	name: string;
	size: number;
	mtimeMs: number;
}

export interface MemoryFrontmatter {
	name?: string;
	description?: string;
	type?: string;
	modified?: string;
}

export interface MemoryFileMeta {
	frontmatter?: MemoryFrontmatter;
	modifiedMs?: number;
}

export interface MemoryDocument {
	frontmatter?: MemoryFrontmatter;
	body: string;
}

export interface MemoryTopic {
	title: string;
	file: string;
	hook: string;
	indexed: boolean;
	exists: boolean;
	size?: number;
	mtimeMs?: number;
	type?: string;
	description?: string;
	modifiedMs?: number;
	hasFrontmatter?: boolean;
}

export declare function stripHook(raw: string): string;
export declare function normalizeLink(raw: string): string | undefined;
export declare function parseIndex(indexText: string): MemoryTopic[];
export declare function removeIndexEntry(indexText: string, file: string): string;
export declare function removeIndexEntriesForFile(
	indexText: string,
	file: string,
): { content: string; removedCount: number };
export declare function buildTopics(
	indexText: string,
	files?: MemoryFileInfo[],
	meta?: Map<string, MemoryFileMeta>,
): MemoryTopic[];
export declare function topicMatchText(topic: MemoryTopic): string;
export declare function parseModified(value: string | undefined): number | undefined;
export declare function splitFrontmatter(text: string): MemoryDocument;
