import type { MemoryFileInfo, MemoryFileMeta, MemoryTopic } from "./memory-index.mjs";

export type MemoryBody = { ok: true; text: string } | { ok: false; error: string };
export type MemoryMutationResult = { ok: true } | { ok: false; error: string };

export declare function listMemoryFiles(memoryDir: string): MemoryFileInfo[] | undefined;
export declare function loadTopics(memoryDir: string): MemoryTopic[];
export declare function loadMeta(
	memoryDir: string,
	files: MemoryFileInfo[] | undefined,
): Map<string, MemoryFileMeta> | undefined;
export declare function resolveInside(dir: string, file: string): string | undefined;
export declare function isSafeMemoryFilename(filename: string): boolean;
export declare function readTopicBody(memoryDir: string, file: string): MemoryBody;
export declare function writeFileAtomic(filePath: string, text: string): void;
export declare function deleteTopic(memoryDir: string, topic: MemoryTopic): MemoryMutationResult;
export declare function byteLength(text: string): number;
export declare function formatBytes(bytes: number): string;
