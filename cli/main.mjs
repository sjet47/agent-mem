#!/usr/bin/env node
// `amem` — standalone CLI & full-screen TUI for agent-mem (Claude Code / agy / pi / dsh).
import { existsSync, mkdirSync, readFileSync, realpathSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { splitFrontmatter } from "../core/memory-index.mjs";
import { deleteTopic, formatBytes, loadTopics, readTopicBody, resolveInside, writeFileAtomic } from "../core/memory-store.mjs";
import { MEMORY_INDEX_NAME } from "../core/paths.mjs";
import { KNOWN_TYPES, listMemories, listProjects } from "../core/projects.mjs";
import {
	createMemoryFile,
	diagnoseMemoryDir,
	editFileInEditor,
	finalizeNewMemoryDraft,
	findTopic,
	formatAge,
	resolveContextForDir,
	resolveEditorCommand,
} from "./ops.mjs";
import { createStyle, padRight } from "./term.mjs";
import { runTui } from "./tui.mjs";

const PKG_VERSION = (() => {
	try {
		const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
		return pkg.version || "0.1.0";
	} catch {
		return "0.1.0";
	}
})();

const HELP_TEXT = `amem ${PKG_VERSION} — CLI & TUI for Claude Code / agy / pi / dsh shared project memory

Usage:
  amem [options]                     Open interactive TUI for the current project
  amem --all                         Open interactive TUI in the project switcher
  amem projects [--json]             List all discovered projects with memories
  amem list [--all] [--type <t>]     List memories (default fallback when not a TTY)
  amem search <query> [--all]        Full-text search across memories
  amem show <slug|file> [--raw]      Print one memory to stdout
  amem edit <slug|file|index>        Open a memory (or MEMORY.md via "index") in $EDITOR
  amem new <slug> [--type <t>]       Create a new memory from template and edit it
  amem rm <slug|file>                Atomically delete memory file + MEMORY.md entry
  amem path                          Print the resolved memory directory path
  amem doctor [--all] [--strict]     Check for missing, unindexed, oversized, or invalid files

Options:
  -d, --dir <path>    Target working directory (default: cwd, resolved to git root)
  -a, --all           Operate across all projects
  -t, --type <type>   Filter or set memory type (${KNOWN_TYPES.join(", ")})
  --description <d>   Frontmatter description for "amem new"
  --no-edit           Create template without launching $EDITOR ("amem new")
  --raw               Include YAML frontmatter ("amem show")
  --json              Machine-readable JSON output
  --strict            Exit with code 1 if "amem doctor" finds issues
  -h, --help          Show this help
  -v, --version       Show version

TUI Keys (List):
  Type to filter · ↑↓ move · Enter view · Ctrl+E edit · Ctrl+N new
  Ctrl+D (×2) delete · Ctrl+P projects · Ctrl+O edit MEMORY.md · Ctrl+A index · Esc quit`;

/** Parse CLI argv into `{ command, positionals, flags }`. */
export function parseArgv(argv) {
	const flags = {
		dir: undefined,
		all: false,
		type: undefined,
		description: undefined,
		noEdit: false,
		raw: false,
		json: false,
		strict: false,
		help: false,
		version: false,
	};
	const rest = [];
	for (let i = 0; i < argv.length; i += 1) {
		const arg = argv[i];
		if (arg === "--") {
			rest.push(...argv.slice(i + 1));
			break;
		}
		if (arg === "-h" || arg === "--help") flags.help = true;
		else if (arg === "-v" || arg === "--version") flags.version = true;
		else if (arg === "-a" || arg === "--all") flags.all = true;
		else if (arg === "--no-edit") flags.noEdit = true;
		else if (arg === "--raw") flags.raw = true;
		else if (arg === "--json") flags.json = true;
		else if (arg === "--strict") flags.strict = true;
		else if ((arg === "-d" || arg === "--dir") && i + 1 < argv.length) {
			flags.dir = argv[++i];
		} else if (arg.startsWith("--dir=")) {
			flags.dir = arg.slice("--dir=".length);
		} else if ((arg === "-t" || arg === "--type") && i + 1 < argv.length) {
			flags.type = argv[++i];
		} else if (arg.startsWith("--type=")) {
			flags.type = arg.slice("--type=".length);
		} else if (arg === "--description" && i + 1 < argv.length) {
			flags.description = argv[++i];
		} else if (arg.startsWith("--description=")) {
			flags.description = arg.slice("--description=".length);
		} else if (arg.startsWith("-")) {
			return { error: `Unknown option: ${arg}` };
		} else {
			rest.push(arg);
		}
	}
	const knownCommands = new Set([
		"tui",
		"projects",
		"list",
		"ls",
		"search",
		"show",
		"cat",
		"edit",
		"new",
		"rm",
		"delete",
		"path",
		"doctor",
	]);
	const first = rest[0];
	const command = first && knownCommands.has(first) ? first : "";
	const positionals = command ? rest.slice(1) : rest;
	return { command, positionals, flags };
}

/** Execute CLI logic with injectable streams/env/cwd for clean unit testing. */
export async function runCli(argv, io = {}) {
	const stdout = io.stdout ?? process.stdout;
	const stderr = io.stderr ?? process.stderr;
	const env = io.env ?? process.env;
	const cwd = io.cwd ?? process.cwd();
	const isTTY = io.isTTY ?? Boolean(process.stdin.isTTY && stdout.isTTY);
	const editFn = io.editFile ?? ((filePath) => editFileInEditor(resolveEditorCommand(env), filePath));
	const tuiFn = io.runTui ?? runTui;

	const parsed = parseArgv(argv);
	if (parsed.error) {
		stderr.write(`amem: ${parsed.error}\nRun "amem --help" for usage.\n`);
		return 2;
	}
	const { command, positionals, flags } = parsed;
	if (flags.help) {
		stdout.write(`${HELP_TEXT}\n`);
		return 0;
	}
	if (flags.version) {
		stdout.write(`${PKG_VERSION}\n`);
		return 0;
	}
	if (!command && positionals.length > 0) {
		stderr.write(`amem: unknown command "${positionals[0]}"\nRun "amem --help" for usage.\n`);
		return 2;
	}

	const targetCwd = flags.dir ? resolve(cwd, flags.dir) : cwd;
	const ctx = resolveContextForDir(targetCwd, env);
	const style = createStyle(!env.NO_COLOR && Boolean(stdout.isTTY || env.FORCE_COLOR));

	// Default invocation: TUI on TTY, plain list when piped
	if (command === "" || command === "tui") {
		if (!isTTY) {
			return handleList({ ctx, targetCwd, flags, env, stdout, style });
		}
		await tuiFn({
			project: { label: ctx.label, memoryDir: ctx.memoryDir, displayPath: ctx.label },
			activeCwd: targetCwd,
			env,
			initialMode: flags.all ? "projects" : "list",
		});
		return 0;
	}

	if (command === "path") {
		stdout.write(`${ctx.memoryDir}\n`);
		return 0;
	}

	if (command === "projects") {
		const { projects } = listProjects({ env, activeCwd: targetCwd });
		if (flags.json) {
			stdout.write(`${JSON.stringify(projects, null, 2)}\n`);
			return 0;
		}
		if (projects.length === 0) {
			stdout.write("No projects with memories found.\n");
			return 0;
		}
		for (const p of projects) {
			const mark = p.memoryDir === ctx.memoryDir ? style.green("*") : " ";
			stdout.write(`${mark} ${style.bold(padRight(p.label, 28))} ${style.dim(padRight(`${p.memoryCount} memories`, 13))} ${style.dim(p.displayPath)}\n`);
		}
		return 0;
	}

	if (command === "list" || command === "ls") {
		return handleList({ ctx, targetCwd, flags, env, stdout, style });
	}

	if (command === "search") {
		const query = positionals.join(" ").trim();
		if (!query) {
			stderr.write("amem search: missing <query>\n");
			return 2;
		}
		const targetProjects = flags.all
			? listProjects({ env, activeCwd: targetCwd }).projects
			: [
					{
						slug: "",
						memoryDir: ctx.memoryDir,
						projectPath: ctx.memoryRoot,
						label: ctx.label,
						displayPath: ctx.label,
					},
				];
		const matches = [];
		for (const proj of targetProjects) {
			const res = listMemories(proj, { query, type: flags.type });
			for (const mem of res.memories) {
				matches.push({ project: proj.label, memoryDir: proj.memoryDir, ...mem });
			}
		}
		if (flags.json) {
			stdout.write(`${JSON.stringify(matches, null, 2)}\n`);
			return 0;
		}
		if (matches.length === 0) {
			stdout.write(`No matches for "${query}".\n`);
			return 0;
		}
		for (const m of matches) {
			const prefix = flags.all ? `${style.cyan(m.project)}  ` : "";
			const type = m.type ? style.dim(`[${m.type}] `) : "";
			const desc = m.description || m.hook || "";
			stdout.write(`${prefix}${type}${style.bold(m.title)} ${style.dim(`(${m.filename})`)}${desc ? ` — ${desc}` : ""}\n`);
		}
		return 0;
	}

	if (command === "show" || command === "cat") {
		const target = positionals[0];
		if (!target) {
			stderr.write("amem show: missing <slug|file>\n");
			return 2;
		}
		const topic = findTopic(ctx.memoryDir, target);
		const file = topic?.file ?? (target.endsWith(".md") ? target : `${target}.md`);
		const body = readTopicBody(ctx.memoryDir, file);
		if (!body.ok) {
			stderr.write(`amem show: ${body.error} (${file})\n`);
			return 1;
		}
		const output = flags.raw ? body.text : splitFrontmatter(body.text).body;
		stdout.write(output.endsWith("\n") ? output : `${output}\n`);
		return 0;
	}

	if (command === "edit") {
		const target = positionals[0];
		if (!target) {
			stderr.write("amem edit: missing <slug|file|index>\n");
			return 2;
		}
		let filePath;
		if (target === "index" || target === MEMORY_INDEX_NAME) {
			mkdirSync(ctx.memoryDir, { recursive: true });
			filePath = join(ctx.memoryDir, MEMORY_INDEX_NAME);
			if (!existsSync(filePath)) writeFileAtomic(filePath, "");
		} else {
			const topic = findTopic(ctx.memoryDir, target);
			const file = topic?.file ?? (target.endsWith(".md") ? target : `${target}.md`);
			filePath = resolveInside(ctx.memoryDir, file);
			if (!filePath || !existsSync(filePath)) {
				stderr.write(`amem edit: memory not found: ${target}\n`);
				return 1;
			}
		}
		const res = await editFn(filePath);
		if (!res.ok) {
			stderr.write(`amem edit: ${res.error}\n`);
			return 1;
		}
		return 0;
	}

	if (command === "new") {
		const slugArg = positionals.join("-");
		if (!slugArg) {
			stderr.write("amem new: missing <slug>\n");
			return 2;
		}
		const draft = createMemoryFile(ctx.memoryDir, {
			slug: slugArg,
			type: flags.type ?? "project",
			description: flags.description ?? "",
			index: flags.noEdit,
		});
		if (!draft.ok) {
			stderr.write(`amem new: ${draft.error}\n`);
			return 1;
		}
		if (flags.noEdit) {
			stdout.write(`${draft.path}\n`);
			return 0;
		}
		const editRes = await editFn(draft.path);
		if (!editRes.ok) {
			stderr.write(`amem new: ${editRes.error}\n`);
			return 1;
		}
		const fin = finalizeNewMemoryDraft(ctx.memoryDir, draft);
		if (!fin.created) {
			stdout.write("Cancelled untouched draft.\n");
			return 0;
		}
		stdout.write(`Created ${draft.path}${fin.indexed ? " (indexed in MEMORY.md)" : ""}\n`);
		return 0;
	}

	if (command === "rm" || command === "delete") {
		const target = positionals[0];
		if (!target) {
			stderr.write("amem rm: missing <slug|file>\n");
			return 2;
		}
		const topic = findTopic(ctx.memoryDir, target);
		if (!topic) {
			stderr.write(`amem rm: memory not found: ${target}\n`);
			return 1;
		}
		const res = deleteTopic(ctx.memoryDir, topic);
		if (!res.ok) {
			stderr.write(`amem rm: ${res.error}\n`);
			return 1;
		}
		stdout.write(`Deleted ${topic.file}\n`);
		return 0;
	}

	if (command === "doctor") {
		const targets = flags.all
			? listProjects({ env, activeCwd: targetCwd }).projects.map((p) => ({
					label: p.label,
					memoryDir: p.memoryDir,
				}))
			: [{ label: ctx.label, memoryDir: ctx.memoryDir }];
		const reports = targets.map((t) => ({ label: t.label, ...diagnoseMemoryDir(t.memoryDir) }));
		const totalIssues = reports.reduce((sum, r) => sum + r.issues.length, 0);
		if (flags.json) {
			stdout.write(`${JSON.stringify({ reports, totalIssues }, null, 2)}\n`);
			return flags.strict && totalIssues > 0 ? 1 : 0;
		}
		for (const rep of reports) {
			if (flags.all && rep.issues.length === 0) continue;
			const statusIcon = rep.issues.length === 0 ? style.green("✔") : style.yellow("!");
			stdout.write(`${statusIcon} ${style.bold(rep.label)} (${rep.topicCount} topics, ${rep.issues.length} issues)\n`);
			for (const issue of rep.issues) {
				stdout.write(`  ${style.yellow(padRight(issue.kind, 15))} ${issue.file} — ${style.dim(issue.detail)}\n`);
			}
		}
		if (flags.all && totalIssues === 0) {
			stdout.write(`${style.green("✔")} All ${reports.length} projects healthy (0 issues).\n`);
		}
		return flags.strict && totalIssues > 0 ? 1 : 0;
	}

	stderr.write(`amem: unhandled command "${command}"\n`);
	return 2;
}

function handleList({ ctx, targetCwd, flags, env, stdout, style }) {
	const targets = flags.all
		? listProjects({ env, activeCwd: targetCwd }).projects.map((p) => ({
				label: p.label,
				memoryDir: p.memoryDir,
			}))
		: [{ label: ctx.label, memoryDir: ctx.memoryDir }];

	const rows = [];
	for (const target of targets) {
		let topics = loadTopics(target.memoryDir);
		if (flags.type) topics = topics.filter((t) => t.type === flags.type);
		for (const topic of topics) {
			rows.push({ project: target.label, memoryDir: target.memoryDir, ...topic });
		}
	}

	if (flags.json) {
		stdout.write(`${JSON.stringify(rows, null, 2)}\n`);
		return 0;
	}
	if (rows.length === 0) {
		stdout.write(`No memories found${flags.all ? "" : ` in ${ctx.label}`}.\n`);
		return 0;
	}
	const now = Date.now();
	for (const r of rows) {
		const proj = flags.all ? `${style.cyan(padRight(r.project, 20))} ` : "";
		const type = padRight(r.type ?? "-", 10);
		const meta = !r.exists
			? style.yellow("missing")
			: r.size !== undefined
				? style.dim(`${formatBytes(r.size)} · ${formatAge(r.modifiedMs ?? r.mtimeMs, now)}`)
				: "";
		const unindexed = r.indexed ? "" : style.yellow(" [unindexed]");
		stdout.write(`${proj}${style.dim(type)} ${style.bold(r.title)}${unindexed} ${style.dim(`(${r.file})`)} ${meta}\n`);
		if (r.hook) stdout.write(`${flags.all ? " ".repeat(21) : ""}${" ".repeat(11)} ${style.dim(r.hook)}\n`);
	}
	return 0;
}

const isDirectRun = (() => {
	if (!process.argv[1]) return false;
	try {
		return realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url));
	} catch {
		return resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url));
	}
})();
if (isDirectRun) {
	runCli(process.argv.slice(2))
		.then((code) => {
			if (code !== 0) process.exitCode = code;
		})
		.catch((err) => {
			process.stderr.write(`amem: ${err instanceof Error ? err.message : String(err)}\n`);
			process.exitCode = 1;
		});
}
