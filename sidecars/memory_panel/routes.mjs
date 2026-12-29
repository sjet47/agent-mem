// Pure route handlers for the agent-mem Antigravity Memory sidecar.
// Kept independent of `sidecar_sdk` so unit tests can exercise every route directly.
import { existsSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { listRecentSessions, stateDirFor } from "../../agy/state.mjs";
import { deleteMemory, getMemory, listMemories, resolveProjectBySlug } from "../../core/projects.mjs";

function workspaceUriToPath(raw) {
	if (typeof raw !== "string") return undefined;
	const trimmed = raw.trim();
	if (!trimmed) return undefined;
	if (trimmed.startsWith("file://")) {
		try {
			return fileURLToPath(trimmed);
		} catch {
			return undefined;
		}
	}
	return trimmed;
}

function resolveSidecarStateDir(env) {
	if (env.PLUGIN_DATA?.trim()) return stateDirFor(env);
	const appData =
		env.ANTIGRAVITY_SIDECAR_APP_DATA_DIR?.trim() || env.ANTIGRAVITY_EXECUTABLE_DATA_DIR?.trim();
	if (appData) {
		const candidate = join(appData, "plugin_data", "agent-mem", "sessions");
		if (existsSync(candidate)) return candidate;
	}
	return stateDirFor(env);
}

function compactProject(p) {
	return {
		slug: p.slug,
		label: p.label,
		displayPath: p.displayPath,
		memoryDir: p.memoryDir,
		memoryCount: p.memoryCount,
		lastActiveMs: p.lastActiveMs,
		isCurrent: p.isCurrent,
	};
}

/**
 * Create the JSON route handlers for the Memory sidecar.
 * Each handler returns `{ status, body }` where `body` is a JSON-serializable object.
 */
export function createMemorySidecarRoutes(opts = {}) {
	const env = opts.env ?? process.env;
	const home = opts.home;
	const getStateDir = () => opts.stateDir ?? resolveSidecarStateDir(env);

	function storeOpts(workspaceUri) {
		const activeCwd = workspaceUriToPath(workspaceUri);
		return {
			env,
			...(home ? { home } : {}),
			recentSessions: listRecentSessions(getStateDir()),
			...(activeCwd ? { activeCwd } : {}),
		};
	}

	function buildListing({ projectSlug, workspaceUri, query, type }) {
		const { project, projects } = resolveProjectBySlug(projectSlug, storeOpts(workspaceUri));
		const listing = listMemories(project, { query, type });
		return {
			projects: projects.map(compactProject),
			activeProject: project ? compactProject(project) : null,
			memories: listing.memories,
			totalCount: listing.totalCount,
			typeCounts: listing.typeCounts,
			query: typeof query === "string" ? query : "",
			type: typeof type === "string" && type ? type : "all",
		};
	}

	return {
		listMemories(data = {}) {
			const payload = buildListing({
				projectSlug: typeof data.projectSlug === "string" ? data.projectSlug : undefined,
				workspaceUri: typeof data.workspaceUri === "string" ? data.workspaceUri : undefined,
				query: typeof data.query === "string" ? data.query : "",
				type: typeof data.type === "string" ? data.type : "all",
			});
			return { status: 200, body: payload };
		},

		getMemory(data = {}) {
			const projectSlug = typeof data.projectSlug === "string" ? data.projectSlug : "";
			const filename = typeof data.filename === "string" ? data.filename : "";
			const workspaceUri = typeof data.workspaceUri === "string" ? data.workspaceUri : undefined;
			const { project } = resolveProjectBySlug(projectSlug, storeOpts(workspaceUri));
			const res = getMemory(project, filename);
			if (res.error) {
				const status = res.error.startsWith("Invalid") ? 400 : 404;
				return { status, body: { error: res.error } };
			}
			return {
				status: 200,
				body: {
					projectSlug: project.slug,
					memory: res.memory,
				},
			};
		},

		deleteMemory(data = {}) {
			const projectSlug = typeof data.projectSlug === "string" ? data.projectSlug : "";
			const filename = typeof data.filename === "string" ? data.filename : "";
			const workspaceUri = typeof data.workspaceUri === "string" ? data.workspaceUri : undefined;
			const query = typeof data.query === "string" ? data.query : "";
			const type = typeof data.type === "string" ? data.type : "all";

			const { project } = resolveProjectBySlug(projectSlug, storeOpts(workspaceUri));
			const outcome = deleteMemory(project, filename);
			if (!outcome.deleted) {
				const status =
					outcome.error?.startsWith("Invalid") || outcome.error?.includes("escape") ? 400 : 404;
				return { status, body: { error: outcome.error || "Delete failed" } };
			}

			const next = buildListing({ projectSlug: project.slug, workspaceUri, query, type });
			return {
				status: 200,
				body: {
					deleted: outcome,
					...next,
				},
			};
		},
	};
}
