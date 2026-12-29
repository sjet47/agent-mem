// agent-mem extension for pi — persistent project-level file-based memory
// shared with Claude Code, Antigravity, and DeepSeek Harness.
//
// Three lifecycle hooks, zero registered model tools, one `/memory` TUI command:
//   session_start        ensure memory dir + MEMORY.md, take frozen snapshot
//   before_agent_start   append rules + snapshot; announce idle external edits
//   agent_end            adopt closing MEMORY.md baseline
import type { BeforeAgentStartEventResult, ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { getAgentDir, getMarkdownTheme } from "@earendil-works/pi-coding-agent";
import { resolveClaudeMemoryConfig } from "../core/claude-memory.mjs";
import { memoryRootFor } from "../core/git-root.mjs";
import { deleteTopic, loadTopics, readTopicBody, resolveInside } from "../core/memory-store.mjs";
import { memoryRootLabel, resolveMemoryPaths } from "../core/paths.mjs";
import { prepareMemory } from "../core/prepare.mjs";
import { buildMemoryPrompt } from "../core/prompt.mjs";
import {
	baselineFromSnapshot,
	deliveredRefreshIds,
	MemoryRefreshTracker,
} from "../core/refresh.mjs";
import { MemoryBrowserOverlay } from "./browser.ts";
import { editFileInEditor, readExternalEditorSetting, resolveEditorCommand } from "./editor.ts";
import { readMemorySettings } from "./settings.ts";

export const MEMORY_REFRESH_CUSTOM_TYPE = "agent-mem-refresh";

export default function agentMemPiExtension(pi: ExtensionAPI) {
	let ready = false;
	let memoryDir = "";
	let memoryRoot = "";
	let snapshot = "";
	let refresh: MemoryRefreshTracker | undefined;

	pi.on("session_start", (_event, ctx) => {
		try {
			const root = memoryRootFor(ctx.sessionManager.getCwd());
			const claude = resolveClaudeMemoryConfig(process.env);
			const paths = resolveMemoryPaths(claude, root);
			const prepared = prepareMemory(paths.memoryDir);
			memoryDir = paths.memoryDir;
			memoryRoot = root;
			snapshot = prepared.snapshot;

			const settings = readMemorySettings(getAgentDir());
			refresh = settings.memoryRefresh
				? new MemoryRefreshTracker({
						indexPath: paths.memoryIndex,
						baseline: baselineFromSnapshot(prepared.snapshot, prepared.stat),
						maxChars: settings.memoryRefreshMaxChars,
					})
				: undefined;
			ready = true;
		} catch (err) {
			ready = false;
			memoryDir = "";
			memoryRoot = "";
			snapshot = "";
			refresh = undefined;
			ctx.ui.notify(
				`agent-mem init failed — memory disabled: ${err instanceof Error ? err.message : String(err)}`,
				"error",
			);
		}
	});

	pi.on("before_agent_start", (event) => {
		if (!ready) return undefined;
		const result: BeforeAgentStartEventResult = {
			systemPrompt:
				event.systemPrompt + buildMemoryPrompt(memoryDir, snapshot, { leadingBlankLine: true }),
		};
		const announcement = refresh?.beginTurn();
		if (announcement !== undefined) {
			result.message = {
				customType: MEMORY_REFRESH_CUSTOM_TYPE,
				content: announcement.text,
				display: false,
				details: { refreshId: announcement.refreshId },
			};
		}
		return result;
	});

	pi.on("agent_end", (event) => {
		refresh?.endTurn(deliveredRefreshIds(event.messages, MEMORY_REFRESH_CUSTOM_TYPE));
	});

	pi.registerCommand("memory", {
		description: "Browse this project's memories (MEMORY.md topics)",
		handler: async (_args, ctx) => {
			if (!ready || memoryDir === "") {
				ctx.ui.notify("agent-mem is not initialized in this session — nothing to browse.", "warning");
				return;
			}
			if (ctx.mode !== "tui") {
				ctx.ui.notify("The memory browser needs the interactive TUI.", "warning");
				return;
			}
			const topics = loadTopics(memoryDir);
			const label = memoryRootLabel(memoryRoot);
			const editorCommand = resolveEditorCommand(
				readExternalEditorSetting(getAgentDir()),
				process.env,
			);
			await ctx.ui.custom<void>(
				(tui, theme, keybindings, done) => {
					const overlay = new MemoryBrowserOverlay({
						topics,
						label,
						memoryDir,
						terminalRows: () => tui.terminal.rows,
						now: () => Date.now(),
						theme,
						markdownTheme: getMarkdownTheme(),
						keybindings,
						readBody: (topic) => readTopicBody(memoryDir, topic.file),
						reloadTopics: () => loadTopics(memoryDir),
						deleteTopic: (topic) => deleteTopic(memoryDir, topic),
						editFile: async (topic) => {
							const target = resolveInside(memoryDir, topic.file);
							if (target === undefined) return "unsafe path in MEMORY.md";
							tui.stop();
							try {
								const result = await editFileInEditor(editorCommand, target);
								return result.ok ? undefined : result.error;
							} finally {
								tui.start();
								tui.requestRender(true);
							}
						},
						requestRender: () => tui.requestRender(true),
						onDone: () => done(undefined),
					});
					return {
						get focused() {
							return overlay.focused;
						},
						set focused(value: boolean) {
							overlay.focused = value;
						},
						render: (width: number) => overlay.render(width),
						invalidate: () => overlay.invalidate(),
						handleInput: (data: string) => {
							overlay.handleInput(data);
							tui.requestRender();
						},
					};
				},
				{
					overlay: true,
					overlayOptions: { anchor: "center", width: "80%", minWidth: 56, margin: 1 },
				},
			);
		},
	});
}
