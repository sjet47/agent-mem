(() => {
	const { escapeHtml, highlightTerms, renderMarkdown } = globalThis.AgyNoteMarkdown;

	const TYPE_FILTERS = [
		{ id: "all", label: "全部" },
		{ id: "feedback", label: "feedback" },
		{ id: "project", label: "project" },
		{ id: "user", label: "user" },
		{ id: "reference", label: "reference" },
	];

	const state = {
		loading: true,
		loadingDetail: false,
		deleting: false,
		workspaceUri: "",
		manualProjectOverride: false,
		projects: [],
		activeProject: null,
		memories: [],
		totalCount: 0,
		typeCounts: {},
		query: "",
		type: "all",
		selectedFilename: null,
		detail: null,
		viewMode: "rendered",
		confirmingDelete: false,
		error: null,
	};

	let searchTimer = null;
	let toastTimer = null;
	let requestSeq = 0;

	const els = {
		projectSelect: document.getElementById("project-select"),
		refreshBtn: document.getElementById("refresh-btn"),
		searchInput: document.getElementById("search-input"),
		searchClear: document.getElementById("search-clear"),
		countPill: document.getElementById("count-pill"),
		filterRow: document.getElementById("filter-row"),
		workspace: document.getElementById("workspace"),
		listPane: document.getElementById("list-pane"),
		detailPane: document.getElementById("detail-pane"),
		toast: document.getElementById("toast"),
	};

	// Sync light/dark theme from host CSS variables injected by preload.js.
	function syncScheme() {
		const probe = document.createElement("span");
		probe.style.cssText = "position:absolute;visibility:hidden;color:var(--background, #f7f7f8)";
		document.documentElement.appendChild(probe);
		const c = getComputedStyle(probe).color;
		probe.remove();
		const nums = (c.match(/[\d.]+/g) || []).map(Number);
		if (nums.length < 3) return;
		const scale = c.startsWith("color(") ? 1 : 255;
		const [r, g, b] = nums.slice(0, 3).map((v) => v / scale);
		const lum = 0.2126 * r + 0.7152 * g + 0.0722 * b;
		const theme = lum < 0.5 ? "dark" : "light";
		if (document.documentElement.dataset.theme !== theme) {
			document.documentElement.dataset.theme = theme;
		}
	}

	syncScheme();
	new MutationObserver(() => syncScheme()).observe(document.documentElement, {
		attributes: true,
		attributeFilter: ["style"],
	});

	async function apiFetch(path, init = {}) {
		const fn = window.sidecar?.fetch ? window.sidecar.fetch.bind(window.sidecar) : fetch;
		const res = await fn(path, init);
		const text = await res.text();
		let data = {};
		try {
			data = text ? JSON.parse(text) : {};
		} catch {
			data = { error: text || `HTTP ${res.status}` };
		}
		if (!res.ok) {
			throw new Error(data.error || `${path}: HTTP ${res.status}`);
		}
		return data;
	}

	function showToast(message, isError = false) {
		clearTimeout(toastTimer);
		els.toast.textContent = message;
		els.toast.classList.toggle("is-error", isError);
		els.toast.hidden = false;
		toastTimer = setTimeout(
			() => {
				els.toast.hidden = true;
			},
			isError ? 4200 : 2600,
		);
	}

	function formatBytes(bytes) {
		if (!bytes) return "0 B";
		if (bytes < 1024) return `${bytes} B`;
		return `${(bytes / 1024).toFixed(1)} KB`;
	}

	function formatDate(iso) {
		if (!iso) return "—";
		const ms = Date.parse(iso);
		if (!Number.isFinite(ms)) return iso.slice(0, 10);
		const d = new Date(ms);
		const diffDays = Math.floor((Date.now() - ms) / 86_400_000);
		if (diffDays === 0) {
			return d.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit", hour12: false });
		}
		if (diffDays > 0 && diffDays < 7) return `${diffDays} 天前`;
		const y = d.getFullYear();
		const m = String(d.getMonth() + 1).padStart(2, "0");
		const day = String(d.getDate()).padStart(2, "0");
		return `${y}-${m}-${day}`;
	}

	function typeBadgeClass(type) {
		if (type === "feedback") return "badge badge-feedback";
		if (type === "project") return "badge badge-project";
		if (type === "user") return "badge badge-user";
		if (type === "reference") return "badge badge-reference";
		return "badge badge-neutral";
	}

	function applyListingPayload(payload) {
		if (!payload || typeof payload !== "object") return;
		state.projects = Array.isArray(payload.projects) ? payload.projects : [];
		state.activeProject = payload.activeProject ?? null;
		state.memories = Array.isArray(payload.memories) ? payload.memories : [];
		state.totalCount = typeof payload.totalCount === "number" ? payload.totalCount : state.memories.length;
		state.typeCounts = payload.typeCounts && typeof payload.typeCounts === "object" ? payload.typeCounts : {};
		state.loading = false;
		state.error = null;

		if (
			state.selectedFilename &&
			state.detail &&
			state.activeProject &&
			state.detail.projectSlug !== state.activeProject.slug
		) {
			state.selectedFilename = null;
			state.detail = null;
			state.confirmingDelete = false;
		}
	}

	async function fetchMemories({ projectSlug, query, type, silent = false } = {}) {
		const seq = ++requestSeq;
		if (!silent) els.refreshBtn.classList.add("is-spinning");

		const params = new URLSearchParams();
		const slug = projectSlug !== undefined ? projectSlug : state.manualProjectOverride ? state.activeProject?.slug : "";
		if (slug) params.set("projectSlug", slug);
		if (state.workspaceUri) params.set("workspaceUri", state.workspaceUri);
		const q = query !== undefined ? query : state.query;
		if (q) params.set("query", q);
		const t = type !== undefined ? type : state.type;
		if (t && t !== "all") params.set("type", t);

		const qs = params.toString();
		try {
			const data = await apiFetch(`/api/memories${qs ? `?${qs}` : ""}`, { method: "GET" });
			if (seq !== requestSeq) return;
			applyListingPayload(data);
		} catch (err) {
			if (seq !== requestSeq) return;
			state.loading = false;
			state.error = err instanceof Error ? err.message : String(err);
			if (!silent) showToast(`加载失败：${state.error}`, true);
		} finally {
			if (seq === requestSeq) {
				els.refreshBtn.classList.remove("is-spinning");
				render();
			}
		}
	}

	async function openMemory(filename) {
		if (!state.activeProject) return;
		state.selectedFilename = filename;
		state.loadingDetail = true;
		state.confirmingDelete = false;
		state.viewMode = "rendered";
		render();

		const params = new URLSearchParams({
			projectSlug: state.activeProject.slug,
			filename,
		});
		if (state.workspaceUri) params.set("workspaceUri", state.workspaceUri);

		try {
			const data = await apiFetch(`/api/memory?${params.toString()}`, { method: "GET" });
			if (state.selectedFilename !== filename) return;
			state.loadingDetail = false;
			state.detail = {
				projectSlug: data.projectSlug,
				memory: data.memory,
			};
		} catch (err) {
			if (state.selectedFilename !== filename) return;
			state.loadingDetail = false;
			state.detail = null;
			showToast(`读取失败：${err instanceof Error ? err.message : String(err)}`, true);
		}
		render();
	}

	async function confirmDeleteCurrent() {
		if (!state.activeProject || !state.detail?.memory || state.deleting) return;
		const mem = state.detail.memory;
		state.deleting = true;
		render();

		try {
			const data = await apiFetch("/api/memory/delete", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({
					projectSlug: state.activeProject.slug,
					filename: mem.filename,
					workspaceUri: state.workspaceUri || undefined,
					query: state.query,
					type: state.type,
				}),
			});
			state.deleting = false;
			state.selectedFilename = null;
			state.detail = null;
			state.confirmingDelete = false;
			applyListingPayload(data);

			const parts = [];
			if (data.deleted?.removedFile) parts.push("已删除文件");
			if (data.deleted?.removedIndexLines > 0) parts.push(`移除 ${data.deleted.removedIndexLines} 条索引`);
			showToast(`${mem.filename}：${parts.join("，") || "已删除"}`);
		} catch (err) {
			state.deleting = false;
			showToast(`删除失败：${err instanceof Error ? err.message : String(err)}`, true);
		}
		render();
	}

	function openMemoryFileInHost(mem) {
		if (!mem?.fileUri) return;
		if (window.sidecar?.ui?.toggleAuxPane) {
			window.sidecar.ui.toggleAuxPane({ tabType: "fileView", uri: mem.fileUri });
			return;
		}
		showToast(`文件路径：${mem.filePath}`);
	}

	function renderTopbar() {
		if (state.projects.length === 0) {
			els.projectSelect.innerHTML = '<option value="">暂无项目记忆</option>';
			els.projectSelect.disabled = true;
			els.projectSelect.title = "";
		} else {
			els.projectSelect.disabled = false;
			els.projectSelect.innerHTML = state.projects
				.map((p) => {
					const selected = state.activeProject?.slug === p.slug ? " selected" : "";
					const mark = p.isCurrent ? "● " : "";
					return `<option value="${escapeHtml(p.slug)}"${selected}>${mark}${escapeHtml(p.label)} (${p.memoryCount})</option>`;
				})
				.join("");
			els.projectSelect.title = state.activeProject?.displayPath || "";
		}

		els.searchClear.hidden = !state.query;
		els.countPill.textContent =
			state.memories.length === state.totalCount
				? `${state.totalCount} 条`
				: `${state.memories.length} / ${state.totalCount}`;

		const pills = [...TYPE_FILTERS];
		if ((state.typeCounts.untyped || 0) > 0) {
			pills.push({ id: "untyped", label: "未分类" });
		}
		if ((state.typeCounts.issues || 0) > 0) {
			pills.push({ id: "issues", label: "异常" });
		}

		els.filterRow.innerHTML = pills
			.map((f) => {
				const count = state.typeCounts[f.id] || 0;
				const active = state.type === f.id ? " is-active" : "";
				return `<button type="button" class="filter-pill${active}" data-filter="${escapeHtml(f.id)}"><span>${escapeHtml(f.label)}</span><span class="num">${count}</span></button>`;
			})
			.join("");
	}

	function renderList() {
		if (state.loading) {
			els.listPane.innerHTML = `
				<div class="empty-state">
					<div class="empty-title">正在读取记忆…</div>
				</div>`;
			return;
		}

		if (!state.activeProject) {
			els.listPane.innerHTML = `
				<div class="empty-state">
					<div class="empty-title">还没有项目记忆</div>
					<div class="empty-sub">在对话中写入记忆后，这里会自动列出对应项目的记忆条目。</div>
				</div>`;
			return;
		}

		if (state.memories.length === 0) {
			const isFiltered = Boolean(state.query || state.type !== "all");
			if (isFiltered) {
				els.listPane.innerHTML = `
					<div class="empty-state">
						<div class="empty-title">没有匹配的记忆</div>
						<div class="empty-sub">当前筛选条件下未找到条目。</div>
						<button type="button" class="btn" id="clear-filters-btn">清除搜索与筛选</button>
					</div>`;
				document.getElementById("clear-filters-btn")?.addEventListener("click", () => {
					state.query = "";
					state.type = "all";
					els.searchInput.value = "";
					fetchMemories({ query: "", type: "all" });
				});
				return;
			}
			els.listPane.innerHTML = `
				<div class="empty-state">
					<div class="empty-title">当前项目暂无记忆</div>
					<div class="empty-sub">记忆会以 Markdown 文件形式保存在项目的记忆目录中。</div>
					<div class="empty-code" title="${escapeHtml(state.activeProject.memoryDir)}">${escapeHtml(state.activeProject.displayPath)}</div>
				</div>`;
			return;
		}

		els.listPane.innerHTML = state.memories
			.map((m) => {
				const selected = m.filename === state.selectedFilename ? " is-selected" : "";
				const badges = [];
				if (m.type) badges.push(`<span class="${typeBadgeClass(m.type)}">${escapeHtml(m.type)}</span>`);
				if (m.missingFile) badges.push('<span class="badge badge-danger">文件缺失</span>');
				else if (!m.indexed) badges.push('<span class="badge badge-warn">未索引</span>');
				if (m.overBudget) badges.push('<span class="badge badge-warn">&gt;4KB</span>');

				const summaryText = m.description || m.hook || "";
				const summaryHtml = summaryText
					? `<div class="item-summary">${highlightTerms(summaryText, state.query)}</div>`
					: "";
				const snippetHtml = m.snippet
					? `<div class="item-snippet">${highlightTerms(m.snippet, state.query)}</div>`
					: "";

				return `
					<button type="button" class="memory-item${selected}" data-filename="${escapeHtml(m.filename)}">
						<div class="item-top">
							<span class="item-title">${highlightTerms(m.title, state.query)}</span>
							<span class="item-badges">${badges.join("")}</span>
						</div>
						${summaryHtml}
						${snippetHtml}
						<div class="item-meta">
							<span class="item-file">${escapeHtml(m.filename)}</span>
							<span class="item-stats">
								<span>${formatBytes(m.sizeBytes)}</span>
								<span>·</span>
								<span>${escapeHtml(formatDate(m.modified))}</span>
							</span>
						</div>
					</button>`;
			})
			.join("");
	}

	function renderDetail() {
		els.workspace.classList.toggle("has-selection", Boolean(state.selectedFilename));

		if (!state.selectedFilename) {
			els.detailPane.innerHTML = `
				<div class="empty-state">
					<div class="empty-title">选择一条记忆查看详情</div>
					<div class="empty-sub">点击左侧列表中的任意条目，可阅读全文、跳转 [[关联记忆]] 或删除条目。</div>
				</div>`;
			return;
		}

		if (state.loadingDetail || !state.detail?.memory) {
			els.detailPane.innerHTML = `
				<div class="detail-bar">
					<div class="detail-bar-left">
						<button type="button" class="btn btn-ghost back-btn" id="back-btn">← 返回</button>
					</div>
				</div>
				<div class="empty-state">
					<div class="empty-title">正在加载内容…</div>
				</div>`;
			document.getElementById("back-btn")?.addEventListener("click", closeDetail);
			return;
		}

		const mem = state.detail.memory;
		const deleteLabel = mem.missingFile ? "移除失效索引" : "删除";

		const chips = [];
		if (mem.type) chips.push(`<span class="${typeBadgeClass(mem.type)}">${escapeHtml(mem.type)}</span>`);
		if (mem.missingFile) {
			chips.push('<span class="badge badge-danger">文件缺失</span>');
		} else {
			chips.push(
				mem.indexed
					? '<span class="badge badge-neutral">已索引</span>'
					: '<span class="badge badge-warn">未写入 MEMORY.md</span>',
			);
			chips.push(
				mem.overBudget
					? `<span class="badge badge-warn">${formatBytes(mem.sizeBytes)} / 4 KB</span>`
					: `<span>${formatBytes(mem.sizeBytes)}</span>`,
			);
			chips.push(`<span>更新于 ${escapeHtml(formatDate(mem.modified))}</span>`);
		}

		const descLines = [];
		if (mem.description) descLines.push(mem.description);
		if (mem.hook && mem.hook !== mem.description) descLines.push(`索引摘要：${mem.hook}`);
		const descHtml =
			descLines.length > 0
				? `<p class="detail-desc">${descLines.map((l) => escapeHtml(l)).join("<br>")}</p>`
				: "";

		const contentHtml = mem.missingFile
			? `<div class="notice-box"><code>MEMORY.md</code> 仍保留指向 <code>${escapeHtml(mem.filename)}</code> 的索引行，但磁盘上已找不到该文件。点击上方「${deleteLabel}」可清理这条失效索引。</div>`
			: state.viewMode === "raw"
				? `<pre class="raw-pre">${escapeHtml(mem.raw)}</pre>`
				: `<article class="md-body">${renderMarkdown(mem.body, mem.wikilinks)}</article>`;

		const confirmCopy = mem.missingFile
			? `确定从 MEMORY.md 移除失效条目 ${escapeHtml(mem.filename)}？`
			: mem.indexed
				? `确定删除 ${escapeHtml(mem.filename)} 并同步从 MEMORY.md 移除索引？`
				: `确定删除未索引文件 ${escapeHtml(mem.filename)}？`;

		els.detailPane.innerHTML = `
			<div class="detail-bar">
				<div class="detail-bar-left">
					<button type="button" class="btn btn-ghost back-btn" id="back-btn">← 返回</button>
				</div>
				<div class="detail-bar-right">
					${!mem.missingFile ? '<button type="button" class="btn" id="open-file-btn">打开文件</button>' : ""}
					<button type="button" class="btn btn-danger" id="delete-btn" ${state.deleting ? "disabled" : ""}>${deleteLabel}</button>
				</div>
			</div>
			<div class="confirm-banner" id="confirm-banner" ${state.confirmingDelete ? "" : "hidden"}>
				<span class="confirm-text">${confirmCopy}</span>
				<div class="confirm-actions">
					<button type="button" class="btn btn-danger-solid" id="confirm-delete-btn" ${state.deleting ? "disabled" : ""}>${state.deleting ? "删除中…" : "确认删除"}</button>
					<button type="button" class="btn" id="cancel-delete-btn" ${state.deleting ? "disabled" : ""}>取消</button>
				</div>
			</div>
			<div class="detail-scroll">
				<div class="detail-header">
					<h2 class="detail-title">${escapeHtml(mem.title)}</h2>
					<div class="detail-chips">${chips.join("")}</div>
					${descHtml}
					<div class="detail-path-row">
						<span class="detail-path" title="${escapeHtml(mem.filePath)}">${escapeHtml(mem.filename)}</span>
						${
							!mem.missingFile
								? `<div class="mode-toggle" role="group" aria-label="视图模式">
										<button type="button" class="mode-btn ${state.viewMode === "rendered" ? "is-active" : ""}" data-mode="rendered">阅读</button>
										<button type="button" class="mode-btn ${state.viewMode === "raw" ? "is-active" : ""}" data-mode="raw">原文</button>
									</div>`
								: ""
						}
					</div>
				</div>
				${contentHtml}
			</div>`;

		document.getElementById("back-btn")?.addEventListener("click", closeDetail);
		document.getElementById("open-file-btn")?.addEventListener("click", () => openMemoryFileInHost(mem));
		document.getElementById("delete-btn")?.addEventListener("click", () => {
			state.confirmingDelete = !state.confirmingDelete;
			render();
		});
		document.getElementById("confirm-delete-btn")?.addEventListener("click", confirmDeleteCurrent);
		document.getElementById("cancel-delete-btn")?.addEventListener("click", () => {
			state.confirmingDelete = false;
			render();
		});
		els.detailPane.querySelectorAll("[data-mode]").forEach((btn) => {
			btn.addEventListener("click", () => {
				state.viewMode = btn.dataset.mode;
				render();
			});
		});
		els.detailPane.querySelectorAll("[data-wikilink-file]").forEach((btn) => {
			btn.addEventListener("click", () => openMemory(btn.dataset.wikilinkFile));
		});
		els.detailPane.querySelectorAll("[data-ext-url]").forEach((link) => {
			link.addEventListener("click", (ev) => {
				ev.preventDefault();
				const url = link.dataset.extUrl;
				if (url && window.sidecar?.ui?.openExternal) {
					window.sidecar.ui.openExternal(url);
				} else if (url) {
					window.open(url, "_blank", "noopener,noreferrer");
				}
			});
		});
	}

	function closeDetail() {
		state.selectedFilename = null;
		state.detail = null;
		state.confirmingDelete = false;
		render();
	}

	function render() {
		renderTopbar();
		renderList();
		renderDetail();
	}

	els.projectSelect.addEventListener("change", () => {
		const slug = els.projectSelect.value;
		if (!slug) return;
		state.manualProjectOverride = true;
		state.selectedFilename = null;
		state.detail = null;
		state.confirmingDelete = false;
		state.type = "all";
		fetchMemories({ projectSlug: slug, type: "all" });
	});

	els.refreshBtn.addEventListener("click", async () => {
		await fetchMemories();
		if (state.selectedFilename) {
			await openMemory(state.selectedFilename);
		}
	});

	els.searchInput.addEventListener("input", () => {
		state.query = els.searchInput.value;
		els.searchClear.hidden = !state.query;
		clearTimeout(searchTimer);
		searchTimer = setTimeout(() => {
			fetchMemories({ query: state.query });
		}, 120);
	});

	els.searchClear.addEventListener("click", () => {
		state.query = "";
		els.searchInput.value = "";
		els.searchInput.focus();
		fetchMemories({ query: "" });
	});

	els.filterRow.addEventListener("click", (ev) => {
		const btn = ev.target.closest("[data-filter]");
		if (!btn) return;
		const nextType = btn.dataset.filter;
		if (nextType === state.type) return;
		state.type = nextType;
		fetchMemories({ type: nextType });
	});

	els.listPane.addEventListener("click", (ev) => {
		const item = ev.target.closest("[data-filename]");
		if (!item) return;
		openMemory(item.dataset.filename);
	});

	document.addEventListener("keydown", (ev) => {
		if (ev.key === "/" && document.activeElement !== els.searchInput) {
			ev.preventDefault();
			els.searchInput.focus();
			els.searchInput.select();
		} else if (ev.key === "Escape") {
			if (state.confirmingDelete) {
				state.confirmingDelete = false;
				render();
			} else if (document.activeElement === els.searchInput && state.query) {
				state.query = "";
				els.searchInput.value = "";
				fetchMemories({ query: "" });
			} else if (state.selectedFilename) {
				closeDetail();
			}
		}
	});

	document.addEventListener("visibilitychange", () => {
		if (!document.hidden && !state.loading) {
			fetchMemories({ silent: true });
		}
	});

	async function init() {
		render();

		if (window.sidecar?.onWorkspaceChange) {
			window.sidecar.onWorkspaceChange((uris) => {
				const nextUri = Array.isArray(uris) && typeof uris[0] === "string" ? uris[0] : "";
				if (nextUri === state.workspaceUri && !state.loading) return;
				state.workspaceUri = nextUri;
				state.manualProjectOverride = false;
				fetchMemories({ projectSlug: "", silent: !state.loading });
			});
		}

		if (window.sidecar?.getWorkspaceUris) {
			const uris = await Promise.race([
				window.sidecar.getWorkspaceUris().catch(() => []),
				new Promise((resolve) => setTimeout(() => resolve(null), 350)),
			]);
			if (Array.isArray(uris) && typeof uris[0] === "string") {
				state.workspaceUri = uris[0];
			}
		}

		if (state.loading) {
			await fetchMemories({ projectSlug: "" });
		}
	}

	init();
})();
