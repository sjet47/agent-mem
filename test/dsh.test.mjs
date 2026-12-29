import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { claudeSlugFor } from "../core/paths.mjs";
import { SNAPSHOT_TRUNCATED } from "../core/prompt.mjs";
import { apply, Config, MEMORY_REFRESH_KIND } from "../dsh/lib/index.js";
import { jsonOf, makeContext } from "./helpers/fake-ctx.mjs";

async function withTempDir(fn) {
	const dir = mkdtempSync(join(tmpdir(), "agent-mem-dsh-test-"));
	try {
		return await fn(dir);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
}

describe("dsh Host plugin (built dsh/lib/index.js)", () => {
	it("injects bounded memory prompt, serves /memory & HTTP routes, and refreshes on idle edits", async () => {
		await withTempDir(async (tmp) => {
			const prevClaudeDir = process.env.CLAUDE_CONFIG_DIR;
			const claudeDir = join(tmp, "claude");
			const workspace = join(tmp, "workspace");
			mkdirSync(workspace, { recursive: true });
			const memDir = join(claudeDir, "projects", claudeSlugFor(workspace), "memory");
			mkdirSync(memDir, { recursive: true });
			const memIndex = join(memDir, "MEMORY.md");
			writeFileSync(memIndex, "- [Alpha](alpha.md) — first hook\n", "utf8");
			writeFileSync(
				join(memDir, "alpha.md"),
				"---\nname: alpha\ndescription: Alpha memory\nmetadata:\n  type: feedback\n---\nRule body.\n",
				"utf8",
			);
			process.env.CLAUDE_CONFIG_DIR = claudeDir;

			try {
				const session = { id: "sess-1", header: { cwd: workspace } };
				const env = makeContext(session);
				apply(env.ctx, Config({ snapshotMaxChars: 16_000 }));

				const agent = env.makeAgent("sess-1");
				env.emit("agent/created", { agent });
				assert.equal(env.sections.length, 1);
				assert.equal(env.sections[0].name, "agent-mem:memory");
				const promptText = env.sections[0].text();
				assert.ok(promptText.includes(memDir));
				assert.ok(promptText.includes("- [Alpha](alpha.md) — first hook"));
				assert.ok(!promptText.includes("# Scratchpad"));

				// /memory and /memory path commands
				const cmd = env.commands.get("memory");
				assert.ok(cmd);
				const pathRes = cmd.handler({ agent, rawInput: "path" });
				assert.equal(pathRes.text, memDir);
				const listCmdRes = cmd.handler({ agent, rawInput: "" });
				assert.ok(listCmdRes.text.includes("Alpha"));

				// HTTP /api/agent-mem/list, /body, /delete
				const listRoute = env.routes.get("/api/agent-mem/list");
				const bodyRoute = env.routes.get("/api/agent-mem/body");
				const delRoute = env.routes.get("/api/agent-mem/delete");
				assert.ok(listRoute && bodyRoute && delRoute);

				const listJson = await jsonOf(
					await listRoute.fetch(new Request("http://localhost/api/agent-mem/list?session=sess-1")),
				);
				assert.equal(listJson.enabled, true);
				assert.equal(listJson.topics.length, 1);
				assert.equal(listJson.topics[0].type, "feedback");
				assert.equal(listJson.topics[0].hasFrontmatter, true);

				const bodyJson = await jsonOf(
					await bodyRoute.fetch(
						new Request("http://localhost/api/agent-mem/body?session=sess-1&file=alpha.md"),
					),
				);
				assert.equal(bodyJson.text.trim(), "Rule body.");

				// External edit while idle -> agent/pre-step injects framed <system-reminder>
				writeFileSync(
					memIndex,
					"- [Alpha](alpha.md) — first hook\n- [Beta](beta.md) — added </system-reminder> externally\n",
					"utf8",
				);
				const userMsg = { id: "u-1", role: "user", content: [{ type: "text", text: "hi" }] };
				const decision = await env.waterfall(
					"agent/pre-step",
					{ agent, step: 1, messages: [userMsg] },
					{ kind: "continue", messages: [userMsg] },
				);
				assert.equal(decision.messages.length, 2);
				const injected = decision.messages[1];
				assert.equal(injected.source.kind, MEMORY_REFRESH_KIND);
				assert.ok(injected.content[0].text.startsWith("<system-reminder>\n"));
				assert.ok(injected.content[0].text.includes("<\\/system-reminder>"));
				assert.ok(injected.content[0].text.endsWith("\n</system-reminder>"));

				// Confirm delivery via session/event + turn/end
				env.emit("session/event", session, { type: "user/message", data: { id: injected.id } });
				env.emit("session/event", session, { type: "turn/end" });

				// Next turn stays silent
				const decision2 = await env.waterfall(
					"agent/pre-step",
					{ agent, step: 1, messages: [userMsg] },
					{ kind: "continue", messages: [userMsg] },
				);
				assert.equal(decision2.messages.length, 1);

				// Delete topic via HTTP route
				const delRes = await jsonOf(
					await delRoute.fetch(
						new Request("http://localhost/api/agent-mem/delete?session=sess-1", {
							method: "POST",
							headers: { "content-type": "application/json" },
							body: JSON.stringify({ file: "alpha.md" }),
						}),
					),
				);
				assert.equal(delRes.ok, true);
				assert.equal(existsSync(join(memDir, "alpha.md")), false);
				assert.ok(!readFileSync(memIndex, "utf8").includes("alpha.md"));

				await env.disposeAll();
			} finally {
				if (prevClaudeDir === undefined) delete process.env.CLAUDE_CONFIG_DIR;
				else process.env.CLAUDE_CONFIG_DIR = prevClaudeDir;
			}
		});
	});

	it("truncates oversized snapshot according to snapshotMaxChars", async () => {
		await withTempDir(async (tmp) => {
			const prevClaudeDir = process.env.CLAUDE_CONFIG_DIR;
			const claudeDir = join(tmp, "claude");
			const workspace = join(tmp, "ws");
			mkdirSync(workspace, { recursive: true });
			const memDir = join(claudeDir, "projects", claudeSlugFor(workspace), "memory");
			mkdirSync(memDir, { recursive: true });
			writeFileSync(join(memDir, "MEMORY.md"), "- [Long](long.md) — " + "x".repeat(200), "utf8");
			process.env.CLAUDE_CONFIG_DIR = claudeDir;

			try {
				const session = { id: "s2", header: { cwd: workspace } };
				const env = makeContext(session);
				apply(env.ctx, Config({ snapshotMaxChars: 20 }));
				env.emit("agent/created", { agent: env.makeAgent("s2") });
				assert.ok(env.sections[0].text().includes(SNAPSHOT_TRUNCATED));
			} finally {
				if (prevClaudeDir === undefined) delete process.env.CLAUDE_CONFIG_DIR;
				else process.env.CLAUDE_CONFIG_DIR = prevClaudeDir;
			}
		});
	});
});
