// Full-screen terminal UI (`MemoryTui`) and TTY driver (`runTui`) for `amem`.
// Pure state machine + string-frame renderer so tests can drive every view
// without a real terminal.
import { existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { splitFrontmatter } from "../core/memory-index.mjs";
import {
	byteLength,
	deleteTopic,
	formatBytes,
	loadTopics,
	readTopicBody,
	resolveInside,
	writeFileAtomic,
} from "../core/memory-store.mjs";
import { MEMORY_INDEX_NAME } from "../core/paths.mjs";
import { KNOWN_TYPES, listProjects, MEMORY_BUDGET_BYTES } from "../core/projects.mjs";
import {
	createMemoryFile,
	editFileInEditor,
	filterTopics,
	finalizeNewMemoryDraft,
	formatAge,
	formatDateTime,
	fuzzyScore,
	indexExistingTopic,
	resolveEditorCommand,
	safeFileSize,
	sanitizeSlug,
} from "./ops.mjs";
import {
	clipAnsi,
	createStyle,
	displayWidth,
	padLeft,
	padRight,
	parseKeyEvents,
	renderMarkdownLines,
	truncateLeft,
	truncateRight,
	wrapPlainText,
} from "./term.mjs";

const TYPE_COL_WIDTH = 9;
const INDEX_WARN_BYTES = 16_000;

function plural(n, singular, pluralWord = `${singular}s`) {
	return `${n} ${n === 1 ? singular : pluralWord}`;
}

function colorizeType(type, style) {
	if (!type) return "";
	switch (type) {
		case "feedback":
			return style.cyan(type);
		case "project":
			return style.blue(type);
		case "user":
			return style.green(type);
		case "reference":
			return style.magenta(type);
		default:
			return style.gray(type);
	}
}

/**
 * Stateful TUI model for `amem`. Call `handleKey(event)` and `render(cols, rows)`.
 * Async operations (like spawning `$EDITOR`) return a Promise from `handleKey`.
 */
export class MemoryTui {
	constructor(options) {
		this.project = options.project;
		this.loadProjects = options.loadProjects;
		this.loadTopicsFor = options.loadTopicsFor;
		this.readBodyFor = options.readBodyFor;
		this.deleteTopicFor = options.deleteTopicFor;
		this.editFile = options.editFile;
		this.createDraft = options.createDraft;
		this.finalizeDraft = options.finalizeDraft;
		this.indexTopic = options.indexTopic;
		this.ensureIndexFile = options.ensureIndexFile;
		this.getIndexSize =
			options.getIndexSize ?? ((dir) => safeFileSize(join(dir, MEMORY_INDEX_NAME)));
		this.onExit = options.onExit ?? (() => {});
		this.now = options.now ?? (() => Date.now());
		this.style = options.style ?? createStyle(true);

		this.mode = options.initialMode === "projects" ? "projects" : "list";
		this.startedInProjects = this.mode === "projects";

		// List state
		this.topics = [];
		this.indexSize = undefined;
		this.query = "";
		this.selectedIdx = 0;
		this.listScroll = 0;
		this.armedDeleteFile = null;
		this.status = null; // { kind: "info" | "warn" | "error", text: string }

		// Detail state
		this.detail = null;

		// Project picker state
		this.projects = [];
		this.projectQuery = "";
		this.projectSelectedIdx = 0;
		this.projectScroll = 0;

		// New memory prompt state
		this.newSlug = "";
		this.newTypeIdx = 0;

		// Last rendered viewport size (for page scrolling)
		this.lastRows = 24;
		this.lastCols = 80;

		this.reloadTopics();
		if (this.mode === "projects") {
			this.openProjectsView();
		}
	}

	reloadTopics(preserveFile) {
		const targetFile = preserveFile ?? this.selectedTopic()?.file;
		this.topics = this.loadTopicsFor(this.project.memoryDir);
		this.indexSize = this.getIndexSize(this.project.memoryDir);
		this.armedDeleteFile = null;
		const filtered = this.filteredTopics();
		if (targetFile) {
			const idx = filtered.findIndex((t) => t.file === targetFile);
			this.selectedIdx = idx >= 0 ? idx : Math.min(this.selectedIdx, Math.max(0, filtered.length - 1));
		} else {
			this.selectedIdx = Math.min(this.selectedIdx, Math.max(0, filtered.length - 1));
		}
	}

	filteredTopics() {
		return filterTopics(this.topics, this.query);
	}

	selectedTopic() {
		const list = this.filteredTopics();
		if (list.length === 0) return undefined;
		const idx = Math.max(0, Math.min(this.selectedIdx, list.length - 1));
		return list[idx];
	}

	filteredProjects() {
		const q = this.projectQuery.trim();
		if (!q) return this.projects;
		return this.projects
			.map((p, index) => ({
				p,
				index,
				score: fuzzyScore(q, `${p.label} ${p.displayPath} ${p.slug}`),
			}))
			.filter((x) => x.score > 0)
			.sort((a, b) => b.score - a.score || a.index - b.index)
			.map((x) => x.p);
	}

	openProjectsView() {
		this.projects = this.loadProjects();
		this.projectQuery = "";
		const curIdx = this.projects.findIndex((p) => p.memoryDir === this.project.memoryDir);
		this.projectSelectedIdx = curIdx >= 0 ? curIdx : 0;
		this.projectScroll = 0;
		this.armedDeleteFile = null;
		this.status = null;
		this.mode = "projects";
	}

	openDetail(topic) {
		const body = this.readBodyFor(this.project.memoryDir, topic.file);
		const doc = body.ok ? splitFrontmatter(body.text) : null;
		const bytes = body.ok ? byteLength(body.text) : (topic.size ?? 0);
		this.detail = {
			topic,
			body,
			doc,
			bytes,
			scrollTop: 0,
			cachedWidth: -1,
			cachedLines: [],
		};
		this.armedDeleteFile = null;
		this.status = null;
		this.mode = "detail";
	}

	refreshDetail() {
		if (!this.detail) return;
		const file = this.detail.topic.file;
		this.reloadTopics(file);
		const updated = this.topics.find((t) => t.file === file);
		if (!updated) {
			this.detail = null;
			this.mode = "list";
			return;
		}
		const prevScroll = this.detail.scrollTop;
		this.openDetail(updated);
		if (this.detail) this.detail.scrollTop = prevScroll;
	}

	detailLines(contentWidth) {
		if (!this.detail || !this.detail.body.ok) return [];
		if (this.detail.cachedWidth === contentWidth) return this.detail.cachedLines;
		const md = (this.detail.doc ? this.detail.doc.body : this.detail.body.text).replace(/^\n+/, "");
		const rendered = renderMarkdownLines(md, contentWidth, this.style);
		this.detail.cachedWidth = contentWidth;
		this.detail.cachedLines = rendered;
		return rendered;
	}

	async handleKey(ev) {
		// Universal quit
		if (ev.ctrl && ev.name === "c") {
			this.onExit();
			return;
		}

		if (this.mode === "projects") {
			this.handleProjectsKey(ev);
			return;
		}
		if (this.mode === "new") {
			await this.handleNewKey(ev);
			return;
		}
		if (this.mode === "detail") {
			await this.handleDetailKey(ev);
			return;
		}
		await this.handleListKey(ev);
	}

	async handleListKey(ev) {
		const filtered = this.filteredTopics();

		// Double-press Ctrl+D confirmation check
		if (this.armedDeleteFile !== null) {
			if (ev.ctrl && ev.name === "d") {
				const target = filtered.find((t) => t.file === this.armedDeleteFile);
				this.armedDeleteFile = null;
				if (!target) return;
				const res = this.deleteTopicFor(this.project.memoryDir, target);
				if (res.ok) {
					this.reloadTopics();
					this.status = { kind: "info", text: `Deleted ${target.file}` };
				} else {
					this.status = { kind: "error", text: `Delete failed: ${res.error}` };
				}
				return;
			}
			this.armedDeleteFile = null;
			this.status = null;
			if (ev.name === "escape") return;
		}

		if (ev.name === "escape") {
			if (this.query !== "") {
				this.query = "";
				this.selectedIdx = 0;
				this.listScroll = 0;
				return;
			}
			this.onExit();
			return;
		}

		if (ev.name === "up") {
			if (filtered.length > 0) this.selectedIdx = Math.max(0, this.selectedIdx - 1);
			return;
		}
		if (ev.name === "down") {
			if (filtered.length > 0) this.selectedIdx = Math.min(filtered.length - 1, this.selectedIdx + 1);
			return;
		}
		if (ev.name === "home") {
			this.selectedIdx = 0;
			return;
		}
		if (ev.name === "end") {
			if (filtered.length > 0) this.selectedIdx = filtered.length - 1;
			return;
		}
		if (ev.name === "pageup") {
			const step = Math.max(1, Math.floor((this.lastRows - 6) / 2));
			this.selectedIdx = Math.max(0, this.selectedIdx - step);
			return;
		}
		if (ev.name === "pagedown") {
			const step = Math.max(1, Math.floor((this.lastRows - 6) / 2));
			if (filtered.length > 0) this.selectedIdx = Math.min(filtered.length - 1, this.selectedIdx + step);
			return;
		}

		if (ev.name === "enter") {
			const topic = this.selectedTopic();
			if (topic) this.openDetail(topic);
			return;
		}

		if (ev.ctrl && ev.name === "p") {
			this.openProjectsView();
			return;
		}

		if (ev.ctrl && ev.name === "n") {
			this.newSlug = "";
			this.newTypeIdx = 0;
			this.status = null;
			this.mode = "new";
			return;
		}

		if (ev.ctrl && ev.name === "r") {
			this.reloadTopics();
			this.status = { kind: "info", text: "Reloaded from disk" };
			return;
		}

		if (ev.ctrl && ev.name === "o") {
			const indexPath = this.ensureIndexFile(this.project.memoryDir);
			const res = await this.editFile(indexPath);
			this.reloadTopics();
			this.status = res.ok
				? { kind: "info", text: "Updated MEMORY.md" }
				: { kind: "error", text: res.error };
			return;
		}

		if (ev.ctrl && ev.name === "e") {
			const topic = this.selectedTopic();
			if (!topic) return;
			if (!topic.exists) {
				this.status = { kind: "warn", text: `Cannot edit missing file: ${topic.file}` };
				return;
			}
			const target = resolveInside(this.project.memoryDir, topic.file);
			if (!target) {
				this.status = { kind: "error", text: "Unsafe path in MEMORY.md" };
				return;
			}
			const res = await this.editFile(target);
			this.reloadTopics(topic.file);
			this.status = res.ok
				? { kind: "info", text: `Edited ${topic.file}` }
				: { kind: "error", text: res.error };
			return;
		}

		if (ev.ctrl && ev.name === "a") {
			const topic = this.selectedTopic();
			if (!topic || topic.indexed || !topic.exists) return;
			const res = this.indexTopic(this.project.memoryDir, topic.file);
			this.reloadTopics(topic.file);
			this.status = res.ok
				? { kind: "info", text: `Added ${topic.file} to MEMORY.md` }
				: { kind: "error", text: res.error };
			return;
		}

		if (ev.ctrl && ev.name === "d") {
			const topic = this.selectedTopic();
			if (!topic) return;
			this.armedDeleteFile = topic.file;
			this.status = {
				kind: "warn",
				text: `Delete "${topic.title}" (${topic.file})? Press Ctrl+D again to confirm`,
			};
			return;
		}

		// Search box editing
		if (ev.ctrl && ev.name === "u") {
			this.query = "";
			this.selectedIdx = 0;
			this.listScroll = 0;
			return;
		}
		if (ev.ctrl && ev.name === "w") {
			this.query = this.query.replace(/\S+\s*$/, "");
			this.selectedIdx = 0;
			this.listScroll = 0;
			return;
		}
		if (ev.name === "backspace") {
			if (this.query.length > 0) {
				const chars = Array.from(this.query);
				chars.pop();
				this.query = chars.join("");
				this.selectedIdx = 0;
				this.listScroll = 0;
			}
			return;
		}
		if (ev.name === "char" && ev.char) {
			this.query += ev.char;
			this.selectedIdx = 0;
			this.listScroll = 0;
			this.status = null;
		}
	}

	async handleDetailKey(ev) {
		if (!this.detail) {
			this.mode = "list";
			return;
		}

		// Double-press Ctrl+D confirmation check
		if (this.armedDeleteFile !== null) {
			if (ev.ctrl && ev.name === "d") {
				const target = this.detail.topic;
				this.armedDeleteFile = null;
				const res = this.deleteTopicFor(this.project.memoryDir, target);
				if (res.ok) {
					this.detail = null;
					this.mode = "list";
					this.reloadTopics();
					this.status = { kind: "info", text: `Deleted ${target.file}` };
				} else {
					this.status = { kind: "error", text: `Delete failed: ${res.error}` };
				}
				return;
			}
			this.armedDeleteFile = null;
			this.status = null;
			if (ev.name === "escape") return;
		}

		if (ev.name === "escape" || ev.name === "backspace" || (ev.name === "char" && ev.char === "q")) {
			this.detail = null;
			this.status = null;
			this.mode = "list";
			return;
		}

		const contentWidth = Math.max(10, this.lastCols - 4);
		const lines = this.detailLines(contentWidth);
		const bodyHeight = Math.max(1, this.lastRows - 9);
		const maxScroll = Math.max(0, lines.length - bodyHeight);

		if (ev.name === "up" || (ev.name === "char" && ev.char === "k")) {
			this.detail.scrollTop = Math.max(0, this.detail.scrollTop - 1);
			return;
		}
		if (ev.name === "down" || (ev.name === "char" && ev.char === "j")) {
			this.detail.scrollTop = Math.min(maxScroll, this.detail.scrollTop + 1);
			return;
		}
		if (ev.name === "pageup" || (ev.ctrl && ev.name === "u")) {
			this.detail.scrollTop = Math.max(0, this.detail.scrollTop - Math.max(1, bodyHeight - 2));
			return;
		}
		if (ev.name === "pagedown" || (ev.ctrl && ev.name === "f")) {
			this.detail.scrollTop = Math.min(maxScroll, this.detail.scrollTop + Math.max(1, bodyHeight - 2));
			return;
		}
		if (ev.name === "home" || (ev.name === "char" && ev.char === "g")) {
			this.detail.scrollTop = 0;
			return;
		}
		if (ev.name === "end" || (ev.name === "char" && ev.char === "G")) {
			this.detail.scrollTop = maxScroll;
			return;
		}
		if (ev.name === "char" && ev.char === "r") {
			this.refreshDetail();
			this.status = { kind: "info", text: "Reloaded from disk" };
			return;
		}
		if (ev.name === "enter" || (ev.name === "char" && ev.char === "e")) {
			const topic = this.detail.topic;
			if (!topic.exists) {
				this.status = { kind: "warn", text: `Cannot edit missing file: ${topic.file}` };
				return;
			}
			const target = resolveInside(this.project.memoryDir, topic.file);
			if (!target) {
				this.status = { kind: "error", text: "Unsafe path in MEMORY.md" };
				return;
			}
			const res = await this.editFile(target);
			this.refreshDetail();
			this.status = res.ok
				? { kind: "info", text: `Saved ${topic.file}` }
				: { kind: "error", text: res.error };
			return;
		}
		if (ev.ctrl && ev.name === "d") {
			const topic = this.detail.topic;
			this.armedDeleteFile = topic.file;
			this.status = {
				kind: "warn",
				text: `Delete "${topic.title}" (${topic.file})? Press Ctrl+D again to confirm`,
			};
		}
	}

	handleProjectsKey(ev) {
		const filtered = this.filteredProjects();
		if (ev.name === "escape") {
			if (this.projectQuery !== "") {
				this.projectQuery = "";
				this.projectSelectedIdx = 0;
				return;
			}
			if (this.startedInProjects) {
				this.onExit();
				return;
			}
			this.mode = "list";
			return;
		}
		if (ev.name === "up") {
			if (filtered.length > 0) this.projectSelectedIdx = Math.max(0, this.projectSelectedIdx - 1);
			return;
		}
		if (ev.name === "down") {
			if (filtered.length > 0) {
				this.projectSelectedIdx = Math.min(filtered.length - 1, this.projectSelectedIdx + 1);
			}
			return;
		}
		if (ev.name === "home") {
			this.projectSelectedIdx = 0;
			return;
		}
		if (ev.name === "end" && filtered.length > 0) {
			this.projectSelectedIdx = filtered.length - 1;
			return;
		}
		if (ev.name === "enter") {
			const picked = filtered[Math.max(0, Math.min(this.projectSelectedIdx, filtered.length - 1))];
			if (picked) {
				this.project = {
					label: picked.label,
					memoryDir: picked.memoryDir,
					displayPath: picked.displayPath,
				};
				this.query = "";
				this.selectedIdx = 0;
				this.listScroll = 0;
				this.startedInProjects = false;
				this.reloadTopics();
				this.mode = "list";
			}
			return;
		}
		if (ev.ctrl && ev.name === "u") {
			this.projectQuery = "";
			this.projectSelectedIdx = 0;
			return;
		}
		if (ev.name === "backspace") {
			if (this.projectQuery.length > 0) {
				const chars = Array.from(this.projectQuery);
				chars.pop();
				this.projectQuery = chars.join("");
				this.projectSelectedIdx = 0;
			}
			return;
		}
		if (ev.name === "char" && ev.char) {
			this.projectQuery += ev.char;
			this.projectSelectedIdx = 0;
		}
	}

	async handleNewKey(ev) {
		if (ev.name === "escape") {
			this.mode = "list";
			this.status = null;
			return;
		}
		if (ev.name === "tab") {
			this.newTypeIdx = (this.newTypeIdx + 1) % KNOWN_TYPES.length;
			return;
		}
		if (ev.name === "backspace") {
			if (this.newSlug.length > 0) {
				const chars = Array.from(this.newSlug);
				chars.pop();
				this.newSlug = chars.join("");
			}
			return;
		}
		if (ev.ctrl && ev.name === "u") {
			this.newSlug = "";
			return;
		}
		if (ev.name === "enter") {
			const slug = sanitizeSlug(this.newSlug);
			if (!slug) {
				this.status = { kind: "warn", text: "Enter a kebab-case slug (letters/digits)" };
				return;
			}
			const type = KNOWN_TYPES[this.newTypeIdx] ?? "project";
			const draft = this.createDraft(this.project.memoryDir, { slug, type });
			if (!draft.ok) {
				this.status = { kind: "error", text: draft.error };
				return;
			}
			this.mode = "list";
			const editRes = await this.editFile(draft.path);
			const finalized = this.finalizeDraft(this.project.memoryDir, draft);
			this.reloadTopics(finalized.created ? finalized.file : undefined);
			if (!editRes.ok) {
				this.status = { kind: "error", text: editRes.error };
			} else if (finalized.created) {
				this.status = { kind: "info", text: `Created ${finalized.file} and updated MEMORY.md` };
			} else {
				this.status = { kind: "info", text: "Cancelled empty draft" };
			}
			return;
		}
		if (ev.name === "char" && ev.char) {
			this.newSlug += ev.char;
			this.status = null;
		}
	}

	/** Render the entire screen into an array of `rows` lines, each `cols` display cells wide. */
	render(cols = 80, rows = 24) {
		const width = Math.max(24, cols);
		const height = Math.max(8, rows);
		this.lastCols = width;
		this.lastRows = height;
		const inner = width - 2;

		if (this.mode === "projects") {
			return this.renderProjects(width, height, inner);
		}
		if (this.mode === "detail" && this.detail) {
			return this.renderDetail(width, height, inner);
		}
		return this.renderList(width, height, inner);
	}

	frameTop(inner) {
		return this.style.gray(`╭${"─".repeat(inner)}╮`);
	}

	frameSep(inner) {
		return this.style.gray(`├${"─".repeat(inner)}┤`);
	}

	frameBottom(inner) {
		return this.style.gray(`╰${"─".repeat(inner)}╯`);
	}

	frameRow(content, inner) {
		const body = padRight(clipAnsi(content, inner), inner);
		return `${this.style.gray("│")}${body}${this.style.gray("│")}`;
	}

	statusRow(inner) {
		if (!this.status) return null;
		const text = truncateRight(this.status.text, inner - 2);
		const styled =
			this.status.kind === "error"
				? this.style.red(text)
				: this.status.kind === "warn"
					? this.style.yellow(text)
					: this.style.green(text);
		return this.frameRow(` ${styled}`, inner);
	}

	renderList(width, height, inner) {
		const s = this.style;
		const filtered = this.filteredTopics();
		if (filtered.length > 0) {
			this.selectedIdx = Math.max(0, Math.min(this.selectedIdx, filtered.length - 1));
		} else {
			this.selectedIdx = 0;
		}

		// Header
		const countText = plural(filtered.length, "topic");
		const hasIndexSize = this.indexSize !== undefined && inner >= 48;
		const indexPlain = hasIndexSize ? `MEMORY.md ${formatBytes(this.indexSize)}` : "";
		const rightPlain = hasIndexSize ? `${indexPlain} · ${countText}` : countText;
		const rightStyled = hasIndexSize
			? `${this.indexSize > INDEX_WARN_BYTES ? s.yellow(indexPlain) : s.dim(indexPlain)}${s.dim(` · ${countText}`)}`
			: s.dim(countText);
		const leftBudget = Math.max(4, inner - displayWidth(rightPlain) - 3);
		const headerLeft = truncateRight(`amem · ${this.project.label}`, leftBudget);
		const headerLine = ` ${s.bold(headerLeft)}${" ".repeat(Math.max(1, inner - displayWidth(headerLeft) - displayWidth(rightPlain) - 2))}${rightStyled} `;

		// Footer rows
		const footerRows = [];
		const statusLine = this.statusRow(inner);
		if (statusLine) footerRows.push(statusLine);

		if (this.mode === "new") {
			const type = KNOWN_TYPES[this.newTypeIdx] ?? "project";
			const preview = sanitizeSlug(this.newSlug) ? `${sanitizeSlug(this.newSlug)}.md` : "<slug>.md";
			const rightBadge = `${s.dim("type:")} ${colorizeType(type, s)}  ${s.dim(preview)}`;
			const promptPrefix = ` ${s.bold("New slug:")} `;
			const inputBudget = Math.max(6, inner - displayWidth(promptPrefix) - displayWidth(rightBadge) - 3);
			const shownInput = truncateLeft(this.newSlug, Math.max(1, inputBudget - 1));
			const leftPart = `${promptPrefix}${shownInput}${s.inverse(" ")}`;
			const gap = Math.max(1, inner - displayWidth(leftPart) - displayWidth(rightBadge) - 1);
			footerRows.push(this.frameRow(`${leftPart}${" ".repeat(gap)}${rightBadge} `, inner));
			footerRows.push(
				this.frameRow(
					` ${s.dim(truncateRight("Enter create & open editor · Tab cycle type · Esc cancel", inner - 2))}`,
					inner,
				),
			);
		} else {
			const searchLabel = ` ${s.cyan("Search:")} `;
			const searchBudget = Math.max(4, inner - displayWidth(searchLabel) - 2);
			const searchContent =
				this.query === ""
					? `${s.inverse(" ")}${s.dim(truncateRight("type to filter…", Math.max(0, searchBudget - 1)))}`
					: `${truncateLeft(this.query, Math.max(1, searchBudget - 1))}${s.inverse(" ")}`;
			footerRows.push(this.frameRow(`${searchLabel}${searchContent}`, inner));

			const sel = this.selectedTopic();
			const extra = sel && !sel.indexed && sel.exists ? "^A index · " : "";
			const hints = `↑↓ · Enter view · ^E edit · ^N new · ${extra}^D del · ^P proj · ^O index · Esc quit`;
			footerRows.push(this.frameRow(` ${s.dim(truncateRight(hints, inner - 2))}`, inner));
		}

		// Chrome: top(1) + header(1) + sep(1) + sep(1) + footerRows + bottom(1)
		const bodyHeight = Math.max(1, height - 5 - footerRows.length);
		const bodyRows = [];

		if (filtered.length === 0) {
			const msg =
				this.topics.length === 0
					? `No memories yet in ${this.project.label}. Press Ctrl+N to create one or Ctrl+P to switch project.`
					: `No memories match "${this.query}".`;
			const wrapped = wrapPlainText(msg, Math.max(10, inner - 4));
			bodyRows.push(this.frameRow("", inner));
			for (const w of wrapped.slice(0, Math.max(1, bodyHeight - 1))) {
				bodyRows.push(this.frameRow(`  ${s.dim(w)}`, inner));
			}
		} else {
			// Build visual items (including unindexed divider when transitioning)
			const hasAnyType = filtered.some((t) => Boolean(t.type));
			const showType = hasAnyType && inner >= 54;
			const showMeta = inner >= 44;
			const contentWidth = inner - 2;

			const items = [];
			let unindexedShown = false;
			const unindexedCount = filtered.filter((t) => !t.indexed).length;
			for (let idx = 0; idx < filtered.length; idx += 1) {
				const topic = filtered[idx];
				if (!topic.indexed && !unindexedShown) {
					unindexedShown = true;
					items.push({ kind: "divider", text: `── unindexed (${unindexedCount}) `, height: 1 });
				}
				items.push({ kind: "topic", topic, idx, height: topic.hook ? 2 : 1 });
			}

			// Compute scroll offsets by line index so selected item stays visible
			let selectedStartLine = 0;
			let selectedEndLine = 0;
			let totalLines = 0;
			for (const item of items) {
				if (item.kind === "topic" && item.idx === this.selectedIdx) {
					selectedStartLine = totalLines;
					selectedEndLine = totalLines + item.height;
				}
				totalLines += item.height;
			}

			if (selectedStartLine < this.listScroll) {
				this.listScroll = selectedStartLine;
			} else if (selectedEndLine > this.listScroll + bodyHeight) {
				this.listScroll = selectedEndLine - bodyHeight;
			}
			const maxScroll = Math.max(0, totalLines - bodyHeight);
			this.listScroll = Math.max(0, Math.min(this.listScroll, maxScroll));

			const renderedLines = [];
			const nowMs = this.now();
			for (const item of items) {
				if (item.kind === "divider") {
					const fill = Math.max(0, contentWidth - displayWidth(item.text));
					renderedLines.push(` ${s.dim(item.text + "─".repeat(fill))} `);
					continue;
				}
				const { topic, idx } = item;
				const isSelected = idx === this.selectedIdx;
				const cursor = isSelected ? s.cyan("› ") : "  ";
				const typeCell = showType
					? `${padRight(colorizeType(topic.type ?? "", s), TYPE_COL_WIDTH)} `
					: "";

				let metaStr = "";
				let metaStyled = "";
				if (showMeta) {
					if (!topic.exists) {
						metaStr = "missing";
						metaStyled = s.yellow("missing");
					} else if (topic.size !== undefined) {
						const age = formatAge(topic.modifiedMs ?? topic.mtimeMs, nowMs);
						const sizeText = formatBytes(topic.size);
						const over = topic.size > MEMORY_BUDGET_BYTES ? "!" : "";
						metaStr = age ? `${sizeText}${over} · ${age}` : `${sizeText}${over}`;
						metaStyled =
							topic.size > MEMORY_BUDGET_BYTES ? s.yellow(metaStr) : s.dim(metaStr);
					}
				}

				const prefixWidth = 2 + (showType ? TYPE_COL_WIDTH + 1 : 0);
				const metaWidth = metaStr ? displayWidth(metaStr) + 2 : 0;
				const titleBudget = Math.max(8, contentWidth - prefixWidth - metaWidth);
				const titleText = truncateRight(topic.title, titleBudget);
				const titleStyled = isSelected ? s.bold(titleText) : titleText;
				const gap = Math.max(
					1,
					contentWidth - prefixWidth - displayWidth(titleText) - displayWidth(metaStr),
				);
				const line1 = ` ${cursor}${typeCell}${titleStyled}${metaStr ? " ".repeat(gap) + metaStyled : ""} `;
				renderedLines.push(isSelected && s.enabled ? s.bgSelection(padRight(line1, inner)) : line1);

				if (topic.hook) {
					const hookIndent = " ".repeat(prefixWidth);
					const hookText = truncateRight(topic.hook, Math.max(6, contentWidth - prefixWidth));
					const line2 = ` ${hookIndent}${s.dim(hookText)} `;
					renderedLines.push(isSelected && s.enabled ? s.bgSelection(padRight(line2, inner)) : line2);
				}
			}

			for (const line of renderedLines.slice(this.listScroll, this.listScroll + bodyHeight)) {
				bodyRows.push(this.frameRow(line, inner));
			}
		}

		while (bodyRows.length < bodyHeight) {
			bodyRows.push(this.frameRow("", inner));
		}

		return [
			this.frameTop(inner),
			this.frameRow(headerLine, inner),
			this.frameSep(inner),
			...bodyRows,
			this.frameSep(inner),
			...footerRows,
			this.frameBottom(inner),
		];
	}

	renderDetail(width, height, inner) {
		const s = this.style;
		const { topic, body, doc, bytes } = this.detail;
		const contentWidth = Math.max(10, inner - 2);
		const lines = this.detailLines(contentWidth);

		// Header
		const rightMeta = body.ok
			? `${plural(lines.length, "line")} · ${formatBytes(bytes)}`
			: "missing";
		const leftBudget = Math.max(6, inner - displayWidth(rightMeta) - 3);
		const titleText = truncateRight(topic.title, leftBudget);
		const headerGap = Math.max(1, inner - displayWidth(titleText) - displayWidth(rightMeta) - 2);
		const headerLine = ` ${s.bold(titleText)}${" ".repeat(headerGap)}${s.dim(rightMeta)} `;

		// Metadata block under header
		const metaRows = [];
		const absPath = join(this.project.memoryDir, topic.file);
		metaRows.push(this.frameRow(` ${s.dim(truncateLeft(absPath, contentWidth))}`, inner));

		const fm = doc?.frontmatter;
		const modMs = topic.modifiedMs ?? topic.mtimeMs;
		const modStr = modMs ? `modified ${formatDateTime(modMs)} (${formatAge(modMs, this.now())})` : "";
		const typeBadge = fm?.type
			? colorizeType(fm.type, s)
			: topic.hasFrontmatter
				? s.yellow("no type")
				: s.yellow("no frontmatter");
		const sizeWarn = bytes > MEMORY_BUDGET_BYTES ? ` · ${s.red(`>${formatBytes(MEMORY_BUDGET_BYTES)}`)}` : "";
		const metaLine = [typeBadge, modStr ? s.dim(modStr) : ""].filter(Boolean).join(s.dim(" · ")) + sizeWarn;
		metaRows.push(this.frameRow(` ${metaLine}`, inner));

		if (fm?.description && height >= 14) {
			const descLines = wrapPlainText(fm.description, contentWidth).slice(0, 2);
			for (const dl of descLines) {
				metaRows.push(this.frameRow(` ${s.dim(dl)}`, inner));
			}
		}

		// Footer
		const footerRows = [];
		const statusLine = this.statusRow(inner);
		if (statusLine) footerRows.push(statusLine);

		// Chrome: top(1) + header(1) + metaRows + sep(1) + sep(1) + footerRows + range(1) + hints(1) + bottom(1) = 7 + metaRows + footerRows
		const bodyHeight = Math.max(1, height - 7 - metaRows.length - footerRows.length);
		const maxScroll = Math.max(0, lines.length - bodyHeight);
		this.detail.scrollTop = Math.max(0, Math.min(this.detail.scrollTop, maxScroll));

		const bodyRows = [];
		if (!body.ok) {
			bodyRows.push(this.frameRow("", inner));
			bodyRows.push(this.frameRow(` ${s.red(`Cannot read ${topic.file}: ${body.error}`)}`, inner));
		} else if (lines.length === 0) {
			bodyRows.push(this.frameRow(` ${s.dim("(empty file)")}`, inner));
		} else {
			for (const ln of lines.slice(this.detail.scrollTop, this.detail.scrollTop + bodyHeight)) {
				bodyRows.push(this.frameRow(` ${ln}`, inner));
			}
		}
		while (bodyRows.length < bodyHeight) {
			bodyRows.push(this.frameRow("", inner));
		}

		const startLine = lines.length === 0 ? 0 : this.detail.scrollTop + 1;
		const endLine = Math.min(lines.length, this.detail.scrollTop + bodyHeight);
		const rangeRow = this.frameRow(
			` ${s.dim(lines.length > 0 ? `lines ${startLine}-${endLine} of ${lines.length}` : "0 lines")}`,
			inner,
		);
		const hints = "↑↓/jk scroll · PgUp/PgDn page · Enter/e edit · ^D del · r reload · Esc/q back";
		const hintsRow = this.frameRow(` ${s.dim(truncateRight(hints, contentWidth))}`, inner);

		return [
			this.frameTop(inner),
			this.frameRow(headerLine, inner),
			...metaRows,
			this.frameSep(inner),
			...bodyRows,
			this.frameSep(inner),
			...footerRows,
			rangeRow,
			hintsRow,
			this.frameBottom(inner),
		];
	}

	renderProjects(width, height, inner) {
		const s = this.style;
		const filtered = this.filteredProjects();
		if (filtered.length > 0) {
			this.projectSelectedIdx = Math.max(0, Math.min(this.projectSelectedIdx, filtered.length - 1));
		} else {
			this.projectSelectedIdx = 0;
		}

		const rightText = plural(filtered.length, "project");
		const headerLeft = "amem · Projects";
		const gap = Math.max(1, inner - displayWidth(headerLeft) - displayWidth(rightText) - 2);
		const headerLine = ` ${s.bold(headerLeft)}${" ".repeat(gap)}${s.dim(rightText)} `;

		const searchLabel = ` ${s.cyan("Filter:")} `;
		const searchBudget = Math.max(4, inner - displayWidth(searchLabel) - 2);
		const searchContent =
			this.projectQuery === ""
				? `${s.inverse(" ")}${s.dim(truncateRight("type to filter projects…", Math.max(0, searchBudget - 1)))}`
				: `${truncateLeft(this.projectQuery, Math.max(1, searchBudget - 1))}${s.inverse(" ")}`;
		const footerRows = [
			this.frameRow(`${searchLabel}${searchContent}`, inner),
			this.frameRow(` ${s.dim(truncateRight("↑↓ move · Enter switch project · Esc back", inner - 2))}`, inner),
		];

		const bodyHeight = Math.max(1, height - 5 - footerRows.length);
		const bodyRows = [];

		if (filtered.length === 0) {
			bodyRows.push(this.frameRow("", inner));
			bodyRows.push(this.frameRow(`  ${s.dim("No projects found.")}`, inner));
		} else {
			const itemHeight = 2;
			const startLine = this.projectSelectedIdx * itemHeight;
			const endLine = startLine + itemHeight;
			if (startLine < this.projectScroll) this.projectScroll = startLine;
			else if (endLine > this.projectScroll + bodyHeight) this.projectScroll = endLine - bodyHeight;
			const maxScroll = Math.max(0, filtered.length * itemHeight - bodyHeight);
			this.projectScroll = Math.max(0, Math.min(this.projectScroll, maxScroll));

			const contentWidth = inner - 2;
			const allLines = [];
			for (let idx = 0; idx < filtered.length; idx += 1) {
				const proj = filtered[idx];
				const isSelected = idx === this.projectSelectedIdx;
				const isCurrent = proj.memoryDir === this.project.memoryDir;
				const cursor = isSelected ? s.cyan("› ") : "  ";
				const currentTag = isCurrent ? ` ${s.green("●")}` : "";
				const countStr = plural(proj.memoryCount, "memory", "memories");
				const labelBudget = Math.max(8, contentWidth - 2 - displayWidth(countStr) - (isCurrent ? 2 : 0) - 2);
				const labelText = truncateRight(proj.label, labelBudget);
				const labelStyled = isSelected ? s.bold(labelText) : labelText;
				const g = Math.max(
					1,
					contentWidth - 2 - displayWidth(labelText) - (isCurrent ? 2 : 0) - displayWidth(countStr),
				);
				const l1 = ` ${cursor}${labelStyled}${currentTag}${" ".repeat(g)}${s.dim(countStr)} `;
				const l2 = `   ${s.dim(truncateLeft(proj.displayPath, Math.max(8, contentWidth - 2)))} `;
				allLines.push(isSelected && s.enabled ? s.bgSelection(padRight(l1, inner)) : l1);
				allLines.push(isSelected && s.enabled ? s.bgSelection(padRight(l2, inner)) : l2);
			}

			for (const line of allLines.slice(this.projectScroll, this.projectScroll + bodyHeight)) {
				bodyRows.push(this.frameRow(line, inner));
			}
		}

		while (bodyRows.length < bodyHeight) {
			bodyRows.push(this.frameRow("", inner));
		}

		return [
			this.frameTop(inner),
			this.frameRow(headerLine, inner),
			this.frameSep(inner),
			...bodyRows,
			this.frameSep(inner),
			...footerRows,
			this.frameBottom(inner),
		];
	}
}

/** Boot the interactive full-screen TUI bound to `process.stdin` and `process.stdout`. */
export async function runTui({ project, activeCwd, env = process.env, initialMode = "list" }) {
	const stdin = process.stdin;
	const stdout = process.stdout;
	const colorEnabled = !env.NO_COLOR && (Boolean(stdout.isTTY) || Boolean(env.FORCE_COLOR));
	const style = createStyle(colorEnabled);
	const editorCommand = resolveEditorCommand(env);

	let exited = false;
	let suspended = false;
	let resolveDone;
	const donePromise = new Promise((resolve) => {
		resolveDone = resolve;
	});

	const enterAltScreen = () => {
		stdout.write("\x1b[?1049h\x1b[?25l\x1b[H");
		if (stdin.isTTY) stdin.setRawMode(true);
		stdin.resume();
	};

	const leaveAltScreen = () => {
		if (stdin.isTTY) {
			try {
				stdin.setRawMode(false);
			} catch {
				// ignore
			}
		}
		stdin.pause();
		stdout.write("\x1b[?25h\x1b[?1049l");
	};

	const tui = new MemoryTui({
		project,
		initialMode,
		style,
		loadProjects: () => listProjects({ env, activeCwd }).projects,
		loadTopicsFor: (dir) => loadTopics(dir),
		readBodyFor: (dir, file) => readTopicBody(dir, file),
		deleteTopicFor: (dir, topic) => deleteTopic(dir, topic),
		createDraft: (dir, opts) => createMemoryFile(dir, opts),
		finalizeDraft: (dir, draft) => finalizeNewMemoryDraft(dir, draft),
		indexTopic: (dir, file) => indexExistingTopic(dir, file),
		ensureIndexFile: (dir) => {
			mkdirSync(dir, { recursive: true });
			const indexPath = join(dir, MEMORY_INDEX_NAME);
			if (!existsSync(indexPath)) writeFileAtomic(indexPath, "");
			return indexPath;
		},
		editFile: async (filePath) => {
			suspended = true;
			stdin.off("data", onData);
			leaveAltScreen();
			try {
				return await editFileInEditor(editorCommand, filePath);
			} finally {
				if (!exited) {
					enterAltScreen();
					stdin.on("data", onData);
					suspended = false;
					draw();
				}
			}
		},
		onExit: () => {
			if (exited) return;
			exited = true;
			cleanup();
			resolveDone();
		},
	});

	const draw = () => {
		if (exited || suspended) return;
		const cols = stdout.columns || 80;
		const rows = stdout.rows || 24;
		const lines = tui.render(cols, rows);
		stdout.write(`\x1b[H${lines.join("\r\n")}`);
	};

	// Serialize async key handling so rapid keypresses never race with editor suspend
	let chain = Promise.resolve();
	const onData = (chunk) => {
		const events = parseKeyEvents(chunk);
		for (const ev of events) {
			chain = chain.then(async () => {
				if (exited || suspended) return;
				await tui.handleKey(ev);
				draw();
			});
		}
	};

	const onResize = () => draw();
	const onSigInt = () => {
		if (!suspended) tui.onExit();
	};

	const cleanup = () => {
		stdin.off("data", onData);
		stdout.off("resize", onResize);
		process.off("SIGINT", onSigInt);
		process.off("SIGTERM", onSigInt);
		leaveAltScreen();
	};

	enterAltScreen();
	stdin.on("data", onData);
	stdout.on("resize", onResize);
	process.on("SIGINT", onSigInt);
	process.on("SIGTERM", onSigInt);
	draw();

	await donePromise;
}
