// Per-conversation state persistence across short-lived Antigravity hook runs.
// Stores the MEMORY.md baseline and whether the session is currently in an
// idle window between turns (`Stop` -> next `PreInvocation`).
import { createHash } from "node:crypto";
import { mkdirSync, readdirSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { currentUid } from "../core/paths.mjs";

const STATE_VERSION = 1;
const STALE_MS = 14 * 24 * 60 * 60 * 1000;

/**
 * Directory holding per-conversation state files.
 * Prefers `PLUGIN_DATA` (set by agy for installed plugins), falling back to a
 * per-user directory under `tmpdir()` when mounted via `plugins.json`.
 */
export function stateDirFor(env = process.env, tmpDir = tmpdir(), uid = currentUid()) {
	const pluginData = env.PLUGIN_DATA?.trim();
	if (pluginData) return join(pluginData, "sessions");
	return join(tmpDir, `agent-mem-${uid}`, "sessions");
}

function stateFilePath(stateDir, conversationId) {
	const key = createHash("sha256").update(String(conversationId)).digest("hex").slice(0, 32);
	return join(stateDir, `${key}.json`);
}

function serializeBaseline(baseline) {
	if (!baseline) return undefined;
	if (baseline.kind === "missing") return { kind: "missing" };
	return {
		kind: "present",
		mtimeNs: baseline.mtimeNs.toString(),
		size: baseline.size,
		digest: baseline.digest,
		content: baseline.content,
	};
}

function deserializeBaseline(raw) {
	if (typeof raw !== "object" || raw === null) return undefined;
	if (raw.kind === "missing") return { kind: "missing" };
	if (
		raw.kind === "present" &&
		typeof raw.mtimeNs === "string" &&
		typeof raw.size === "number" &&
		typeof raw.digest === "string" &&
		typeof raw.content === "string"
	) {
		try {
			return {
				kind: "present",
				mtimeNs: BigInt(raw.mtimeNs),
				size: raw.size,
				digest: raw.digest,
				content: raw.content,
			};
		} catch {
			return undefined;
		}
	}
	return undefined;
}

/** Read state for a conversation, or `undefined` if missing / corrupt. */
export function readSessionState(stateDir, conversationId) {
	if (!conversationId) return undefined;
	try {
		const raw = JSON.parse(readFileSync(stateFilePath(stateDir, conversationId), "utf8"));
		if (
			typeof raw !== "object" ||
			raw === null ||
			raw.version !== STATE_VERSION ||
			typeof raw.memoryDir !== "string" ||
			typeof raw.memoryIndex !== "string" ||
			typeof raw.idle !== "boolean"
		) {
			return undefined;
		}
		return {
			memoryDir: raw.memoryDir,
			memoryIndex: raw.memoryIndex,
			memoryRoot: typeof raw.memoryRoot === "string" && raw.memoryRoot ? raw.memoryRoot : undefined,
			idle: raw.idle,
			baseline: deserializeBaseline(raw.baseline),
		};
	} catch {
		return undefined;
	}
}

/** Atomically write state for a conversation. */
export function writeSessionState(stateDir, conversationId, state) {
	if (!conversationId) return;
	mkdirSync(stateDir, { recursive: true, mode: 0o700 });
	const target = stateFilePath(stateDir, conversationId);
	const tmp = `${target}.${process.pid}.${Date.now()}.tmp`;
	const record = {
		version: STATE_VERSION,
		memoryDir: state.memoryDir,
		memoryIndex: state.memoryIndex,
		idle: state.idle,
		baseline: serializeBaseline(state.baseline),
	};
	if (typeof state.memoryRoot === "string" && state.memoryRoot) {
		record.memoryRoot = state.memoryRoot;
	}
	writeFileSync(tmp, JSON.stringify(record), { encoding: "utf8", mode: 0o600 });
	renameSync(tmp, target);
}

/**
 * List valid recorded sessions sorted by most recently modified first.
 * Used by the Memory sidecar panel to default to the active project. Never throws.
 */
export function listRecentSessions(stateDir) {
	const sessions = [];
	try {
		for (const name of readdirSync(stateDir)) {
			if (!name.endsWith(".json")) continue;
			const full = join(stateDir, name);
			try {
				const st = statSync(full);
				if (!st.isFile()) continue;
				const raw = JSON.parse(readFileSync(full, "utf8"));
				if (
					typeof raw !== "object" ||
					raw === null ||
					raw.version !== STATE_VERSION ||
					typeof raw.memoryDir !== "string" ||
					typeof raw.memoryIndex !== "string"
				) {
					continue;
				}
				sessions.push({
					memoryDir: raw.memoryDir,
					memoryIndex: raw.memoryIndex,
					memoryRoot:
						typeof raw.memoryRoot === "string" && raw.memoryRoot ? raw.memoryRoot : undefined,
					mtimeMs: st.mtimeMs,
				});
			} catch {
				// ignore unreadable or half-written state files
			}
		}
	} catch {
		return [];
	}
	sessions.sort((a, b) => b.mtimeMs - a.mtimeMs);
	return sessions;
}

/** Best-effort cleanup of stale state files older than 14 days. Never throws. */
export function pruneOldStates(stateDir, nowMs = Date.now(), maxAgeMs = STALE_MS) {
	try {
		for (const name of readdirSync(stateDir)) {
			if (!name.endsWith(".json")) continue;
			const full = join(stateDir, name);
			try {
				const st = statSync(full);
				if (nowMs - st.mtimeMs > maxAgeMs) unlinkSync(full);
			} catch {
				// ignore individual file errors
			}
		}
	} catch {
		// stateDir doesn't exist yet or unreadable — ignore
	}
}
