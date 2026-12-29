// Lightweight, XSS-safe Markdown renderer tailored for agent-mem memory files.
// Classic script (no ES module CORS issues under plugin:/blob: frames).
(() => {
	function escapeHtml(str) {
		return String(str ?? "")
			.replace(/&/g, "&amp;")
			.replace(/</g, "&lt;")
			.replace(/>/g, "&gt;")
			.replace(/"/g, "&quot;")
			.replace(/'/g, "&#39;");
	}

	function renderInline(raw, wikilinkMap) {
		const codeSpans = [];
		let text = escapeHtml(raw).replace(/`([^`\n]+)`/g, (_, code) => {
			const token = `\u0000CODE${codeSpans.length}\u0000`;
			codeSpans.push(`<code>${code}</code>`);
			return token;
		});

		text = text.replace(/\[\[([^\[\]\n|#]+)(?:#[^\[\]\n|]*)?(?:\|([^\[\]\n]+))?\]\]/g, (_, rawSlug, rawLabel) => {
			const slug = rawSlug.trim().replace(/\.md$/, "");
			const label = (rawLabel || slug).trim();
			const targetFile = wikilinkMap.get(slug);
			if (targetFile) {
				return `<button type="button" class="wikilink wikilink-exists" data-wikilink-file="${escapeHtml(targetFile)}" title="跳转到 ${escapeHtml(targetFile)}">[[${label}]]</button>`;
			}
			return `<span class="wikilink wikilink-missing" title="尚未创建的关联记忆">[[${label}]]</span>`;
		});

		text = text.replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, (_, label, url) => {
			return `<a href="${url}" class="ext-link" data-ext-url="${url}" rel="noopener noreferrer">${label}</a>`;
		});

		text = text.replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
		text = text.replace(/~~([^~]+)~~/g, "<del>$1</del>");
		text = text.replace(/(^|[^*])\*([^*\n]+)\*/g, "$1<em>$2</em>");

		text = text.replace(/\u0000CODE(\d+)\u0000/g, (_, idx) => codeSpans[Number(idx)] ?? "");
		return text;
	}

	function renderMarkdown(markdown, wikilinks = []) {
		if (!markdown || !markdown.trim()) {
			return '<p class="md-empty">（正文为空）</p>';
		}

		const wikilinkMap = new Map();
		for (const wl of wikilinks) {
			if (wl.exists && wl.filename) wikilinkMap.set(wl.slug, wl.filename);
		}

		const lines = markdown.replace(/\r\n/g, "\n").split("\n");
		const out = [];
		let i = 0;

		while (i < lines.length) {
			const line = lines[i];

			if (!line.trim()) {
				i += 1;
				continue;
			}

			const fence = line.match(/^```([A-Za-z0-9_-]*)\s*$/);
			if (fence) {
				const lang = fence[1];
				const codeLines = [];
				i += 1;
				while (i < lines.length && !lines[i].match(/^```\s*$/)) {
					codeLines.push(lines[i]);
					i += 1;
				}
				if (i < lines.length) i += 1;
				const langAttr = lang ? ` data-lang="${escapeHtml(lang)}"` : "";
				out.push(`<pre class="md-pre"${langAttr}><code>${escapeHtml(codeLines.join("\n"))}</code></pre>`);
				continue;
			}

			if (/^(\s*[-*_]\s*){3,}$/.test(line)) {
				out.push("<hr>");
				i += 1;
				continue;
			}

			const heading = line.match(/^(#{1,4})\s+(.*)$/);
			if (heading) {
				const level = Math.min(4, heading[1].length);
				out.push(`<h${level} class="md-h${level}">${renderInline(heading[2].trim(), wikilinkMap)}</h${level}>`);
				i += 1;
				continue;
			}

			if (/^>\s?/.test(line)) {
				const quoteLines = [];
				while (i < lines.length && /^>\s?/.test(lines[i])) {
					quoteLines.push(lines[i].replace(/^>\s?/, ""));
					i += 1;
				}
				out.push(`<blockquote>${quoteLines.map((l) => `<p>${renderInline(l, wikilinkMap)}</p>`).join("")}</blockquote>`);
				continue;
			}

			if (/^\s*[-*+]\s+/.test(line)) {
				const items = [];
				while (i < lines.length && /^\s*[-*+]\s+/.test(lines[i])) {
					items.push(lines[i].replace(/^\s*[-*+]\s+/, ""));
					i += 1;
				}
				out.push(`<ul>${items.map((it) => `<li>${renderInline(it, wikilinkMap)}</li>`).join("")}</ul>`);
				continue;
			}

			if (/^\s*\d+\.\s+/.test(line)) {
				const items = [];
				while (i < lines.length && /^\s*\d+\.\s+/.test(lines[i])) {
					items.push(lines[i].replace(/^\s*\d+\.\s+/, ""));
					i += 1;
				}
				out.push(`<ol>${items.map((it) => `<li>${renderInline(it, wikilinkMap)}</li>`).join("")}</ol>`);
				continue;
			}

			const para = [];
			while (
				i < lines.length &&
				lines[i].trim() &&
				!/^```/.test(lines[i]) &&
				!/^#{1,4}\s+/.test(lines[i]) &&
				!/^>\s?/.test(lines[i]) &&
				!/^\s*[-*+]\s+/.test(lines[i]) &&
				!/^\s*\d+\.\s+/.test(lines[i]) &&
				!/^(\s*[-*_]\s*){3,}$/.test(lines[i])
			) {
				para.push(lines[i]);
				i += 1;
			}
			out.push(`<p>${para.map((l) => renderInline(l, wikilinkMap)).join("<br>")}</p>`);
		}

		return out.join("\n");
	}

	function highlightTerms(text, query) {
		const safe = escapeHtml(text);
		const terms = String(query || "")
			.trim()
			.split(/\s+/)
			.filter(Boolean)
			.map((t) => escapeHtml(t).replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
		if (terms.length === 0) return safe;
		const re = new RegExp(`(${terms.join("|")})`, "gi");
		return safe.replace(re, "<mark>$1</mark>");
	}

	globalThis.AgyNoteMarkdown = { escapeHtml, renderMarkdown, highlightTerms };
})();
