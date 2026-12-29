// Detecting and announcing MEMORY.md changes made while a session was idle.
// Shared across agy, pi, and dsh: stat fast-path + SHA-1 digest confirmation +
// bounded entry diff + truncated current index body + turn-window tracker.
import { createHash } from "node:crypto";
import { readFileSync, statSync } from "node:fs";

export const DEFAULT_REFRESH_MAX_CHARS = 16_000;
const MAX_DIFF_LINES = 20;
const MAX_DIFF_LINE_CHARS = 160;

/** Build a present baseline matching the snapshot already handed to the model. */
export function baselineFromSnapshot(snapshot, stat) {
	return {
		kind: "present",
		mtimeNs: stat?.mtimeNs ?? -1n,
		size: stat?.size ?? -1,
		digest: indexDigest(snapshot),
		content: snapshot,
	};
}

/** SHA-1 of the exact UTF-8 content, the identity compared across probes. */
export function indexDigest(content) {
	return createHash("sha1").update(content).digest("hex");
}

function isMissingError(error) {
	const code = error?.code;
	return code === "ENOENT" || code === "ENOTDIR";
}

/**
 * Observe `MEMORY.md` once.
 * Fast-paths when `baseline` matches `mtimeNs` and `size` (zero file read).
 * Returns `{ kind: "present", ... }`, `{ kind: "missing" }`, or `{ kind: "unstable" }`.
 */
export function probeIndex(indexPath, baseline) {
	let first;
	try {
		first = statSync(indexPath, { bigint: true });
	} catch (error) {
		return isMissingError(error) ? { kind: "missing" } : { kind: "unstable" };
	}
	if (!first.isFile()) return { kind: "unstable" };
	const size = Number(first.size);
	if (baseline?.kind === "present" && baseline.mtimeNs === first.mtimeNs && baseline.size === size) {
		return baseline;
	}
	let content;
	try {
		content = readFileSync(indexPath, "utf8");
	} catch (error) {
		return isMissingError(error) ? { kind: "missing" } : { kind: "unstable" };
	}
	let second;
	try {
		second = statSync(indexPath, { bigint: true });
	} catch {
		return { kind: "unstable" };
	}
	if (second.mtimeNs !== first.mtimeNs || Number(second.size) !== size) {
		return { kind: "unstable" };
	}
	return {
		kind: "present",
		mtimeNs: first.mtimeNs,
		size,
		digest: indexDigest(content),
		content,
	};
}

/** Whether two snapshots represent the same model-visible memory index. */
export function sameIndex(left, right) {
	if (left.kind === "missing" && right.kind === "missing") return true;
	if (left.kind === "present" && right.kind === "present") return left.digest === right.digest;
	return false;
}

function indexEntries(content) {
	const entries = [];
	for (const raw of content.split("\n")) {
		const line = raw.trim();
		if (line.startsWith("- [")) entries.push(line);
	}
	return entries;
}

function boundEntryLine(line) {
	return line.length <= MAX_DIFF_LINE_CHARS ? line : `${line.slice(0, MAX_DIFF_LINE_CHARS - 1)}…`;
}

/** Bounded diff of `- [Title](file.md) — hook` index lines. */
export function diffIndexLines(previous, next, maxLines = MAX_DIFF_LINES) {
	const before = indexEntries(previous);
	const after = indexEntries(next);
	const beforeSet = new Set(before);
	const afterSet = new Set(after);
	const added = after.filter((line) => !beforeSet.has(line));
	const removed = before.filter((line) => !afterSet.has(line));
	return {
		added: added.slice(0, maxLines).map(boundEntryLine),
		removed: removed.slice(0, maxLines).map(boundEntryLine),
		addedHidden: Math.max(0, added.length - maxLines),
		removedHidden: Math.max(0, removed.length - maxLines),
	};
}

/** Escape closing `</system-reminder>` tags so file content cannot break out of a frame. */
export function escapeFrameBody(text) {
	return text.split("</system-reminder>").join("<\\/system-reminder>");
}

function lineBlock(title, lines, hidden) {
	if (lines.length === 0) return [];
	const block = [title, ...lines];
	if (hidden > 0) block.push(`… and ${hidden} more`);
	return [...block, ""];
}

