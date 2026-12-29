window.__ModuleLoader__.load({
	id: "agent-mem",
	factory: (require) => {
		var module = { exports: {} };
		var exports = module.exports;
"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.inject = void 0;
exports.apply = apply;
const jsx_runtime_1 = require("react/jsx-runtime");
/**
 * Browser half of agent-mem (dsh): a header action that opens the project's memory
 * browser, and the browser itself rendered in the frame-wide overlay slot.
 *
 * The panel lives in `shell.overlay` (root scope) rather than a portal into
 * `document.body`: the frame owns the floating layer, its stacking order, and
 * the click-through behavior, so the panel cannot cover host dialogs or be
 * clipped by the composer. The `useSessions` standard prop identifies the
 * Session currently shown in the center column, so a panel left open closes
 * when the user switches Sessions.
 *
 * Reading and deleting go through authenticated `/api/agent-mem/*` routes;
 * deleting a memory removes the file and its MEMORY.md line in one Host step.
 */
const react_1 = require("react");
exports.inject = ['slots', 'locale'];
const NS = 'agent-mem';
/** Copy registered into the Client locale service (see `locale/*.json`). */
const EN = {
    'action.label': 'Memory',
    'action.title': 'Project memory shared with Claude Code, agy, and pi',
    'dialog.title': 'Memory',
    'dialog.subtitle': '{label} · {count} topics · shared with Claude Code, agy, and pi',
    'dialog.search': 'Search title, file, hook or description',
    'dialog.disabled': 'agent-mem is disabled in this profile.',
    'dialog.empty': 'No memories for this project yet.',
    'dialog.emptyHint': 'Ask the agent to remember something, and it appears here.',
    'dialog.noMatch': 'No memories match.',
    'dialog.select': 'Select a memory to read it.',
    'dialog.loading': 'Loading…',
    'dialog.close': 'Close',
    'dialog.refresh': 'Refresh',
    'dialog.copyPath': 'Copy path',
    'dialog.copied': 'Copied',
    'dialog.delete': 'Delete',
    'dialog.deleteConfirm': 'Delete “{title}”?',
    'dialog.deleteHint': 'Removes the file and its MEMORY.md line.',
    'dialog.cancel': 'Cancel',
    'dialog.missing': 'missing',
    'dialog.unindexed': '{file} (unindexed)',
    'dialog.openFailed': 'Cannot open {file}',
    'dialog.deleteFailed': 'Delete failed ({status})',
    'dialog.listFailed': 'Cannot load memories ({status})',
    'dialog.bodyFailed': 'Cannot read {file}',
    'dialog.ageMinutes': '{count}m',
    'dialog.ageHours': '{count}h',
    'dialog.ageDays': '{count}d',
    'dialog.ageMonths': '{count}mo',
    'dialog.modified': 'modified {date} ({age})',
    'dialog.noType': 'no type',
    'dialog.noFrontmatter': 'no frontmatter',
    'dialog.description': 'Recall description',
};
const ZH = {
    'action.label': '记忆',
    'action.title': '与 Claude Code、agy、pi 共享的项目记忆',
    'dialog.title': '记忆',
    'dialog.subtitle': '{label} · {count} 条 · 与 Claude Code、agy、pi 共享',
    'dialog.search': '搜索标题、文件、钩子或召回描述',
    'dialog.disabled': 'agent-mem 在当前 profile 中被禁用。',
    'dialog.empty': '这个项目还没有记忆。',
    'dialog.emptyHint': '让 agent 记住一件事，它就会出现在这里。',
    'dialog.noMatch': '没有匹配的记忆。',
    'dialog.select': '选择一条记忆来阅读。',
    'dialog.loading': '加载中…',
    'dialog.close': '关闭',
    'dialog.refresh': '刷新',
    'dialog.copyPath': '复制路径',
    'dialog.copied': '已复制',
    'dialog.delete': '删除',
    'dialog.deleteConfirm': '删除「{title}」？',
    'dialog.deleteHint': '会同时删除文件和 MEMORY.md 里的索引行。',
    'dialog.cancel': '取消',
    'dialog.missing': '文件缺失',
    'dialog.unindexed': '{file}（未索引）',
    'dialog.openFailed': '无法打开 {file}',
    'dialog.deleteFailed': '删除失败（{status}）',
    'dialog.listFailed': '无法加载记忆（{status}）',
    'dialog.bodyFailed': '无法读取 {file}',
    'dialog.ageMinutes': '{count} 分',
    'dialog.ageHours': '{count} 小时',
    'dialog.ageDays': '{count} 天',
    'dialog.ageMonths': '{count} 个月',
    'dialog.modified': '修改于 {date}（{age}）',
    'dialog.noType': '无类型',
    'dialog.noFrontmatter': '无 frontmatter',
    'dialog.description': '召回描述',
};
let noteState = { open: undefined, revision: 0 };
const noteListeners = new Set();
function setNoteState(patch) {
    noteState = { ...noteState, ...patch };
    for (const listener of noteListeners)
        listener();
}
function subscribeNote(listener) {
    noteListeners.add(listener);
    return () => noteListeners.delete(listener);
}
function useNoteStore() {
    return (0, react_1.useSyncExternalStore)(subscribeNote, () => noteState, () => noteState);
}
/* ── locale ───────────────────────────────────────────────────────────────── */
/** Translate through the plugin's namespace and re-render on locale changes. */
function useT(locale) {
    (0, react_1.useSyncExternalStore)((0, react_1.useCallback)((listener) => locale.subscribe(listener), [locale]), (0, react_1.useCallback)(() => locale.getSnapshot().revision, [locale]), () => 0);
    return locale.bind(NS);
}
/* ── theme tokens ─────────────────────────────────────────────────────────── */
const SURFACE = 'var(--dsw-alias-bg-layer-2, #ffffff)';
const BORDER = 'var(--dsw-alias-border-l1, rgba(0,0,0,0.12))';
const TEXT = 'var(--dsw-alias-label-primary, #1f1f1f)';
const MUTED = 'var(--dsw-alias-label-tertiary, #6b6b6b)';
const SECONDARY = 'var(--dsw-alias-label-secondary, #555)';
/** Hover/selected fill. `--dsw-alias-fill-l1` is not a theme token, so use the
 *  host's own interactive fill instead of a silent 5% black fallback. */
const FILL = 'var(--dsw-alias-interactive-bg-hover, rgba(0,0,0,0.05))';
const ERROR = 'var(--dsw-alias-state-error-primary, #e03131)';
/** A memory Claude Code cannot recall (no frontmatter): a defect, not a hint. */
const WARN = 'var(--dsw-alias-state-warn-primary, #b26a00)';
/** The `metadata.type` cell; the host's brand ink, kept quieter than the title. */
const ACCENT = 'var(--dsw-alias-brand-primary, #4d6bfe)';
const FONT = 'var(--dsh-content-font-size, 14px)';
/** One step of the content font size, so the panel follows the theme setting. */
const scale = (factor) => `calc(${FONT} * ${factor})`;
const overlayStyle = {
    position: 'fixed',
    inset: 0,
    zIndex: 1000,
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    pointerEvents: 'auto',
};
const maskStyle = {
    position: 'absolute',
    inset: 0,
    background: 'var(--dsw-alias-bg-mask-1, rgba(0,0,0,0.24))',
    backdropFilter: 'var(--dsw-mask-blur, blur(2px))',
};
const panelStyle = {
    position: 'relative',
    display: 'flex',
    flexDirection: 'column',
    width: 'min(880px, calc(100vw - 48px))',
    height: 'min(640px, calc(100vh - 96px))',
    background: SURFACE,
    color: TEXT,
    border: `0.5px solid ${BORDER}`,
    borderRadius: 'var(--dsw-radius-panel, 12px)',
    boxShadow: 'var(--dsw-elevation-prominent, 0 12px 40px rgba(0,0,0,.28))',
    overflow: 'hidden',
    fontSize: FONT,
};
const buttonStyle = {
    border: `0.5px solid ${BORDER}`,
    borderRadius: 'var(--dsw-radius-sm, 6px)',
    background: 'transparent',
    color: MUTED,
    cursor: 'pointer',
    font: 'inherit',
    fontSize: scale(0.9),
    padding: '2px 8px',
};
const quietButtonStyle = {
    border: 0,
    borderRadius: 'var(--dsw-radius-xs, 4px)',
    background: 'transparent',
    color: MUTED,
    cursor: 'pointer',
    font: 'inherit',
    fontSize: scale(0.9),
    padding: '2px 6px',
};
/* ── helpers ──────────────────────────────────────────────────────────────── */
function formatBytes(bytes) {
    if (bytes === undefined)
        return '';
    if (bytes < 1024)
        return `${bytes} B`;
    if (bytes < 1024 * 1024)
        return `${(bytes / 1024).toFixed(1)} KB`;
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}
/** Absolute `YYYY-MM-DD HH:MM` in local time, for the detail metadata row. The
 *  list shows a relative age (glanceable); the detail view shows the date itself
 *  (quotable), with the relative age beside it for continuity. */
function formatTimestamp(ms) {
    const date = new Date(ms);
    const pad = (value) => String(value).padStart(2, '0');
    return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}
function formatAge(t, mtimeMs) {
    if (mtimeMs === undefined)
        return '';
    const minutes = Math.max(0, Math.round((Date.now() - mtimeMs) / 60_000));
    if (minutes < 60)
        return t('dialog.ageMinutes', { count: minutes });
    const hours = Math.round(minutes / 60);
    if (hours < 48)
        return t('dialog.ageHours', { count: hours });
    const days = Math.round(hours / 24);
    if (days < 60)
        return t('dialog.ageDays', { count: days });
    return t('dialog.ageMonths', { count: Math.round(days / 30) });
}
async function readError(response) {
    try {
        const payload = (await response.json());
        return typeof payload.error === 'string' ? payload.error : `HTTP ${response.status}`;
    }
    catch {
        return `HTTP ${response.status}`;
    }
}
function useNarrow() {
    return (0, react_1.useSyncExternalStore)((0, react_1.useCallback)((listener) => {
        const query = window.matchMedia('(max-width: 640px)');
        query.addEventListener('change', listener);
        return () => query.removeEventListener('change', listener);
    }, []), (0, react_1.useCallback)(() => window.matchMedia('(max-width: 640px)').matches, []), () => false);
}
/**
 * Modal keyboard contract: focus moves into the panel, Tab stays inside it,
 * Escape closes it, and focus returns to whatever opened it.
 */
function useDialogBehavior(panelRef, onClose) {
    const closeRef = (0, react_1.useRef)(onClose);
    closeRef.current = onClose;
    (0, react_1.useEffect)(() => {
        const previous = document.activeElement instanceof HTMLElement ? document.activeElement : undefined;
        const panel = panelRef.current;
        const focusables = () => {
            if (panel === null)
                return [];
            return Array.from(panel.querySelectorAll('a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])')).filter((element) => element.offsetParent !== null);
        };
        const initial = panel?.querySelector('[data-autofocus]') ?? focusables()[0] ?? panel;
        initial?.focus();
        const onKeyDown = (event) => {
            if (event.key === 'Escape') {
                event.preventDefault();
                event.stopPropagation();
                closeRef.current();
                return;
            }
            if (event.key !== 'Tab')
                return;
            const items = focusables();
            if (items.length === 0) {
                event.preventDefault();
                panel?.focus();
                return;
            }
            const first = items[0];
            const last = items[items.length - 1];
            if (event.shiftKey && (document.activeElement === first || document.activeElement === panel)) {
                event.preventDefault();
                last.focus();
            }
            else if (!event.shiftKey && document.activeElement === last) {
                event.preventDefault();
                first.focus();
            }
        };
        window.addEventListener('keydown', onKeyDown, true);
        return () => {
            window.removeEventListener('keydown', onKeyDown, true);
            previous?.focus?.();
        };
    }, [panelRef]);
}
/* ── the browser ──────────────────────────────────────────────────────────── */
function MemoryBrowser({ sessionId, t }) {
    const [list, setList] = (0, react_1.useState)(undefined);
    const [query, setQuery] = (0, react_1.useState)('');
    const [selected, setSelected] = (0, react_1.useState)(undefined);
    const [body, setBody] = (0, react_1.useState)(undefined);
    const [armed, setArmed] = (0, react_1.useState)(false);
    const [deleting, setDeleting] = (0, react_1.useState)(false);
    const [copied, setCopied] = (0, react_1.useState)(false);
    const [error, setError] = (0, react_1.useState)(undefined);
    const [bodyError, setBodyError] = (0, react_1.useState)(undefined);
    const panelRef = (0, react_1.useRef)(null);
    const cancelRef = (0, react_1.useRef)(null);
    const openSeq = (0, react_1.useRef)(0);
    const narrow = useNarrow();
    const close = (0, react_1.useCallback)(() => setNoteState({ open: undefined }), []);
    // Escape closes the confirm step first, then the panel.
    const requestClose = (0, react_1.useCallback)(() => {
        if (armed) {
            setArmed(false);
            return;
        }
        close();
    }, [armed, close]);
    useDialogBehavior(panelRef, requestClose);
    const reload = (0, react_1.useCallback)(async () => {
        try {
            const response = await fetch(`/api/agent-mem/list?session=${encodeURIComponent(sessionId)}`, {
                credentials: 'same-origin',
            });
            if (!response.ok) {
                await response.body?.cancel();
                throw new Error(t('dialog.listFailed', { status: response.status }));
            }
            setList((await response.json()));
            setError(undefined);
        }
        catch (cause) {
            setError(cause instanceof Error ? cause.message : String(cause));
        }
    }, [sessionId, t]);
    (0, react_1.useEffect)(() => {
        void reload();
    }, [reload]);
    // The confirm step replaces the header actions; focus must follow it so the
    // destructive button is never the default target of a stray Enter.
    (0, react_1.useEffect)(() => {
        if (armed)
            cancelRef.current?.focus();
    }, [armed]);
    const openTopic = (0, react_1.useCallback)(async (topic) => {
        const seq = ++openSeq.current;
        setSelected(topic);
        setBody(undefined);
        setArmed(false);
        setBodyError(undefined);
        setCopied(false);
        try {
            const response = await fetch(`/api/agent-mem/body?session=${encodeURIComponent(sessionId)}&file=${encodeURIComponent(topic.file)}`, { credentials: 'same-origin' });
            if (!response.ok)
                throw new Error(await readError(response));
            const payload = (await response.json());
            // A slower earlier request must not overwrite a newer selection.
            if (seq === openSeq.current)
                setBody(payload);
        }
        catch (cause) {
            if (seq === openSeq.current) {
                setBodyError(cause instanceof Error ? cause.message : t('dialog.bodyFailed', { file: topic.file }));
            }
        }
    }, [sessionId, t]);
    const remove = (0, react_1.useCallback)(async () => {
        if (selected === undefined || deleting)
            return;
        setDeleting(true);
        try {
            const response = await fetch(`/api/agent-mem/delete?session=${encodeURIComponent(sessionId)}`, {
                method: 'POST',
                credentials: 'same-origin',
                headers: { 'content-type': 'application/json' },
                body: JSON.stringify({ file: selected.file }),
            });
            await response.body?.cancel();
            if (!response.ok)
                throw new Error(t('dialog.deleteFailed', { status: response.status }));
            setSelected(undefined);
            setBody(undefined);
            setArmed(false);
            setError(undefined);
            await reload();
            // The header count reads the same list; tell it to refetch.
            setNoteState({ revision: noteState.revision + 1 });
        }
        catch (cause) {
            setError(cause instanceof Error ? cause.message : String(cause));
        }
        finally {
            setDeleting(false);
        }
    }, [deleting, reload, selected, sessionId, t]);
    const copyPath = (0, react_1.useCallback)(async () => {
        const value = body?.path ?? selected?.file;
        if (value === undefined)
            return;
        try {
            await navigator.clipboard.writeText(value);
            setCopied(true);
            window.setTimeout(() => setCopied(false), 1500);
        }
        catch {
            // Clipboard access can be denied; the path stays selectable in the UI.
        }
    }, [body?.path, selected?.file]);
    const topics = (0, react_1.useMemo)(() => {
        const all = list?.topics ?? [];
        const needle = query.trim().toLowerCase();
        if (needle === '')
            return all;
        // `description` is the line Claude Code recall matches on, so searching it
        // here finds the same memories in both tools.
        return all.filter((topic) => `${topic.title} ${topic.file} ${topic.hook} ${topic.type ?? ''} ${topic.description ?? ''}`
            .toLowerCase()
            .includes(needle));
    }, [list, query]);
    // The type column costs 9ch of every row: show it only when the dir actually
    // has typed memories (a legacy, frontmatter-free dir would render it empty).
    const showTypes = (list?.topics ?? []).some((topic) => topic.type !== undefined);
    // `metadata.modified` falls back to the file mtime (done in the Host), so this
    // is the same "when did anyone last maintain this" answer for every file.
    const modifiedMs = selected?.modifiedMs ?? selected?.mtimeMs;
    const focusRing = '0 0 0 2px var(--dsw-alias-brand-primary, #4d6bfe)';
    const listPaneStyle = {
        width: narrow ? '100%' : 'clamp(220px, 32%, 320px)',
        flex: 'none',
        display: 'flex',
        flexDirection: 'column',
        minHeight: 0,
        maxHeight: narrow ? '45%' : undefined,
        borderRight: narrow ? undefined : `0.5px solid ${BORDER}`,
        borderBottom: narrow ? `0.5px solid ${BORDER}` : undefined,
    };
    return ((0, jsx_runtime_1.jsxs)("div", { style: overlayStyle, role: "presentation", onMouseDown: (event) => event.target === event.currentTarget && close(), children: [(0, jsx_runtime_1.jsx)("div", { style: maskStyle, "aria-hidden": "true", onMouseDown: close }), (0, jsx_runtime_1.jsxs)("div", { ref: panelRef, style: panelStyle, role: "dialog", "aria-modal": "true", "aria-labelledby": "agent-mem-title", tabIndex: -1, children: [(0, jsx_runtime_1.jsxs)("div", { style: {
                            display: 'flex',
                            alignItems: 'baseline',
                            gap: 8,
                            padding: '10px 14px',
                            borderBottom: `0.5px solid ${BORDER}`,
                        }, children: [(0, jsx_runtime_1.jsx)("strong", { id: "agent-mem-title", style: { fontSize: scale(1.08) }, children: t('dialog.title') }), (0, jsx_runtime_1.jsx)("span", { style: { color: MUTED, fontSize: scale(0.9), overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }, children: list === undefined
                                    ? ''
                                    : list.enabled === false
                                        ? t('action.title')
                                        : t('dialog.subtitle', { label: list.label, count: list.topics.length }) }), (0, jsx_runtime_1.jsx)("span", { style: { flex: 1 } }), (0, jsx_runtime_1.jsx)("button", { type: "button", style: quietButtonStyle, onClick: () => void reload(), title: t('dialog.refresh'), children: "\u21BB" }), (0, jsx_runtime_1.jsx)("button", { type: "button", style: buttonStyle, onClick: close, children: t('dialog.close') })] }), (0, jsx_runtime_1.jsxs)("div", { style: { display: 'flex', flexDirection: narrow ? 'column' : 'row', minHeight: 0, flex: 1 }, children: [(0, jsx_runtime_1.jsxs)("div", { style: listPaneStyle, children: [(0, jsx_runtime_1.jsx)("input", { "data-autofocus": true, value: query, onChange: (event) => setQuery(event.target.value), onKeyDown: (event) => {
                                            if (event.key === 'Enter' && topics.length > 0)
                                                void openTopic(topics[0]);
                                        }, placeholder: t('dialog.search'), "aria-label": t('dialog.search'), style: {
                                            margin: 8,
                                            padding: '5px 8px',
                                            borderRadius: 'var(--dsw-radius-sm, 6px)',
                                            border: `0.5px solid ${BORDER}`,
                                            background: 'transparent',
                                            color: 'inherit',
                                            font: 'inherit',
                                            fontSize: scale(0.92),
                                            outline: 'none',
                                        }, onFocus: (event) => {
                                            event.currentTarget.style.boxShadow = focusRing;
                                        }, onBlur: (event) => {
                                            event.currentTarget.style.boxShadow = 'none';
                                        } }), (0, jsx_runtime_1.jsxs)("div", { style: { flex: 1, overflow: 'auto', minHeight: 0 }, children: [topics.map((topic) => {
                                                const active = selected?.file === topic.file;
                                                return ((0, jsx_runtime_1.jsxs)("button", { type: "button", onClick: () => void openTopic(topic), "aria-current": active ? 'true' : undefined, style: {
                                                        display: 'block',
                                                        width: '100%',
                                                        textAlign: 'left',
                                                        padding: '6px 10px',
                                                        border: 0,
                                                        borderLeft: active
                                                            ? '2px solid var(--dsw-alias-label-primary, #222)'
                                                            : '2px solid transparent',
                                                        background: active ? FILL : 'transparent',
                                                        color: 'inherit',
                                                        cursor: 'pointer',
                                                        font: 'inherit',
                                                        fontSize: scale(1),
                                                    }, children: [(0, jsx_runtime_1.jsxs)("div", { style: { display: 'flex', gap: 6 }, children: [showTypes ? ((0, jsx_runtime_1.jsx)("span", { style: {
                                                                        flex: 'none',
                                                                        // Fixed cell so titles line up; widest type is `reference`.
                                                                        width: '9ch',
                                                                        color: MUTED,
                                                                        fontSize: scale(0.78),
                                                                        overflow: 'hidden',
                                                                        textOverflow: 'ellipsis',
                                                                        whiteSpace: 'nowrap',
                                                                    }, children: topic.type ?? '' })) : null, (0, jsx_runtime_1.jsx)("span", { style: { flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }, children: topic.title }), (0, jsx_runtime_1.jsx)("span", { style: { color: MUTED, fontSize: scale(0.78), flex: 'none' }, children: topic.exists ? `${formatBytes(topic.size)} · ${formatAge(t, topic.mtimeMs)}` : t('dialog.missing') })] }), (0, jsx_runtime_1.jsx)("div", { style: {
                                                                color: MUTED,
                                                                fontSize: scale(0.86),
                                                                overflow: 'hidden',
                                                                textOverflow: 'ellipsis',
                                                                whiteSpace: 'nowrap',
                                                            }, children: topic.indexed ? topic.hook || topic.file : t('dialog.unindexed', { file: topic.file }) })] }, topic.file));
                                            }), topics.length === 0 ? ((0, jsx_runtime_1.jsx)("div", { style: { padding: '12px 14px', color: MUTED, fontSize: scale(0.9), lineHeight: 1.6 }, children: list?.enabled === false ? ((0, jsx_runtime_1.jsx)("div", { children: t('dialog.disabled') })) : ((0, jsx_runtime_1.jsxs)(jsx_runtime_1.Fragment, { children: [(0, jsx_runtime_1.jsx)("div", { children: (list?.topics ?? []).length === 0 ? t('dialog.empty') : t('dialog.noMatch') }), (list?.topics ?? []).length === 0 ? ((0, jsx_runtime_1.jsx)("div", { style: { marginTop: 4, color: SECONDARY }, children: t('dialog.emptyHint') })) : null] })) })) : null] })] }), (0, jsx_runtime_1.jsx)("div", { style: { flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column' }, children: selected === undefined ? ((0, jsx_runtime_1.jsx)("div", { style: { padding: 16, color: MUTED, fontSize: scale(0.92) }, children: t('dialog.select') })) : ((0, jsx_runtime_1.jsxs)(jsx_runtime_1.Fragment, { children: [(0, jsx_runtime_1.jsxs)("div", { style: { display: 'flex', alignItems: 'center', gap: 8, padding: '8px 12px' }, children: [(0, jsx_runtime_1.jsx)("span", { style: { flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }, children: selected.title }), (0, jsx_runtime_1.jsx)("button", { type: "button", style: quietButtonStyle, onClick: () => void copyPath(), title: t('dialog.copyPath'), children: copied ? t('dialog.copied') : t('dialog.copyPath') }), (0, jsx_runtime_1.jsx)("button", { type: "button", style: quietButtonStyle, onClick: () => setArmed(true), children: t('dialog.delete') })] }), (0, jsx_runtime_1.jsx)("div", { style: {
                                                padding: '0 12px 4px',
                                                color: MUTED,
                                                fontSize: scale(0.84),
                                                overflow: 'hidden',
                                                textOverflow: 'ellipsis',
                                                whiteSpace: 'nowrap',
                                            }, title: body?.path ?? selected.file, children: body?.path ?? selected.file }), (0, jsx_runtime_1.jsxs)("div", { style: {
                                                display: 'flex',
                                                gap: 6,
                                                padding: '0 12px 4px',
                                                fontSize: scale(0.84),
                                                overflow: 'hidden',
                                                whiteSpace: 'nowrap',
                                            }, children: [selected.type === undefined ? (
                                                // A file with no block at all cannot be recalled (warning); a
                                                // block without a `type` field is merely incomplete (dim).
                                                // Say nothing until the file actually loaded: on a failed read
                                                // the row would assert something we do not know.
                                                body === undefined && bodyError === undefined ? ((0, jsx_runtime_1.jsx)("span", { style: { flex: 'none' } })) : selected.hasFrontmatter === false ? ((0, jsx_runtime_1.jsx)("span", { style: { color: WARN, flex: 'none' }, children: t('dialog.noFrontmatter') })) : ((0, jsx_runtime_1.jsx)("span", { style: { color: MUTED, flex: 'none' }, children: t('dialog.noType') }))) : ((0, jsx_runtime_1.jsx)("span", { style: { color: ACCENT, flex: 'none' }, children: selected.type })), modifiedMs === undefined ? null : ((0, jsx_runtime_1.jsxs)(jsx_runtime_1.Fragment, { children: [(0, jsx_runtime_1.jsx)("span", { style: { color: MUTED, flex: 'none' }, children: "\u00B7" }), (0, jsx_runtime_1.jsx)("span", { style: { color: MUTED, overflow: 'hidden', textOverflow: 'ellipsis' }, children: t('dialog.modified', { date: formatTimestamp(modifiedMs), age: formatAge(t, modifiedMs) }) })] }))] }), selected.description === undefined || selected.description === '' ? null : ((0, jsx_runtime_1.jsx)("div", { style: {
                                                padding: '0 12px 6px',
                                                color: SECONDARY,
                                                fontSize: scale(0.84),
                                                lineHeight: 1.5,
                                                // Two rows, then an ellipsis: the description is context, not
                                                // the reason the panel opened.
                                                display: '-webkit-box',
                                                WebkitLineClamp: 2,
                                                WebkitBoxOrient: 'vertical',
                                                overflow: 'hidden',
                                            }, title: selected.description, children: selected.description })), armed ? ((0, jsx_runtime_1.jsxs)("div", { role: "group", "aria-label": t('dialog.deleteConfirm', { title: selected.title }), style: {
                                                margin: '4px 12px 8px',
                                                padding: '8px 10px',
                                                border: `0.5px solid ${BORDER}`,
                                                borderRadius: 'var(--dsw-radius-sm, 6px)',
                                                background: FILL,
                                                fontSize: scale(0.9),
                                            }, children: [(0, jsx_runtime_1.jsx)("div", { style: { marginBottom: 2 }, children: t('dialog.deleteConfirm', { title: selected.title }) }), (0, jsx_runtime_1.jsx)("div", { style: { color: MUTED, marginBottom: 8 }, children: t('dialog.deleteHint') }), (0, jsx_runtime_1.jsxs)("div", { style: { display: 'flex', gap: 8, justifyContent: 'flex-end' }, children: [(0, jsx_runtime_1.jsx)("button", { ref: cancelRef, type: "button", style: buttonStyle, onClick: () => setArmed(false), disabled: deleting, children: t('dialog.cancel') }), (0, jsx_runtime_1.jsx)("button", { type: "button", style: { ...buttonStyle, color: ERROR }, onClick: () => void remove(), disabled: deleting, children: t('dialog.delete') })] })] })) : null, (0, jsx_runtime_1.jsx)("pre", { style: {
                                                flex: 1,
                                                overflow: 'auto',
                                                margin: '4px 12px 12px',
                                                padding: 10,
                                                borderRadius: 'var(--dsw-radius-md, 8px)',
                                                background: FILL,
                                                fontFamily: 'var(--dsh-font-family-text, inherit)',
                                                fontSize: scale(0.92),
                                                lineHeight: 1.6,
                                                whiteSpace: 'pre-wrap',
                                                wordBreak: 'break-word',
                                            }, children: bodyError ?? body?.text ?? t('dialog.loading') })] })) })] }), error !== undefined ? ((0, jsx_runtime_1.jsx)("div", { style: { padding: '6px 14px', color: ERROR, fontSize: scale(0.86), borderTop: `0.5px solid ${BORDER}` }, children: error })) : null] })] }));
}
/* ── header action ────────────────────────────────────────────────────────── */
function MemoryAction({ sessionId, locale }) {
    const t = useT(locale);
    const { open, revision } = useNoteStore();
    const [count, setCount] = (0, react_1.useState)(undefined);
    const [enabled, setEnabled] = (0, react_1.useState)(true);
    (0, react_1.useEffect)(() => {
        let live = true;
        void (async () => {
            try {
                const response = await fetch(`/api/agent-mem/list?session=${encodeURIComponent(sessionId)}`, {
                    credentials: 'same-origin',
                });
                if (!response.ok) {
                    await response.body?.cancel();
                    return;
                }
                const payload = (await response.json());
                if (!live)
                    return;
                setEnabled(payload.enabled !== false);
                setCount(payload.topics.length);
            }
            catch {
                // Leave the count unknown; the button still opens the browser.
            }
        })();
        return () => {
            live = false;
        };
    }, [sessionId, revision]);
    if (!enabled)
        return null;
    const isOpen = open === sessionId;
    return ((0, jsx_runtime_1.jsxs)("button", { type: "button", onClick: () => setNoteState({ open: sessionId }), title: t('action.title'), "aria-label": t('action.title'), "aria-haspopup": "dialog", "aria-expanded": isOpen, style: {
            display: 'inline-flex',
            alignItems: 'center',
            gap: 4,
            minHeight: 24,
            padding: '0 6px',
            border: `0.5px solid ${BORDER}`,
            borderRadius: 'var(--dsw-radius-sm, 6px)',
            background: isOpen ? FILL : 'transparent',
            color: MUTED,
            cursor: 'pointer',
            font: 'inherit',
            fontSize: 'var(--dsh-content-font-size-secondary, 12px)',
            lineHeight: '18px',
        }, children: [t('action.label'), count === undefined ? '' : ` · ${count}`] }));
}
function MemoryOverlay({ useSessions, locale }) {
    const t = useT(locale);
    const { open } = useNoteStore();
    const current = useSessions((state) => {
        for (const session of Object.values(state.byId)) {
            if ((session.retainedBy?.mainView ?? 0) > 0)
                return session.id;
        }
        return undefined;
    });
    // Switching Sessions closes the panel: its memory belongs to the old cwd.
    (0, react_1.useEffect)(() => {
        if (open !== undefined && open !== current)
            setNoteState({ open: undefined });
    }, [current, open]);
    if (open === undefined || open !== current)
        return null;
    return (0, jsx_runtime_1.jsx)(MemoryBrowser, { sessionId: open, t: t }, open);
}
/* ── registration ─────────────────────────────────────────────────────────── */
/** Action target for the client-side `/memory` decoration. */
function runMemoryCommand(session) {
    setNoteState({ open: String(session.sessionId) });
}
/** Register the header button, the overlay panel, and the `/memory` action. */
function apply(ctx) {
    ctx.effect(() => {
        const disposeEn = ctx.locale.register(NS, 'en', EN);
        const disposeZh = ctx.locale.register(NS, 'zh', ZH);
        return () => {
            disposeEn();
            disposeZh();
        };
    });
    ctx.slots.inject('conversation.session.header.actions', () => {
        const Action = (props) => (0, jsx_runtime_1.jsx)(MemoryAction, { sessionId: props.sessionId, locale: ctx.locale });
        return ctx.slots.register({
            name: 'conversation.session.header.actions',
            id: 'agent-mem',
            order: 25,
            label: 'Memory',
        }, Action);
    });
    ctx.slots.inject('shell.overlay', () => {
        const Overlay = (props) => ((0, jsx_runtime_1.jsx)(MemoryOverlay, { useSessions: props.useSessions, locale: ctx.locale }));
        return ctx.slots.register({
            name: 'shell.overlay',
            id: 'agent-mem-panel',
            order: 20,
            label: 'Memory',
        }, Overlay);
    });
    // Wait for the command surface: a composition without it keeps the button
    // and the panel, just no `/memory` decoration.
    ctx.inject(['commandUi'], (scoped) => {
        scoped.effect(() => scoped.commandUi.decorate({
            name: 'memory',
            available: () => true,
            ui: { kind: 'action', run: runMemoryCommand },
        }));
    });
}

		return module.exports;
	}
});
