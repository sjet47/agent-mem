// agent-mem settings for pi, read from `<agentDir>/settings.json`.
// Missing, unreadable, or mistyped values fall back to defaults (refresh on).
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { DEFAULT_REFRESH_MAX_CHARS } from "../core/refresh.mjs";

export interface MemorySettings {
	/** Announce MEMORY.md changes made between turns. Defaults to true. */
	memoryRefresh: boolean;
	/** Cap on the MEMORY.md content copied into one refresh message. */
	memoryRefreshMaxChars: number;
}

export const DEFAULT_MEMORY_SETTINGS: MemorySettings = {
	memoryRefresh: true,
	memoryRefreshMaxChars: DEFAULT_REFRESH_MAX_CHARS,
};

const MAX_REFRESH_CHARS_LIMIT = 200_000;

export function normalizeMemorySettings(raw: unknown): MemorySettings {
	if (typeof raw !== "object" || raw === null) return { ...DEFAULT_MEMORY_SETTINGS };
	const record = raw as { memoryRefresh?: unknown; memoryRefreshMaxChars?: unknown };
	const memoryRefresh = record.memoryRefresh === false ? false : true;
	const configured = record.memoryRefreshMaxChars;
	const memoryRefreshMaxChars =
		typeof configured === "number" && Number.isFinite(configured) && configured >= 1
			? Math.min(Math.floor(configured), MAX_REFRESH_CHARS_LIMIT)
			: DEFAULT_MEMORY_SETTINGS.memoryRefreshMaxChars;
	return { memoryRefresh, memoryRefreshMaxChars };
}

export function readMemorySettings(agentDir: string): MemorySettings {
	try {
		return normalizeMemorySettings(JSON.parse(readFileSync(join(agentDir, "settings.json"), "utf8")));
	} catch {
		return { ...DEFAULT_MEMORY_SETTINGS };
	}
}
