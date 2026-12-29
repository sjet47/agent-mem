import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	unlinkSync,
	utimesSync,
	writeFileSync,
} from "node:fs";
import { createServer } from "node:net";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { runInNewContext } from "node:vm";
import { handleHookEvent } from "../agy/hook.mjs";
import { claudeSlugFor } from "../core/paths.mjs";
import { MEMORY_INDEX_HEADER } from "../core/prompt.mjs";
import { createMemorySidecarRoutes } from "../sidecars/memory_panel/routes.mjs";

const REPO_ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const SIDECAR_DIR = join(REPO_ROOT, "sidecars", "memory_panel");
const SIDECAR_SDK_LIB = join(homedir(), ".gemini", "antigravity", "lib", "node_modules");

function withTempDir(fn) {
	const dir = mkdtempSync(join(tmpdir(), "agent-mem-agy-test-"));
	try {
		return fn(dir);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
}

async function withTempDirAsync(fn) {
	const dir = mkdtempSync(join(tmpdir(), "agent-mem-agy-test-"));
	try {
		return await fn(dir);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
}

function runHookCli(eventName, payload, env) {
	const stdout = execFileSync("node", ["./agy/hook.mjs", eventName], {
		cwd: REPO_ROOT,
		input: JSON.stringify(payload),
		encoding: "utf8",
		env: { ...process.env, ...env },
	});
	return JSON.parse(stdout);
}

function getFreePort() {
	return new Promise((resolve, reject) => {
		const srv = createServer();
		srv.listen(0, "127.0.0.1", () => {
			const { port } = srv.address();
			srv.close(() => resolve(port));
		});
		srv.on("error", reject);
	});
}

describe("agy hook lifecycle (CLI & in-process)", () => {
	it("injects frozen snapshot on SessionStart, absorbs own writes, and announces idle external edits", () => {
		withTempDir((tmp) => {
			const claudeDir = join(tmp, "claude");
			const workspace = join(tmp, "project");
			const stateDir = join(tmp, "state");
			mkdirSync(workspace, { recursive: true });

			const env = { CLAUDE_CONFIG_DIR: claudeDir, PLUGIN_DATA: stateDir };
			const convId = "conv-1234";

			const memDir = join(claudeDir, "projects", claudeSlugFor(workspace), "memory");
			const memIndex = join(memDir, "MEMORY.md");
			mkdirSync(memDir, { recursive: true });
			writeFileSync(memIndex, "- [Initial](initial.md) — existing note\n", "utf8");

			const startOut = runHookCli(
				"SessionStart",
				{ conversationId: convId, cwd: workspace, hookEventName: "SessionStart" },
				env,
			);
			assert.equal(startOut.injectSteps.length, 1);
			const startMsg = startOut.injectSteps[0].systemMessage.systemMessage;
			assert.ok(startMsg.includes(memDir));
			assert.ok(startMsg.includes("- [Initial](initial.md) — existing note"));

			// Own write mid-turn stays silent
			writeFileSync(
				memIndex,
				"- [Initial](initial.md) — existing note\n- [Self](self.md) — turn 1\n",
				"utf8",
			);
			assert.deepEqual(
				runHookCli("PreInvocation", { conversationId: convId, cwd: workspace }, env),
				{},
			);

			// Stop absorbs own write and marks idle
			assert.deepEqual(
				runHookCli("Stop", { conversationId: convId, cwd: workspace }, env),
				{ decision: "allow" },
			);

			// Touch with same bytes stays silent
			const future = new Date(Date.now() + 5000);
			utimesSync(memIndex, future, future);
			assert.deepEqual(
				runHookCli("PreInvocation", { conversationId: convId, cwd: workspace }, env),
				{},
			);

			// External edit while idle gets announced
			assert.deepEqual(
				runHookCli("Stop", { conversationId: convId, cwd: workspace }, env),
				{ decision: "allow" },
			);
			writeFileSync(
				memIndex,
				"- [Initial](initial.md) — existing note\n- [External](ext.md) — claude code\n",
				"utf8",
			);
			const refresh = runHookCli(
				"PreInvocation",
				{ conversationId: convId, cwd: workspace },
				env,
			);
			assert.equal(refresh.injectSteps.length, 1);
			const text = refresh.injectSteps[0].systemMessage.systemMessage;
			assert.ok(text.includes(`Updated memory: ${memIndex}`));
			assert.ok(text.includes("- [External](ext.md) — claude code"));
			assert.ok(text.includes("- [Self](self.md) — turn 1"));

			// External removal while idle gets announced
			assert.deepEqual(
				runHookCli("Stop", { conversationId: convId, cwd: workspace }, env),
				{ decision: "allow" },
			);
			unlinkSync(memIndex);
			const removed = runHookCli(
				"PreInvocation",
				{ conversationId: convId, cwd: workspace },
				env,
			);
			assert.ok(
				removed.injectSteps[0].systemMessage.systemMessage.includes(
					`Memory index removed: ${memIndex}`,
				),
			);
		});
	});

	it("respects AGENT_MEM_REFRESH=false and legacy AGY_NOTE_REFRESH=false", () => {
		withTempDir((tmp) => {
			const claudeDir = join(tmp, "claude");
			const workspace = join(tmp, "proj");
			const stateDir = join(tmp, "state");
			mkdirSync(workspace, { recursive: true });

			for (const flagName of ["AGENT_MEM_REFRESH", "AGY_NOTE_REFRESH"]) {
				const env = { CLAUDE_CONFIG_DIR: claudeDir, [flagName]: "false" };
				const out = handleHookEvent(
					"SessionStart",
					{ conversationId: `c-${flagName}`, cwd: workspace },
					{ env, stateDir, home: tmp },
				);
				assert.equal(out.injectSteps.length, 1);
				assert.ok(!out.injectSteps[0].systemMessage.systemMessage.includes(MEMORY_INDEX_HEADER));
				handleHookEvent("Stop", { conversationId: `c-${flagName}`, cwd: workspace }, { env, stateDir, home: tmp });
				const memIndex = join(claudeDir, "projects", claudeSlugFor(workspace), "memory", "MEMORY.md");
				writeFileSync(memIndex, `- [New](${flagName}.md) — changed\n`, "utf8");
				assert.deepEqual(
					handleHookEvent("PreInvocation", { conversationId: `c-${flagName}`, cwd: workspace }, { env, stateDir, home: tmp }),
					{},
				);
				unlinkSync(memIndex);
			}
		});
	});
});

describe("agy sidecar routes, markdown renderer & live HTTP", () => {
	it("escapes HTML and renders wikilinks safely", () => {
		const sandbox = { globalThis: {} };
		sandbox.globalThis = sandbox;
		runInNewContext(readFileSync(join(SIDECAR_DIR, "markdown.js"), "utf8"), sandbox);
		const { renderMarkdown } = sandbox.AgyNoteMarkdown;
		const html = renderMarkdown("<script>alert(1)</script> [[linked]]", [
			{ slug: "linked", label: "linked", exists: true, filename: "linked.md" },
		]);
		assert.ok(!html.includes("<script>"));
		assert.ok(html.includes('data-wikilink-file="linked.md"'));
	});

	it("serves workspace-scoped list, detail, and deletion synced with PreInvocation", () => {
		withTempDir((tmp) => {
			const claudeDir = join(tmp, "claude");
			const stateDir = join(tmp, "state");
			const workspace = join(tmp, "demo");
			mkdirSync(workspace, { recursive: true });
			const memDir = join(claudeDir, "projects", claudeSlugFor(workspace), "memory");
			mkdirSync(memDir, { recursive: true });
			writeFileSync(join(memDir, "MEMORY.md"), "- [Demo](demo.md) — hook\n", "utf8");
			writeFileSync(
				join(memDir, "demo.md"),
				"---\nname: demo\ndescription: Demo\nmetadata:\n  type: project\n---\nBody.\n",
				"utf8",
			);

			const hookOpts = { env: { CLAUDE_CONFIG_DIR: claudeDir }, stateDir, home: tmp };
			handleHookEvent("SessionStart", { conversationId: "conv-sc", cwd: workspace }, hookOpts);
			handleHookEvent("Stop", { conversationId: "conv-sc", cwd: workspace }, hookOpts);

			const routes = createMemorySidecarRoutes({
				env: { CLAUDE_CONFIG_DIR: claudeDir },
				home: tmp,
				stateDir,
			});
			const wsUri = pathToFileURL(workspace).href;
			const listed = routes.listMemories({ workspaceUri: wsUri });
			assert.equal(listed.status, 200);
			assert.equal(listed.body.memories.length, 1);

			const detail = routes.getMemory({
				projectSlug: claudeSlugFor(workspace),
				filename: "demo.md",
			});
			assert.equal(detail.status, 200);
			assert.equal(detail.body.memory.body.trim(), "Body.");

			const del = routes.deleteMemory({
				projectSlug: claudeSlugFor(workspace),
				filename: "demo.md",
				workspaceUri: wsUri,
			});
			assert.equal(del.status, 200);
			assert.equal(del.body.memories.length, 0);
			assert.equal(existsSync(join(memDir, "demo.md")), false);

			const refresh = handleHookEvent(
				"PreInvocation",
				{ conversationId: "conv-sc", cwd: workspace },
				hookOpts,
			);
			assert.equal(refresh.injectSteps.length, 1);
			assert.ok(refresh.injectSteps[0].systemMessage.systemMessage.includes("demo.md"));
		});
	});

	it("boots real SidecarApp HTTP server when sidecar_sdk is installed", async (t) => {
		const registerLoader = join(SIDECAR_SDK_LIB, "sidecar_sdk", "register_loader.js");
		if (!existsSync(registerLoader)) {
			t.skip("sidecar_sdk not installed on this host");
			return;
		}
		await withTempDirAsync(async (tmp) => {
			const claudeDir = join(tmp, "claude");
			const workspace = join(tmp, "live");
			mkdirSync(workspace, { recursive: true });
			const memDir = join(claudeDir, "projects", claudeSlugFor(workspace), "memory");
			mkdirSync(memDir, { recursive: true });
			writeFileSync(join(memDir, "MEMORY.md"), "- [Live](live.md) — test\n", "utf8");
			writeFileSync(join(memDir, "live.md"), "---\nname: live\ntype: feedback\n---\nHi.\n", "utf8");

			const port = await getFreePort();
			const token = "test-token";
			const child = spawn("node", ["--import", registerLoader, join(SIDECAR_DIR, "main.mjs")], {
				cwd: SIDECAR_DIR,
				env: {
					...process.env,
					CLAUDE_CONFIG_DIR: claudeDir,
					HOME: tmp,
					ANTIGRAVITY_LS_ADDRESS: "127.0.0.1:5387",
					ANTIGRAVITY_CSRF_TOKEN: "dummy-csrf",
					ANTIGRAVITY_SIDECAR_WEB_PORT: String(port),
					ANTIGRAVITY_SIDECAR_UI_TOKEN: token,
				},
				stdio: ["ignore", "pipe", "pipe"],
			});
			try {
				await new Promise((resolve, reject) => {
					const timer = setTimeout(() => reject(new Error("Sidecar startup timeout")), 5000);
					let stderr = "";
					child.stderr.setEncoding("utf8");
					child.stderr.on("data", (d) => {
						stderr += d;
					});
					child.stdout.setEncoding("utf8");
					child.stdout.on("data", (chunk) => {
						if (chunk.includes("listening on")) {
							clearTimeout(timer);
							resolve();
						}
					});
					child.on("exit", (code) => {
						clearTimeout(timer);
						reject(new Error(`Sidecar exited (${code}): ${stderr}`));
					});
				});

				const base = `http://127.0.0.1:${port}`;
				const pageRes = await fetch(`${base}/`);
				assert.equal(pageRes.status, 200);
				const wsUri = encodeURIComponent(pathToFileURL(workspace).href);
				const listJson = await (await fetch(`${base}/api/memories?workspaceUri=${wsUri}`)).json();
				assert.equal(listJson.memories.length, 1);

				const unauth = await fetch(`${base}/api/memory/delete`, {
					method: "POST",
					headers: { "Content-Type": "application/json" },
					body: JSON.stringify({ projectSlug: claudeSlugFor(workspace), filename: "live.md" }),
				});
				assert.equal(unauth.status, 401);

				const auth = await fetch(`${base}/api/memory/delete`, {
					method: "POST",
					headers: { "Content-Type": "application/json", "x-sidecar-token": token },
					body: JSON.stringify({
						projectSlug: claudeSlugFor(workspace),
						filename: "live.md",
						workspaceUri: pathToFileURL(workspace).href,
					}),
				});
				assert.equal(auth.status, 200);
				assert.equal((await auth.json()).memories.length, 0);
			} finally {
				child.kill();
			}
		});
	});
});
