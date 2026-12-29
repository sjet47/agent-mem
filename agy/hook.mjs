#!/usr/bin/env node
// Antigravity lifecycle hook entrypoint for agent-mem.
// Handles SessionStart, PreInvocation, and Stop via stdin/stdout JSON.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { resolveClaudeMemoryConfig } from "../core/claude-memory.mjs";
import { memoryRootFor } from "../core/git-root.mjs";
import { resolveMemoryPaths } from "../core/paths.mjs";
import { prepareMemory } from "../core/prepare.mjs";
import { buildMemoryPrompt } from "../core/prompt.mjs";
import {
	baselineFromSnapshot,
	buildMemoryRefresh,
	DEFAULT_REFRESH_MAX_CHARS,
	probeIndex,
	sameIndex,
} from "../core/refresh.mjs";
import { pruneOldStates, readSessionState, stateDirFor, writeSessionState } from "./state.mjs";

const MAX_REFRESH_CHARS_LIMIT = 200_000;

function extractCwd(payload) {
	if (typeof payload?.cwd === "string" && payload.cwd.trim() !== "") return payload.cwd.trim();
	if (Array.isArray(payload?.workspacePaths) && typeof payload.workspacePaths[0] === "string") {
		const first = payload.workspacePaths[0].trim();
		if (first !== "") return first;
	}
	return undefined;
}

function isRefreshEnabled(env) {
	const raw = env.AGENT_MEM_REFRESH ?? env.AGY_NOTE_REFRESH;
	const flag = raw?.trim().toLowerCase();
	return flag !== "0" && flag !== "false" && flag !== "off";
}

function refreshMaxChars(env) {
	const raw = (env.AGENT_MEM_REFRESH_MAX_CHARS ?? env.AGY_NOTE_REFRESH_MAX_CHARS)?.trim();
	if (!raw) return DEFAULT_REFRESH_MAX_CHARS;
	const parsed = Number(raw);
	if (!Number.isFinite(parsed) || parsed < 1) return DEFAULT_REFRESH_MAX_CHARS;
	return Math.min(Math.floor(parsed), MAX_REFRESH_CHARS_LIMIT);
}

function resolvePathsForCwd(cwd, env, home) {
	const root = memoryRootFor(cwd);
	const claude = resolveClaudeMemoryConfig(env, home);
	return { ...resolveMemoryPaths(claude, root), memoryRoot: root };
}

/**
 * Pure dispatcher for hook events (exported for unit & integration tests).
 */
export function handleHookEvent(eventName, payload, opts = {}) {
	const env = opts.env ?? process.env;
	const stateDir = opts.stateDir ?? stateDirFor(env);
	const conversationId = typeof payload?.conversationId === "string" ? payload.conversationId : "";
	const cwd = extractCwd(payload);

	if (eventName === "SessionStart") {
		if (!cwd) return {};
		const paths = resolvePathsForCwd(cwd, env, opts.home);
		const prepared = prepareMemory(paths.memoryDir);
		const baseline = baselineFromSnapshot(prepared.snapshot, prepared.stat);

		if (conversationId) {
			writeSessionState(stateDir, conversationId, {
				memoryDir: paths.memoryDir,
				memoryIndex: paths.memoryIndex,
				memoryRoot: paths.memoryRoot,
				idle: false,
				baseline,
			});
			pruneOldStates(stateDir);
		}

		return {
			injectSteps: [
				{
					systemMessage: {
						systemMessage: buildMemoryPrompt(paths.memoryDir, prepared.snapshot),
					},
				},
			],
		};
	}

	if (eventName === "PreInvocation") {
		if (!isRefreshEnabled(env) || !conversationId) return {};
		const state = readSessionState(stateDir, conversationId);
		if (!state) {
			if (cwd) {
				const paths = resolvePathsForCwd(cwd, env, opts.home);
				const probe = probeIndex(paths.memoryIndex);
				writeSessionState(stateDir, conversationId, {
					memoryDir: paths.memoryDir,
					memoryIndex: paths.memoryIndex,
					memoryRoot: paths.memoryRoot,
					idle: false,
					baseline: probe.kind === "unstable" ? undefined : probe,
				});
			}
			return {};
		}

		if (!state.idle) return {};

		const probe = probeIndex(state.memoryIndex, state.baseline);
		if (probe.kind === "unstable") {
			writeSessionState(stateDir, conversationId, { ...state, idle: false });
			return {};
		}

		if (!state.baseline || sameIndex(state.baseline, probe)) {
			writeSessionState(stateDir, conversationId, {
				...state,
				idle: false,
				baseline: probe,
			});
			return {};
		}

		const text = buildMemoryRefresh({
			indexPath: state.memoryIndex,
			previous: state.baseline,
			current: probe,
			maxChars: refreshMaxChars(env),
		});

		writeSessionState(stateDir, conversationId, {
			...state,
			idle: false,
			baseline: probe,
		});

		return {
			injectSteps: [
				{
					systemMessage: {
						systemMessage: text,
					},
				},
			],
		};
	}

	if (eventName === "Stop") {
		if (isRefreshEnabled(env) && conversationId) {
			let state = readSessionState(stateDir, conversationId);
			if (!state && cwd) {
				const paths = resolvePathsForCwd(cwd, env, opts.home);
				state = {
					memoryDir: paths.memoryDir,
					memoryIndex: paths.memoryIndex,
					memoryRoot: paths.memoryRoot,
					idle: true,
					baseline: undefined,
				};
			}
			if (state) {
				const probe = probeIndex(state.memoryIndex, state.baseline);
				writeSessionState(stateDir, conversationId, {
					...state,
					idle: true,
					baseline: probe.kind === "unstable" ? state.baseline : probe,
				});
			}
		}
		return { decision: "allow" };
	}

	return {};
}

function main() {
	const raw = readFileSync(0, "utf8").trim();
	const payload = raw ? JSON.parse(raw) : {};
	const eventName = process.argv[2] || payload.hookEventName || "";
	try {
		const output = handleHookEvent(eventName, payload);
		process.stdout.write(`${JSON.stringify(output)}\n`);
	} catch (error) {
		const message = error instanceof Error ? error.message : String(error);
		process.stderr.write(`agent-mem (${eventName}): ${message}\n`);
		const fallback = eventName === "Stop" ? { decision: "allow" } : {};
		process.stdout.write(`${JSON.stringify(fallback)}\n`);
	}
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
	main();
}
