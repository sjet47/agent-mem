export declare const AUTO_MEMORY_SLUG: "__auto__";
export declare const MEMORY_BUDGET_BYTES: number;
export declare const KNOWN_TYPES: readonly string[];

export interface RecentSessionHint {
	memoryDir: string;
	memoryRoot?: string;
	mtimeMs: number;
}

export interface ProjectSummary {
	slug: string;
	memoryDir: string;
	projectPath: string | null;
	label: string;
	displayPath: string;
	memoryCount: number;
	lastActiveMs: number;
	isCurrent: boolean;
}

export interface ListProjectsOptions {
	env?: NodeJS.ProcessEnv;
	home?: string;
	recentSessions?: RecentSessionHint[];
	activeCwd?: string;
}

export declare function resolveSlugToPath(slug: string, rootDir?: string): string | null;
export declare function formatProjectDisplay(
	projectPath: string | null,
	slug: string,
	home?: string,
): { label: string; displayPath: string };
export declare function listProjects(opts?: ListProjectsOptions): {
	projects: ProjectSummary[];
	defaultSlug: string | null;
};
export declare function resolveProjectBySlug(
	projectSlug: string | undefined,
	opts?: ListProjectsOptions,
): {
	project: ProjectSummary | null;
	projects: ProjectSummary[];
	defaultSlug: string | null;
};
export declare function listMemories(
	project: ProjectSummary | null,
	filter?: { query?: string; type?: string },
): {
	memories: Record<string, unknown>[];
	totalCount: number;
	typeCounts: Record<string, number>;
};
export declare function getMemory(
	project: ProjectSummary | null,
	filename: string,
): { memory: Record<string, unknown> } | { error: string };
export declare function deleteMemory(
	project: ProjectSummary | null,
	filename: string,
):
	| { deleted: true; filename: string; removedFile: boolean; removedIndexLines: number }
	| { deleted: false; error: string };
