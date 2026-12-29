// Git-aware project identity: every `git worktree` of one repository shares
// the main checkout's memory dir, matching Claude Code.
import { execFileSync } from "node:child_process";
import { basename, dirname, resolve } from "node:path";

const GIT_TIMEOUT_MS = 5_000;

/**
 * Resolve the main worktree root of the enclosing git repository, or `cwd`
 * unchanged when outside a repo, on bare repos/submodules, or if git fails.
 * Never throws.
 */
export function memoryRootFor(cwd) {
	const resolved = resolve(cwd);
	try {
		const commonDir = execFileSync(
			"git",
			["rev-parse", "--path-format=absolute", "--git-common-dir"],
			{
				cwd: resolved,
				encoding: "utf8",
				stdio: ["ignore", "pipe", "ignore"],
				timeout: GIT_TIMEOUT_MS,
			},
		).trim();
		return basename(commonDir) === ".git" ? dirname(commonDir) : resolved;
	} catch {
		return resolved;
	}
}
