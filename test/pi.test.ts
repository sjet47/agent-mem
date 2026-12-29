import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { claudeSlugFor } from "../core/paths.mjs";
import { resolveEditorCommand } from "../pi/editor.ts";
import agentMemPiExtension, { MEMORY_REFRESH_CUSTOM_TYPE } from "../pi/index.ts";
import { DEFAULT_MEMORY_SETTINGS, normalizeMemorySettings, readMemorySettings } from "../pi/settings.ts";

function withTempDir(fn: (dir: string) => void) {
	const dir = mkdtempSync(join(tmpdir(), "agent-mem-pi-test-"));
	try {
		fn(dir);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
}

describe("pi/settings & pi/editor", () => {
	it("normalizes memoryRefresh settings safely", () => {
		assert.deepEqual(normalizeMemorySettings(null), DEFAULT_MEMORY_SETTINGS);
		assert.deepEqual(normalizeMemorySettings({ memoryRefresh: false, memoryRefreshMaxChars: 500 }), {
			memoryRefresh: false,
			memoryRefreshMaxChars: 500,
		});
		assert.equal(normalizeMemorySettings({ memoryRefreshMaxChars: 999_999 }).memoryRefreshMaxChars, 200_000);
		assert.equal(normalizeMemorySettings({ memoryRefresh: "false" }).memoryRefresh, true);

		withTempDir((tmp) => {
			writeFileSync(join(tmp, "settings.json"), JSON.stringify({ memoryRefresh: false }), "utf8");
			assert.equal(readMemorySettings(tmp).memoryRefresh, false);
		});
	});

	it("resolves external editor in Ctrl+G priority order", () => {
		assert.equal(resolveEditorCommand("nvim", { VISUAL: "code", EDITOR: "vi" }), "nvim");
		assert.equal(resolveEditorCommand("  ", { VISUAL: "code", EDITOR: "vi" }), "code");
		assert.equal(resolveEditorCommand(undefined, { EDITOR: "vi" }), "vi");
		assert.equal(resolveEditorCommand(undefined, {}, "linux"), "nano");
		assert.equal(resolveEditorCommand(undefined, {}, "win32"), "notepad");
	});
});

describe("pi extension lifecycle", () => {
	it("appends frozen memory prompt, announces idle changes, and registers /memory without scratchpad", () => {
		withTempDir((tmp) => {
			const prevClaudeDir = process.env.CLAUDE_CONFIG_DIR;
			const claudeDir = join(tmp, "claude");
			const workspace = join(tmp, "proj");
			mkdirSync(workspace, { recursive: true });
			const memDir = join(claudeDir, "projects", claudeSlugFor(workspace), "memory");
			mkdirSync(memDir, { recursive: true });
			const memIndex = join(memDir, "MEMORY.md");
			writeFileSync(memIndex, "- [First](first.md) — initial\n", "utf8");
			process.env.CLAUDE_CONFIG_DIR = claudeDir;

			try {
				const handlers = new Map<string, (...args: any[]) => any>();
				const commands = new Map<string, any>();
				const fakePi = {
					on(event: string, fn: (...args: any[]) => any) {
						handlers.set(event, fn);
					},
					registerCommand(name: string, def: any) {
						commands.set(name, def);
					},
				} as unknown as ExtensionAPI;

				agentMemPiExtension(fakePi);

				assert.ok(commands.has("memory"));
				assert.equal(handlers.has("tool_call"), false);

				const ctx = {
					sessionManager: { getCwd: () => workspace },
					ui: { notify() {} },
				};
				handlers.get("session_start")!({}, ctx);

				const turn1 = handlers.get("before_agent_start")!({ systemPrompt: "BASE" });
				assert.ok(turn1.systemPrompt.startsWith("BASE\n\n# Memory"));
				assert.ok(turn1.systemPrompt.includes("- [First](first.md) — initial"));
				assert.ok(!turn1.systemPrompt.includes("# Scratchpad"));
				assert.equal(turn1.message, undefined);

				handlers.get("agent_end")!({ messages: [] });

				// External edit while idle
				writeFileSync(memIndex, "- [First](first.md) — initial\n- [Second](second.md) — external\n", "utf8");
				const turn2 = handlers.get("before_agent_start")!({ systemPrompt: "BASE" });
				assert.equal(turn2.systemPrompt, turn1.systemPrompt);
				assert.ok(turn2.message);
				assert.equal(turn2.message.customType, MEMORY_REFRESH_CUSTOM_TYPE);
				assert.equal(turn2.message.display, false);
				assert.ok(turn2.message.content.includes("- [Second](second.md) — external"));

				// Confirm delivery at agent_end -> next turn stays quiet
				handlers.get("agent_end")!({
					messages: [
						{
							role: "custom",
							customType: MEMORY_REFRESH_CUSTOM_TYPE,
							details: turn2.message.details,
						},
					],
				});
				const turn3 = handlers.get("before_agent_start")!({ systemPrompt: "BASE" });
				assert.equal(turn3.message, undefined);
			} finally {
				if (prevClaudeDir === undefined) delete process.env.CLAUDE_CONFIG_DIR;
				else process.env.CLAUDE_CONFIG_DIR = prevClaudeDir;
			}
		});
	});
});