/** Build plain model-facing refresh text for one `MEMORY.md` transition. */
export function buildMemoryRefresh({ indexPath, previous, current, maxChars = DEFAULT_REFRESH_MAX_CHARS }) {
	const limit = Math.max(1, maxChars);
	const lines = [];

	if (current.kind === "missing") {
		lines.push(
			`Memory index removed: ${indexPath}`,
			"",
			"This file was deleted while this session was idle, so the snapshot in your system prompt is the last content it had. Read the memory directory if you need the current state; do not recreate the index unless the user asks.",
		);
		return lines.join("\n");
	}

	const created = previous.kind !== "present";
	if (created) {
		lines.push(
			`Memory index created: ${indexPath}`,
			"",
			"There was no memory index to follow before; there is one now. Use the content below.",
		);
	} else {
		lines.push(
			`Updated memory: ${indexPath}`,
			"",
			"This file changed while this session was idle, so any earlier copy is stale — including the Memory index snapshot in your system prompt. Use the content below instead.",
		);
		const diff = diffIndexLines(previous.content, current.content);
		lines.push("", ...lineBlock("Added index lines:", diff.added, diff.addedHidden));
		if (diff.added.length === 0 && diff.removed.length === 0) {
			lines.push("No index lines were added or removed; the wording changed in place.", "");
		} else {
			lines.push(...lineBlock("Removed index lines:", diff.removed, diff.removedHidden));
		}
	}

	const body = current.content;
	if (lines[lines.length - 1] !== "") lines.push("");
	if (body.trim() === "") {
		lines.push(`Current MEMORY.md at ${indexPath}:`, "", "(the index is empty)");
	} else if (body.length > limit) {
		lines.push(
			`Current MEMORY.md at ${indexPath}:`,
			"",
			body.slice(0, limit),
			"",
			`(index truncated at ${limit} characters; read ${indexPath} for the rest)`,
		);
	} else {
		lines.push(`Current MEMORY.md at ${indexPath}:`, "", body);
	}

	return lines.join("\n");
}

/**
 * In-process turn-window state machine: probe at turn start, adopt closing
 * baseline at turn end. Advances baseline only when delivery is confirmed.
 */
export class MemoryRefreshTracker {
	#baseline;
	#pending;
	#counter = 0;
	#indexPath;
	#maxChars;
	#probe;

	constructor(options) {
		this.#indexPath = options.indexPath;
		this.#baseline = options.baseline;
		this.#maxChars = Math.max(1, options.maxChars ?? DEFAULT_REFRESH_MAX_CHARS);
		this.#probe = options.probe ?? probeIndex;
	}

	get baseline() {
		return this.#baseline;
	}

	get pending() {
		return this.#pending;
	}

	beginTurn() {
		const probe = this.#probe(this.#indexPath, this.#baseline);
		if (probe.kind === "unstable") return undefined;
		const baseline = this.#baseline;
		if (baseline === undefined || sameIndex(baseline, probe)) {
			this.#baseline = probe;
			this.#pending = undefined;
			return undefined;
		}
		this.#counter += 1;
		this.#pending = {
			refreshId: `refresh-${this.#counter}`,
			text: buildMemoryRefresh({
				indexPath: this.#indexPath,
				previous: baseline,
				current: probe,
				maxChars: this.#maxChars,
			}),
			next: probe,
		};
		return this.#pending;
	}

	endTurn(delivered) {
		const pending = this.#pending;
		if (pending !== undefined) {
			this.#pending = undefined;
			if (!delivered.has(pending.refreshId)) return;
			this.#baseline = pending.next;
		}
		const probe = this.#probe(this.#indexPath, this.#baseline);
		if (probe.kind !== "unstable") this.#baseline = probe;
	}
}

/** Collect delivered refresh IDs from a run's custom messages. */
export function deliveredRefreshIds(messages, customType) {
	const ids = new Set();
	for (const message of messages) {
		if (typeof message !== "object" || message === null) continue;
		if (message.role !== "custom" || message.customType !== customType) continue;
		if (typeof message.details?.refreshId === "string") ids.add(message.details.refreshId);
	}
	return ids;
}
