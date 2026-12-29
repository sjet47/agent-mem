// Filesystem setup at session start: ensure the project memory dir and
// MEMORY.md exist, then take a stat-bracketed snapshot of MEMORY.md.
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { MEMORY_INDEX_NAME } from "./paths.mjs";

/**
 * Create `memoryDir` and an empty `MEMORY.md` if missing, then read `MEMORY.md`
 * as the session snapshot. Idempotent.
 *
 * Returns `{ snapshot, stat }`; `stat` is omitted when the file changed while
 * being read, so the refresh tracker re-reads cleanly on the next turn.
 */
export function prepareMemory(memoryDir) {
	mkdirSync(memoryDir, { recursive: true });
	const memoryIndex = join(memoryDir, MEMORY_INDEX_NAME);
	if (!existsSync(memoryIndex)) writeFileSync(memoryIndex, "", "utf8");

	const before = statSync(memoryIndex, { bigint: true });
	const snapshot = readFileSync(memoryIndex, "utf8");
	const after = statSync(memoryIndex, { bigint: true });
	if (before.mtimeNs !== after.mtimeNs || before.size !== after.size) {
		return { snapshot };
	}
	return {
		snapshot,
		stat: { mtimeNs: after.mtimeNs, size: Number(after.size) },
	};
}
