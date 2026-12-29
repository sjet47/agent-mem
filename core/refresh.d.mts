export declare const DEFAULT_REFRESH_MAX_CHARS: number;

export interface PresentIndex {
	readonly kind: "present";
	readonly mtimeNs: bigint;
	readonly size: number;
	readonly digest: string;
	readonly content: string;
}

export interface MissingIndex {
	readonly kind: "missing";
}

export type IndexSnapshot = PresentIndex | MissingIndex;

export interface UnstableIndex {
	readonly kind: "unstable";
}

export type IndexProbe = IndexSnapshot | UnstableIndex;

export interface IndexLineDiff {
	readonly added: readonly string[];
	readonly removed: readonly string[];
	readonly addedHidden: number;
	readonly removedHidden: number;
}

export interface MemoryRefreshInput {
	readonly indexPath: string;
	readonly previous: IndexSnapshot;
	readonly current: IndexSnapshot;
	readonly maxChars?: number;
}

export type IndexProbeFn = (indexPath: string, baseline?: IndexSnapshot) => IndexProbe;

export interface RefreshAnnouncement {
	readonly refreshId: string;
	readonly text: string;
	readonly next: IndexSnapshot;
}

export interface MemoryRefreshTrackerOptions {
	readonly indexPath: string;
	readonly baseline?: IndexSnapshot;
	readonly maxChars?: number;
	readonly probe?: IndexProbeFn;
}

export declare function baselineFromSnapshot(
	snapshot: string,
	stat?: { mtimeNs: bigint; size: number },
): PresentIndex;
export declare function indexDigest(content: string): string;
export declare function probeIndex(indexPath: string, baseline?: IndexSnapshot): IndexProbe;
export declare function sameIndex(left: IndexSnapshot, right: IndexSnapshot): boolean;
export declare function diffIndexLines(
	previous: string,
	next: string,
	maxLines?: number,
): IndexLineDiff;
export declare function escapeFrameBody(text: string): string;
export declare function buildMemoryRefresh(input: MemoryRefreshInput): string;

export declare class MemoryRefreshTracker {
	constructor(options: MemoryRefreshTrackerOptions);
	get baseline(): IndexSnapshot | undefined;
	get pending(): RefreshAnnouncement | undefined;
	beginTurn(): RefreshAnnouncement | undefined;
	endTurn(delivered: ReadonlySet<string>): void;
}

export declare function deliveredRefreshIds(
	messages: readonly unknown[],
	customType: string,
): Set<string>;
