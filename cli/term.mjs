// Zero-dependency terminal utilities: ANSI styling, Unicode/CJK display width,
// line wrapping, lightweight Markdown rendering, and raw-mode key parsing.

const ANSI_RE = /\x1b(?:\[[0-?]*[ -/]*[@-~]|\][^\x07\x1b]*(?:\x07|\x1b\\))/g;

export function stripAnsi(text) {
	return String(text ?? "").replace(ANSI_RE, "");
}

export function createStyle(enabled = true) {
	const wrap = (open, close) =>
		enabled ? (text) => `${open}${text}${close}` : (text) => String(text);
	const bgSelOpen = "\x1b[48;5;237m";
	return {
		enabled,
		bold: wrap("\x1b[1m", "\x1b[22m"),
		dim: wrap("\x1b[2m", "\x1b[22m"),
		italic: wrap("\x1b[3m", "\x1b[23m"),
		underline: wrap("\x1b[4m", "\x1b[24m"),
		inverse: wrap("\x1b[7m", "\x1b[27m"),
		red: wrap("\x1b[31m", "\x1b[39m"),
		green: wrap("\x1b[32m", "\x1b[39m"),
		yellow: wrap("\x1b[33m", "\x1b[39m"),
		blue: wrap("\x1b[34m", "\x1b[39m"),
		magenta: wrap("\x1b[35m", "\x1b[39m"),
		cyan: wrap("\x1b[36m", "\x1b[39m"),
		gray: wrap("\x1b[90m", "\x1b[39m"),
		// Use specific background reset (\x1b[49m) and re-assert bg after any SGR 0
		// so inner foreground/bold/dim codes never break the full-row highlight.
		bgSelection: enabled
			? (text) => `${bgSelOpen}${String(text).replace(/\x1b\[0m/g, `\x1b[0m${bgSelOpen}`)}\x1b[49m`
			: (text) => String(text),
	};
}

/** True for combining marks and zero-width code points. */
function isZeroWidth(cp) {
	if (cp === 0 || cp === 0x200b || cp === 0x200c || cp === 0x200d || cp === 0xfeff) return true;
	if (cp >= 0xfe00 && cp <= 0xfe0f) return true; // variation selectors
	if (cp >= 0x0300 && cp <= 0x036f) return true; // combining diacriticals
	if (cp >= 0x1ab0 && cp <= 0x1aff) return true;
	if (cp >= 0x1dc0 && cp <= 0x1dff) return true;
	if (cp >= 0x20d0 && cp <= 0x20ff) return true;
	if (cp >= 0xfe20 && cp <= 0xfe2f) return true;
	return false;
}

/** True for East Asian Wide / Fullwidth / common emoji code points (2 terminal cells). */
function isWideCodePoint(cp) {
	if (cp < 0x1100) return false;
	return (
		(cp >= 0x1100 && cp <= 0x115f) ||
		cp === 0x2329 ||
		cp === 0x232a ||
		(cp >= 0x2e80 && cp <= 0x303e) ||
		(cp >= 0x3040 && cp <= 0xa4cf) ||
		(cp >= 0xac00 && cp <= 0xd7a3) ||
		(cp >= 0xf900 && cp <= 0xfaff) ||
		(cp >= 0xfe10 && cp <= 0xfe19) ||
		(cp >= 0xfe30 && cp <= 0xfe6f) ||
		(cp >= 0xff00 && cp <= 0xff60) ||
		(cp >= 0xffe0 && cp <= 0xffe6) ||
		(cp >= 0x1f300 && cp <= 0x1faff) ||
		(cp >= 0x20000 && cp <= 0x3fffd)
	);
}

export function charDisplayWidth(ch) {
	const cp = ch.codePointAt(0);
	if (cp === undefined) return 0;
	if (cp < 0x20 || (cp >= 0x7f && cp < 0xa0)) return 0;
	if (isZeroWidth(cp)) return 0;
	return isWideCodePoint(cp) ? 2 : 1;
}

export function displayWidth(text) {
	const plain = stripAnsi(text);
	let width = 0;
	for (const ch of plain) {
		width += charDisplayWidth(ch);
	}
	return width;
}

/** Truncate plain text on the right to fit inside `maxCols` display cells. */
export function truncateRight(text, maxCols, ellipsis = "…") {
	const plain = String(text ?? "");
	if (maxCols <= 0) return "";
	if (displayWidth(plain) <= maxCols) return plain;
	const ellWidth = displayWidth(ellipsis);
	if (maxCols <= ellWidth) return ellipsis.slice(0, maxCols);
	const budget = maxCols - ellWidth;
	let out = "";
	let used = 0;
	for (const ch of plain) {
		const w = charDisplayWidth(ch);
		if (used + w > budget) break;
		out += ch;
		used += w;
	}
	return out + ellipsis;
}

/** Truncate plain text from the left so the trailing filename stays visible. */
export function truncateLeft(text, maxCols, ellipsis = "…") {
	const plain = String(text ?? "");
	if (maxCols <= 0) return "";
	if (displayWidth(plain) <= maxCols) return plain;
	const ellWidth = displayWidth(ellipsis);
	if (maxCols <= ellWidth) return ellipsis.slice(0, maxCols);
	const budget = maxCols - ellWidth;
	const chars = Array.from(plain);
	let used = 0;
	let start = chars.length;
	for (let i = chars.length - 1; i >= 0; i -= 1) {
		const w = charDisplayWidth(chars[i]);
		if (used + w > budget) break;
		used += w;
		start = i;
	}
	return ellipsis + chars.slice(start).join("");
}

/** Truncate ANSI-styled text to fit within `maxCols` display cells, resetting SGR if cut. */
export function clipAnsi(text, maxCols) {
	if (maxCols <= 0) return "";
	const str = String(text ?? "");
	let out = "";
	let used = 0;
	let hasAnsi = false;
	let i = 0;
	while (i < str.length) {
		if (str[i] === "\x1b") {
			ANSI_RE.lastIndex = i;
			const m = ANSI_RE.exec(str);
			if (m && m.index === i) {
				out += m[0];
				hasAnsi = true;
				i += m[0].length;
				continue;
			}
		}
		const cp = str.codePointAt(i);
		const ch = String.fromCodePoint(cp);
		const w = charDisplayWidth(ch);
		if (used + w > maxCols) {
			return hasAnsi ? `${out}\x1b[0m` : out;
		}
		out += ch;
		used += w;
		i += ch.length;
	}
	return out;
}

export function padRight(text, cols) {
	const clipped = clipAnsi(text, cols);
	const w = displayWidth(clipped);
	return w < cols ? clipped + " ".repeat(cols - w) : clipped;
}

export function padLeft(text, cols) {
	const clipped = clipAnsi(text, cols);
	const w = displayWidth(clipped);
	return w < cols ? " ".repeat(cols - w) + clipped : clipped;
}

/** Word- and CJK-aware wrapping of plain text into lines of at most `maxCols`. */
export function wrapPlainText(text, maxCols) {
	const width = Math.max(1, maxCols);
	const source = String(text ?? "").replace(/\r\n?/g, "\n");
	const result = [];
	for (const rawLine of source.split("\n")) {
		if (rawLine === "") {
			result.push("");
			continue;
		}
		let current = "";
		let currentWidth = 0;
		// Tokenize into spaces, ASCII words, or individual non-ASCII characters.
		const tokens = rawLine.match(/(\s+|[!-~]+|.)/gu) ?? [];
		for (const token of tokens) {
			const tw = displayWidth(token);
			if (currentWidth === 0) {
				if (tw <= width) {
					current = token;
					currentWidth = tw;
				} else {
					// Break overly long token across lines.
					for (const ch of token) {
						const cw = charDisplayWidth(ch);
						if (currentWidth + cw > width && current !== "") {
							result.push(current);
							current = ch;
							currentWidth = cw;
						} else {
							current += ch;
							currentWidth += cw;
						}
					}
				}
				continue;
			}
			if (currentWidth + tw <= width) {
				current += token;
				currentWidth += tw;
				continue;
			}
			result.push(current.trimEnd());
			const trimmed = token.trimStart();
			if (trimmed === "") {
				current = "";
				currentWidth = 0;
				continue;
			}
			const trimmedWidth = displayWidth(trimmed);
			if (trimmedWidth <= width) {
				current = trimmed;
				currentWidth = trimmedWidth;
			} else {
				current = "";
				currentWidth = 0;
				for (const ch of trimmed) {
					const cw = charDisplayWidth(ch);
					if (currentWidth + cw > width && current !== "") {
						result.push(current);
						current = ch;
						currentWidth = cw;
					} else {
						current += ch;
						currentWidth += cw;
					}
				}
			}
		}
		if (current !== "" || rawLine === "") result.push(current);
	}
	return result;
}

/** Apply lightweight inline markdown styling (`code`, **bold**, *italic*, [[link]]). */
function styleInline(text, style) {
	if (!style.enabled) return text;
	// Split on inline code spans first so markers inside backticks stay literal.
	const parts = text.split(/(`[^`\n]+`)/g);
	return parts
		.map((part, idx) => {
			if (idx % 2 === 1) {
				return style.cyan(part.slice(1, -1));
			}
			return part
				.replace(/\[\[([^\]\n]+)\]\]/g, (_m, inner) => style.magenta(`[[${inner}]]`))
				.replace(/\*\*([^*\n]+)\*\*/g, (_m, inner) => style.bold(inner))
				.replace(/\[([^\]\n]+)\]\(([^)\n]+)\)/g, (_m, label, url) => `${style.underline(label)} ${style.dim(`(${url})`)}`);
		})
		.join("");
}

/** Render markdown into ANSI-styled lines wrapped to `width` cells. */
export function renderMarkdownLines(markdown, width, style = createStyle(true)) {
	const maxCols = Math.max(8, width);
	const rawLines = String(markdown ?? "").replace(/\r\n?/g, "\n").split("\n");
	const out = [];
	let inFence = false;

	for (const line of rawLines) {
		const fenceMatch = /^\s*```(.*)$/.exec(line);
		if (fenceMatch) {
			inFence = !inFence;
			const lang = fenceMatch[1].trim();
			const bar = inFence && lang ? `── ${lang} ` : "────";
			out.push(style.dim(truncateRight(bar + "─".repeat(maxCols), maxCols, "")));
			continue;
		}
		if (inFence) {
			for (const wrapped of wrapPlainText(line, Math.max(1, maxCols - 2))) {
				out.push(`${style.dim("│")} ${style.cyan(wrapped)}`);
			}
			continue;
		}
		if (/^\s*[-*_]{3,}\s*$/.test(line)) {
			out.push(style.dim("─".repeat(maxCols)));
			continue;
		}
		const headingMatch = /^(#{1,6})\s+(.*)$/.exec(line);
		if (headingMatch) {
			const level = headingMatch[1].length;
			const text = headingMatch[2].trim();
			for (const wrapped of wrapPlainText(text, maxCols)) {
				out.push(level <= 2 ? style.bold(style.cyan(wrapped)) : style.bold(wrapped));
			}
			continue;
		}
		const quoteMatch = /^\s*>\s?(.*)$/.exec(line);
		if (quoteMatch) {
			for (const wrapped of wrapPlainText(quoteMatch[1], Math.max(1, maxCols - 2))) {
				out.push(`${style.dim("│")} ${style.dim(styleInline(wrapped, style))}`);
			}
			continue;
		}
		const bulletMatch = /^(\s*)([-*+]|\d+\.)\s+(.*)$/.exec(line);
		if (bulletMatch) {
			const indent = bulletMatch[1];
			const marker = bulletMatch[2] === "-" || bulletMatch[2] === "*" || bulletMatch[2] === "+" ? "•" : bulletMatch[2];
			const prefix = `${indent}${marker} `;
			const contPrefix = " ".repeat(displayWidth(prefix));
			const bodyWidth = Math.max(4, maxCols - displayWidth(prefix));
			const wrapped = wrapPlainText(bulletMatch[3], bodyWidth);
			wrapped.forEach((segment, i) => {
				const lead = i === 0 ? `${indent}${style.cyan(marker)} ` : contPrefix;
				out.push(lead + styleInline(segment, style));
			});
			continue;
		}
		if (line.trim() === "") {
			out.push("");
			continue;
		}
		for (const wrapped of wrapPlainText(line, maxCols)) {
			out.push(styleInline(wrapped, style));
		}
	}
	return out;
}

/**
 * Parse a raw-mode stdin chunk into one or more normalized key events.
 * Event shape: `{ name, ctrl, char }`.
 */
export function parseKeyEvents(chunk) {
	const str = typeof chunk === "string" ? chunk : chunk.toString("utf8");
	const events = [];
	let i = 0;

	while (i < str.length) {
		const ch = str[i];

		// Escape sequences
		if (ch === "\x1b") {
			const rest = str.slice(i);
			if (rest.startsWith("\x1b[A") || rest.startsWith("\x1bOA")) {
				events.push({ name: "up", ctrl: false, char: "" });
				i += 3;
				continue;
			}
			if (rest.startsWith("\x1b[B") || rest.startsWith("\x1bOB")) {
				events.push({ name: "down", ctrl: false, char: "" });
				i += 3;
				continue;
			}
			if (rest.startsWith("\x1b[C") || rest.startsWith("\x1bOC")) {
				events.push({ name: "right", ctrl: false, char: "" });
				i += 3;
				continue;
			}
			if (rest.startsWith("\x1b[D") || rest.startsWith("\x1bOD")) {
				events.push({ name: "left", ctrl: false, char: "" });
				i += 3;
				continue;
			}
			if (rest.startsWith("\x1b[5~")) {
				events.push({ name: "pageup", ctrl: false, char: "" });
				i += 4;
				continue;
			}
			if (rest.startsWith("\x1b[6~")) {
				events.push({ name: "pagedown", ctrl: false, char: "" });
				i += 4;
				continue;
			}
			if (rest.startsWith("\x1b[H") || rest.startsWith("\x1bOH") || rest.startsWith("\x1b[1~")) {
				events.push({ name: "home", ctrl: false, char: "" });
				i += rest.startsWith("\x1b[1~") ? 4 : 3;
				continue;
			}
			if (rest.startsWith("\x1b[F") || rest.startsWith("\x1bOF") || rest.startsWith("\x1b[4~")) {
				events.push({ name: "end", ctrl: false, char: "" });
				i += rest.startsWith("\x1b[4~") ? 4 : 3;
				continue;
			}
			if (rest.startsWith("\x1b[3~")) {
				events.push({ name: "delete", ctrl: false, char: "" });
				i += 4;
				continue;
			}
			// Skip unrecognized CSI sequence cleanly
			const csi = /^\x1b\[[0-?]*[ -/]*[@-~]/.exec(rest);
			if (csi) {
				i += csi[0].length;
				continue;
			}
			events.push({ name: "escape", ctrl: false, char: "" });
			i += 1;
			continue;
		}

		const code = ch.charCodeAt(0);
		if (ch === "\r" || ch === "\n") {
			events.push({ name: "enter", ctrl: false, char: "" });
			i += 1;
			continue;
		}
		if (ch === "\t") {
			events.push({ name: "tab", ctrl: false, char: "" });
			i += 1;
			continue;
		}
		if (code === 0x7f || code === 0x08) {
			events.push({ name: "backspace", ctrl: false, char: "" });
			i += 1;
			continue;
		}
		if (code >= 1 && code <= 26) {
			const letter = String.fromCharCode(code + 96);
			events.push({ name: letter, ctrl: true, char: "" });
			i += 1;
			continue;
		}
		if (code < 0x20) {
			i += 1;
			continue;
		}
		const cp = str.codePointAt(i);
		const glyph = String.fromCodePoint(cp);
		events.push({ name: "char", ctrl: false, char: glyph });
		i += glyph.length;
	}

	return events;
}
