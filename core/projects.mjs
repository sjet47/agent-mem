// Cross-project memory discovery, full-text search, wikilink resolution, and
// atomic deletion built on top of `core/memory-index.mjs` and `core/memory-store.mjs`.
import { existsSync, readdirSync, readFileSync, statSync, unlinkSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";
import { resolveClaudeMemoryConfig } from "./claude-memory.mjs";
import { memoryRootFor } from "./git-root.mjs";
import {
	parseIndex,
	parseModified,
	removeIndexEntriesForFile,
	splitFrontmatter,
} from "./memory-index.mjs";
import {
	isSafeMemoryFilename,
	listMemoryFiles,
	resolveInside,
	writeFileAtomic,
} from "./memory-store.mjs";
import {
	CLAUDE_MEMORY_DIR_NAME,
	CLAUDE_PROJECTS_DIR,
	claudeSlugFor,
	MEMORY_INDEX_NAME,
	resolveMemoryPaths,
} from "./paths.mjs";

export const AUTO_MEMORY_SLUG = "__auto__";
export const MEMORY_BUDGET_BYTES = 4096;
export const KNOWN_TYPES = ["feedback", "project", "user", "reference"];

const WIKILINK_RE = /\[\[([^\[\]\n|#]+)(?:#[^\[\]\n|]*)?(?:\|([^\[\]\n]+))?\]\]/g;

/**
 * Best-effort reverse resolution of a Claude project slug (`-home-sjet-repo-agent-mem`)
 * back to an existing directory path on disk. Handles hyphens and dotfiles accurately
 * when the directory exists. Returns `null` if unresolvable.
 */
export function resolveSlugToPath(slug, rootDir = sep) {
	if (typeof slug !== "string" || !slug.startsWith("-")) return null;
	let visited = 0;
	const MAX_VISITED = 250;

	function walk(dir, rem, depth) {
		if (rem === "") return dir;
		if (depth > 18 || visited >= MAX_VISITED) return null;
		visited += 1;

		let names;
		try {
			names = readdirSync(dir);
		} catch {
			return null;
		}

		const candidates = [];
		for (const name of names) {
			const sanitized = name.replace(/[^a-zA-Z0-9]/g, "-");
			if (!sanitized) continue;
			if (rem === sanitized || rem.startsWith(`${sanitized}-`)) {
				candidates.push({ name, sanitized });
			}
		}

		candidates.sort((a, b) => b.sanitized.length - a.sanitized.length);

		for (const { name, sanitized } of candidates) {
			const nextDir = join(dir, name);
			try {
				if (!statSync(nextDir).isDirectory()) continue;
			} catch {
				continue;
			}
			if (rem === sanitized) return nextDir;
			const found = walk(nextDir, rem.slice(sanitized.length + 1), depth + 1);
			if (found) return found;
		}
		return null;
	}

	return walk(rootDir, slug.slice(1), 0);
}

/** Short display label and display path for a project. */
export function formatProjectDisplay(projectPath, slug, home = homedir()) {
	if (!projectPath) {
		return { label: slug, displayPath: slug };
	}
	const normHome = resolve(home);
	const normPath = resolve(projectPath);
	let displayPath = normPath;
	if (normPath === normHome) {
		displayPath = "~";
	} else if (normPath.startsWith(`${normHome}${sep}`)) {
		displayPath = `~/${normPath.slice(normHome.length + 1)}`;
	}
	const parts = displayPath.split("/").filter(Boolean);
	const label = parts.length <= 2 ? displayPath : parts.slice(-2).join("/");
	return { label, displayPath };
}

function scanMemoryDirSummary(memoryDir) {
	const files = listMemoryFiles(memoryDir) ?? [];
	let latestMtimeMs = 0;
	const seen = new Set();

	for (const f of files) {
		if (f.mtimeMs > latestMtimeMs) latestMtimeMs = f.mtimeMs;
		if (f.name.toLowerCase().endsWith(".md") && f.name !== MEMORY_INDEX_NAME) {
			seen.add(f.name);
		}
	}

	const indexPath = join(memoryDir, MEMORY_INDEX_NAME);
	try {
		if (existsSync(indexPath)) {
			for (const entry of parseIndex(readFileSync(indexPath, "utf8"))) {
				seen.add(entry.file);
			}
		}
	} catch {
		// ignore unreadable MEMORY.md
	}

	return { memoryCount: seen.size, latestMtimeMs };
}

/**
 * Discover available memory projects and determine the default selected project.
 */
export function listProjects(opts = {}) {
	const env = opts.env ?? process.env;
	const home = opts.home ?? homedir();
	const recentSessions = Array.isArray(opts.recentSessions) ? opts.recentSessions : [];
	const activeCwd =
		typeof opts.activeCwd === "string" && opts.activeCwd.trim() ? opts.activeCwd.trim() : null;

	const config = resolveClaudeMemoryConfig(env, home);
	const sessionByDir = new Map();
	for (const s of recentSessions) {
		if (!sessionByDir.has(s.memoryDir)) sessionByDir.set(s.memoryDir, s);
	}
	const latestSessionDir = recentSessions[0]?.memoryDir ?? null;

	if (config.autoMemoryDirectory !== undefined) {
		const memoryDir = config.autoMemoryDirectory;
		const summary = scanMemoryDirSummary(memoryDir);
		const display = formatProjectDisplay(memoryDir, AUTO_MEMORY_SLUG, home);
		const project = {
			slug: AUTO_MEMORY_SLUG,
			memoryDir,
			projectPath: memoryDir,
			label: display.label,
			displayPath: display.displayPath,
			memoryCount: summary.memoryCount,
			lastActiveMs: Math.max(summary.latestMtimeMs, sessionByDir.get(memoryDir)?.mtimeMs ?? 0),
			isCurrent: true,
		};
		return { projects: [project], defaultSlug: AUTO_MEMORY_SLUG };
	}

	let activeMemoryDir = null;
	let activeMemoryRoot = null;
	let activeSlug = null;
	if (activeCwd) {
		activeMemoryRoot = memoryRootFor(activeCwd);
		activeSlug = claudeSlugFor(activeMemoryRoot);
		activeMemoryDir = resolveMemoryPaths(config, activeMemoryRoot).memoryDir;
	}

	const projectsRoot = join(config.configDir, CLAUDE_PROJECTS_DIR);
	const discovered = new Map();

	try {
		for (const entry of readdirSync(projectsRoot, { withFileTypes: true })) {
			if (!entry.isDirectory()) continue;
			const slug = entry.name;
			const memoryDir = join(projectsRoot, slug, CLAUDE_MEMORY_DIR_NAME);
			try {
				if (!statSync(memoryDir).isDirectory()) continue;
			} catch {
				continue;
			}

			const summary = scanMemoryDirSummary(memoryDir);
			const session = sessionByDir.get(memoryDir);
			const isActive = memoryDir === activeMemoryDir;
			const isLatestSession = memoryDir === latestSessionDir;

			// Hide empty ephemeral/inactive directories unless it is the active or latest session project.
			if (summary.memoryCount === 0 && !isActive && !isLatestSession) continue;

			const projectPath =
				(isActive ? activeMemoryRoot : null) ?? session?.memoryRoot ?? resolveSlugToPath(slug);
			const display = formatProjectDisplay(projectPath, slug, home);

			discovered.set(slug, {
				slug,
				memoryDir,
				projectPath,
				label: display.label,
				displayPath: display.displayPath,
				memoryCount: summary.memoryCount,
				lastActiveMs: Math.max(summary.latestMtimeMs, session?.mtimeMs ?? 0),
				isCurrent: isActive || (!activeMemoryDir && isLatestSession),
			});
		}
	} catch {
		// projectsRoot doesn't exist yet
	}

	if (activeSlug && activeMemoryDir && !discovered.has(activeSlug)) {
		const display = formatProjectDisplay(activeMemoryRoot, activeSlug, home);
		discovered.set(activeSlug, {
			slug: activeSlug,
			memoryDir: activeMemoryDir,
			projectPath: activeMemoryRoot,
			label: display.label,
			displayPath: display.displayPath,
			memoryCount: 0,
			lastActiveMs: Date.now(),
			isCurrent: true,
		});
	}

	const projects = [...discovered.values()].sort((a, b) => {
		if (a.isCurrent !== b.isCurrent) return a.isCurrent ? -1 : 1;
		if (b.lastActiveMs !== a.lastActiveMs) return b.lastActiveMs - a.lastActiveMs;
		return a.label.localeCompare(b.label);
	});

	const defaultSlug =
		(activeSlug && discovered.has(activeSlug) ? activeSlug : null) ??
		projects.find((p) => p.isCurrent)?.slug ??
		projects[0]?.slug ??
		null;

	return { projects, defaultSlug };
}

/** Resolve a requested project slug strictly against discovered valid projects. */
export function resolveProjectBySlug(projectSlug, opts = {}) {
	const { projects, defaultSlug } = listProjects(opts);
	const targetSlug = projectSlug || defaultSlug;
	const project = projects.find((p) => p.slug === targetSlug) ?? null;
	return { project, projects, defaultSlug };
}

function buildSearchSnippet(body, terms) {
	if (!body || terms.length === 0) return null;
	const lower = body.toLowerCase();
	let bestPos = -1;
	for (const term of terms) {
		const idx = lower.indexOf(term);
		if (idx !== -1 && (bestPos === -1 || idx < bestPos)) bestPos = idx;
	}
	if (bestPos === -1) return null;
	const start = Math.max(0, bestPos - 48);
	const end = Math.min(body.length, bestPos + 130);
	const excerpt = body.slice(start, end).replace(/\s+/g, " ").trim();
	return `${start > 0 ? "…" : ""}${excerpt}${end < body.length ? "…" : ""}`;
}

function readTopicFile(memoryDir, filename, listedEntry) {
	const target = listedEntry ? join(memoryDir, listedEntry.name) : resolveInside(memoryDir, filename);
	if (!target) return null;
	try {
		const st = listedEntry ? { size: listedEntry.size, mtimeMs: listedEntry.mtimeMs } : statSync(target);
		if (!listedEntry && !st.isFile()) return null;
		const raw = readFileSync(target, "utf8");
		return { filePath: target, size: st.size, mtimeMs: st.mtimeMs, raw };
	} catch {
		return null;
	}
}

function loadProjectMemories(project) {
	const indexPath = join(project.memoryDir, MEMORY_INDEX_NAME);
	let indexRaw = "";
	try {
		indexRaw = readFileSync(indexPath, "utf8");
	} catch {
		indexRaw = "";
	}

	const indexEntries = parseIndex(indexRaw);
	const listedFiles = listMemoryFiles(project.memoryDir) ?? [];
	const listedByName = new Map(listedFiles.map((f) => [f.name, f]));
	const indexedFiles = new Set();
	const records = [];

	function buildRecord(filename, idx, fileData) {
		const slug = filename.replace(/\.md$/i, "");
		if (fileData) {
			const doc = splitFrontmatter(fileData.raw);
			const fm = doc.frontmatter ?? {};
			const parsedMs = parseModified(fm.modified);
			const modifiedMs = parsedMs ?? fileData.mtimeMs;
			const modified = fm.modified || new Date(fileData.mtimeMs).toISOString();
			return {
				filename,
				slug,
				title: idx?.title || fm.name || slug,
				name: fm.name || slug,
				type: fm.type ?? null,
				hasFrontmatter: doc.frontmatter !== undefined,
				description: fm.description || "",
				hook: idx?.hook || "",
				modified,
				modifiedMs,
				sizeBytes: fileData.size,
				overBudget: fileData.size > MEMORY_BUDGET_BYTES,
				indexed: Boolean(idx),
				missingFile: false,
				filePath: fileData.filePath,
				fileUri: pathToFileURL(fileData.filePath).href,
				raw: fileData.raw,
				body: doc.body.replace(/^\r?\n/, ""),
				frontmatter: fm,
			};
		}

		const fallbackPath = resolveInside(project.memoryDir, filename) ?? join(project.memoryDir, filename);
		return {
			filename,
			slug,
			title: idx?.title || slug,
			name: slug,
			type: null,
			hasFrontmatter: false,
			description: "",
			hook: idx?.hook || "",
			modified: null,
			modifiedMs: 0,
			sizeBytes: 0,
			overBudget: false,
			indexed: true,
			missingFile: true,
			filePath: fallbackPath,
			fileUri: pathToFileURL(fallbackPath).href,
			raw: "",
			body: "",
			frontmatter: {},
		};
	}

	for (const idx of indexEntries) {
		indexedFiles.add(idx.file);
		const listed = idx.file.includes("/") ? undefined : listedByName.get(idx.file);
		const fileData = readTopicFile(project.memoryDir, idx.file, listed);
		records.push(buildRecord(idx.file, idx, fileData));
	}

	const orphans = listedFiles
		.filter(
			(entry) =>
				entry.name.toLowerCase().endsWith(".md") &&
				entry.name !== MEMORY_INDEX_NAME &&
				!indexedFiles.has(entry.name),
		)
		.sort((a, b) => a.name.localeCompare(b.name));

	for (const entry of orphans) {
		const fileData = readTopicFile(project.memoryDir, entry.name, entry);
		if (fileData) records.push(buildRecord(entry.name, null, fileData));
	}

	return records;
}

/**
 * List & search memories within a project. Returns lightweight summaries plus type counts.
 */
export function listMemories(project, filter = {}) {
	if (!project) {
		return { memories: [], totalCount: 0, typeCounts: {} };
	}

	const all = loadProjectMemories(project);
	const typeCounts = { all: all.length, issues: 0 };
	for (const rec of all) {
		const t = rec.type || "untyped";
		typeCounts[t] = (typeCounts[t] || 0) + 1;
		if (!rec.indexed || rec.missingFile) typeCounts.issues += 1;
	}

	const typeFilter = typeof filter.type === "string" ? filter.type.trim().toLowerCase() : "all";
	const rawQuery = typeof filter.query === "string" ? filter.query.trim() : "";
	const terms = rawQuery ? rawQuery.toLowerCase().split(/\s+/).filter(Boolean) : [];

	const matched = [];
	for (const rec of all) {
		if (typeFilter && typeFilter !== "all") {
			if (typeFilter === "issues") {
				if (rec.indexed && !rec.missingFile) continue;
			} else if (typeFilter === "untyped") {
				if (rec.type !== null) continue;
			} else if (rec.type !== typeFilter) {
				continue;
			}
		}

		let snippet = null;
		if (terms.length > 0) {
			const metaHaystack = `${rec.title}\n${rec.slug}\n${rec.filename}\n${rec.description}\n${rec.hook}\n${rec.type || ""}`.toLowerCase();
			const bodyLower = rec.body.toLowerCase();
			const allMatch = terms.every((t) => metaHaystack.includes(t) || bodyLower.includes(t));
			if (!allMatch) continue;
			const onlyBodyHit = terms.some((t) => !metaHaystack.includes(t));
			if (onlyBodyHit) snippet = buildSearchSnippet(rec.body, terms);
		}

		matched.push({
			filename: rec.filename,
			slug: rec.slug,
			title: rec.title,
			type: rec.type,
			hasFrontmatter: rec.hasFrontmatter,
			description: rec.description,
			hook: rec.hook,
			modified: rec.modified,
			modifiedMs: rec.modifiedMs,
			sizeBytes: rec.sizeBytes,
			overBudget: rec.overBudget,
			indexed: rec.indexed,
			missingFile: rec.missingFile,
			filePath: rec.filePath,
			fileUri: rec.fileUri,
			snippet,
		});
	}

	return {
		memories: matched,
		totalCount: all.length,
		typeCounts,
	};
}

/** Read a single memory in full, including resolved `[[wikilinks]]`. */
export function getMemory(project, filename) {
	if (!project) return { error: "Project not found" };
	if (!isSafeMemoryFilename(filename)) return { error: `Invalid memory filename: ${filename}` };

	const all = loadProjectMemories(project);
	const rec = all.find((r) => r.filename === filename);
	if (!rec) return { error: `Memory not found: ${filename}` };

	const existingBySlug = new Map(all.map((r) => [r.slug, r.filename]));
	const wikilinks = [];
	const seenLinks = new Set();
	for (const m of rec.body.matchAll(WIKILINK_RE)) {
		const targetSlug = m[1].trim().replace(/\.md$/i, "");
		if (!targetSlug || seenLinks.has(targetSlug)) continue;
		seenLinks.add(targetSlug);
		const targetFile = existingBySlug.get(targetSlug) ?? null;
		wikilinks.push({
			slug: targetSlug,
			label: (m[2] || targetSlug).trim(),
			exists: Boolean(targetFile),
			filename: targetFile,
		});
	}

	return {
		memory: {
			filename: rec.filename,
			slug: rec.slug,
			title: rec.title,
			name: rec.name,
			type: rec.type,
			hasFrontmatter: rec.hasFrontmatter,
			description: rec.description,
			hook: rec.hook,
			modified: rec.modified,
			modifiedMs: rec.modifiedMs,
			sizeBytes: rec.sizeBytes,
			overBudget: rec.overBudget,
			indexed: rec.indexed,
			missingFile: rec.missingFile,
			filePath: rec.filePath,
			fileUri: rec.fileUri,
			body: rec.body,
			raw: rec.raw,
			wikilinks,
		},
	};
}

/**
 * Delete a memory topic file (or symlink) and atomically strip its entry from
 * `MEMORY.md` while preserving original file mode and sibling lines byte-for-byte.
 */
export function deleteMemory(project, filename) {
	if (!project) return { deleted: false, error: "Project not found" };
	if (!isSafeMemoryFilename(filename)) {
		return { deleted: false, error: `Invalid memory filename: ${filename}` };
	}

	const targetPath = resolveInside(project.memoryDir, filename);
	if (!targetPath) {
		return { deleted: false, error: "Path escapes memory directory" };
	}

	let removedFile = false;
	try {
		unlinkSync(targetPath);
		removedFile = true;
	} catch (err) {
		if (err?.code !== "ENOENT") {
			return { deleted: false, error: err instanceof Error ? err.message : String(err) };
		}
	}

	let removedIndexLines = 0;
	const indexPath = join(project.memoryDir, MEMORY_INDEX_NAME);
	try {
		const current = readFileSync(indexPath, "utf8");
		const updated = removeIndexEntriesForFile(current, filename);
		removedIndexLines = updated.removedCount;
		if (removedIndexLines > 0) {
			writeFileAtomic(indexPath, updated.content);
		}
	} catch (err) {
		if (err?.code !== "ENOENT") {
			return {
				deleted: false,
				error: `file deleted, but MEMORY.md was not updated: ${err instanceof Error ? err.message : String(err)}`,
			};
		}
	}

	if (!removedFile && removedIndexLines === 0) {
		return { deleted: false, error: `Memory not found: ${filename}` };
	}

	return {
		deleted: true,
		filename,
		removedFile,
		removedIndexLines,
	};
}
