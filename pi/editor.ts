// External-editor helper for the `/memory` detail view in pi.
// Resolves the same editor chain as pi's built-in Ctrl+G:
// `settings.externalEditor` -> `VISUAL` -> `EDITOR` -> platform default.
import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";

export type EditorResult = { ok: true } | { ok: false; error: string };

export function resolveEditorCommand(
	externalEditorSetting: unknown,
	env: NodeJS.ProcessEnv,
	platform: NodeJS.Platform = process.platform,
): string {
	if (typeof externalEditorSetting === "string" && externalEditorSetting.trim() !== "") {
		return externalEditorSetting;
	}
	const environmentEditor = env.VISUAL || env.EDITOR;
	if (environmentEditor) return environmentEditor;
	return platform === "win32" ? "notepad" : "nano";
}

export function readExternalEditorSetting(agentDir: string): unknown {
	try {
		const settings = JSON.parse(readFileSync(join(agentDir, "settings.json"), "utf8")) as {
			externalEditor?: unknown;
		};
		return settings.externalEditor;
	} catch {
		return undefined;
	}
}

export async function editFileInEditor(command: string, filePath: string): Promise<EditorResult> {
	const [editor, ...args] = command.split(" ").filter((part) => part !== "");
	if (editor === undefined) return { ok: false, error: "no external editor configured" };
	return new Promise<EditorResult>((resolve) => {
		let settled = false;
		const finish = (result: EditorResult) => {
			if (settled) return;
			settled = true;
			resolve(result);
		};
		try {
			const child = spawn(editor, [...args, filePath], {
				stdio: "inherit",
				shell: process.platform === "win32",
			});
			child.on("error", (err) => finish({ ok: false, error: err.message }));
			child.on("close", (code) =>
				finish(code === 0 ? { ok: true } : { ok: false, error: `editor exited with code ${code}` }),
			);
		} catch (err) {
			finish({ ok: false, error: err instanceof Error ? err.message : String(err) });
		}
	});
}
