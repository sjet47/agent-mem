#!/usr/bin/env node
// Antigravity sidecar entrypoint for agent-mem's right auxiliary pane (`Memory`).
// Zero MCP servers, zero model tools, zero build step.
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { Response, SidecarApp } from "sidecar_sdk";
import { createMemorySidecarRoutes } from "./routes.mjs";

const __dirname = dirname(fileURLToPath(import.meta.url));

const STATIC_ASSETS = {
	"/styles.css": ["styles.css", "text/css; charset=utf-8"],
	"/markdown.js": ["markdown.js", "application/javascript; charset=utf-8"],
	"/app.js": ["app.js", "application/javascript; charset=utf-8"],
};

function toJsonResponse({ status, body }) {
	return new Response(JSON.stringify(body), {
		status,
		contentType: "application/json; charset=utf-8",
		headers: { "Cache-Control": "no-store" },
	});
}

const app = new SidecarApp();
const routes = createMemorySidecarRoutes();

app.page(
	"/",
	() =>
		new Response(readFileSync(join(__dirname, "index.html"), "utf8"), {
			contentType: "text/html; charset=utf-8",
			headers: { "Cache-Control": "no-store" },
		}),
);

for (const [routePath, [file, contentType]] of Object.entries(STATIC_ASSETS)) {
	app.api(
		routePath,
		() =>
			new Response(readFileSync(join(__dirname, file), "utf8"), {
				contentType,
				headers: { "Cache-Control": "no-store" },
			}),
		"GET",
	);
}

app.api("/api/memories", (data) => toJsonResponse(routes.listMemories(data)), "GET");
app.api("/api/memory", (data) => toJsonResponse(routes.getMemory(data)), "GET");
app.api("/api/memory/delete", (data) => toJsonResponse(routes.deleteMemory(data)), "POST");

app.run();
