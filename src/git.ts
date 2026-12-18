/**
 * Reads recent activity from a local git repository, for the weekly review.
 *
 * Desktop only, like the Claude CLI call: it runs `git`. Nothing is written to
 * the repository; the commands used are `log`, `rev-parse`, `status`,
 * `reflog show`, `merge-base` and `rev-list`, all of which only read.
 */

import {
	GIT_LOG_FORMAT,
	parseGitLog,
	type BranchState,
	type RepoActivity,
} from "./weeklyReview";

/** Runs `git` with these arguments and resolves with its stdout. */
export type GitRunner = (args: string[]) => Promise<string>;

interface ExecFileModule {
	execFile: (
		file: string,
		args: string[],
		options: Record<string, unknown>,
		callback: (err: Error | null, stdout: unknown, stderr: unknown) => void,
	) => void;
}

const processEnv = (): Record<string, string | undefined> =>
	(
		globalThis as unknown as {
			process?: { env?: Record<string, string | undefined> };
		}
	).process?.env ?? {};

/** Replace a leading `~` with the home folder. */
export function expandHome(path: string): string {
	const home = processEnv().HOME ?? "";
	const trimmed = path.trim();
	if (!home) return trimmed;
	return trimmed.replace(/^~(?=\/|$)/, home);
}

/** A runner backed by Node's `child_process`, as Obsidian desktop exposes it. */
export function obsidianGitRunner(): GitRunner {
	return (args) =>
		new Promise<string>((resolve, reject) => {
			let cp: ExecFileModule | null = null;
			try {
				const required = (
					globalThis as unknown as {
						require?: (id: string) => ExecFileModule;
					}
				).require;
				if (typeof required === "function") {
					cp = required("child_process");
				}
			} catch {
				// Reported below.
			}
			if (!cp) {
				reject(
					new Error(
						"git cannot be run here. The weekly review's commit list needs Obsidian desktop.",
					),
				);
				return;
			}

			try {
				cp.execFile(
					"git",
					args,
					{ timeout: 20_000, maxBuffer: 8 * 1024 * 1024 },
					(err, stdout, stderr) => {
						if (err) {
							const detail = String(stderr ?? "").trim() || err.message;
							reject(new Error(detail.slice(0, 300)));
						} else {
							resolve(String(stdout ?? ""));
						}
					},
				);
			} catch (err) {
				reject(err instanceof Error ? err : new Error(String(err)));
			}
		});
}

/**
 * Commits on any local or remote branch since `since` (an ISO day), plus the
 * branch checked out now and the number of uncommitted files.
 *
 * Never throws: a repository that cannot be read comes back with `error` set,
 * so one bad path does not lose the rest of the review.
 */
export async function collectRepoActivity(
	run: GitRunner,
	repoPath: string,
	since: string,
): Promise<RepoActivity> {
	const path = repoPath.trim();
	const activity: RepoActivity = {
		path,
		name: path.replace(/\/+$/, "").split("/").pop() || path,
		branch: null,
		uncommitted: 0,
		commits: [],
		error: null,
	};

	try {
		const log = await run([
			"-C",
			path,
			"log",
			"--branches",
			"--remotes",
			// A bare date would be read as "that day, at the current time".
			`--since=${since}T00:00:00`,
			"--date=short",
			`--pretty=format:${GIT_LOG_FORMAT}`,
		]);
		activity.commits = parseGitLog(log);
	} catch (err) {
		activity.error = err instanceof Error ? err.message : String(err);
		return activity;
	}

	try {
		const branch = (
			await run(["-C", path, "rev-parse", "--abbrev-ref", "HEAD"])
		).trim();
		activity.branch = branch && branch !== "HEAD" ? branch : null;
	} catch {
		// A repository with no commits yet has no HEAD to name.
	}

	try {
		const status = await run(["-C", path, "status", "--porcelain"]);
		activity.uncommitted = status.split("\n").filter((l) => l.trim()).length;
	} catch {
		// Leave the count at zero.
	}

	return activity;
}

/** Where finished work is merged to, in the order they are looked at. */
export const MERGE_TARGETS = ["develop", "main", "master"];

/**
 * What one repository says about a branch, or null when it has no such
 * branch.
 *
 * Merged means: commits were made on the branch, and its tip can be reached
 * from `develop`, `main` or `master`. The first half matters, because a
 * branch that was only just created points at a commit its parent already
 * has, and would pass for merged before any work is committed on it.
 */
async function branchStateIn(
	run: GitRunner,
	path: string,
	branch: string,
): Promise<BranchState | null> {
	// Null when git exits with an error, which is how it answers "no".
	const ask = async (...args: string[]): Promise<string | null> => {
		try {
			return (await run(["-C", path, ...args])).trim();
		} catch {
			return null;
		}
	};
	const commit = (ref: string): Promise<string | null> =>
		ask("rev-parse", "--verify", "--quiet", `${ref}^{commit}`);

	let ref = `refs/heads/${branch}`;
	let tip = await commit(ref);
	if (!tip) {
		ref = `refs/remotes/origin/${branch}`;
		tip = await commit(ref);
	}
	if (!tip) return null;

	const state: BranchState = { branch, merged: null, error: null };

	const moves = ((await ask("reflog", "show", "--format=%gs", ref)) ?? "")
		.split("\n")
		.filter((line) => line.trim());
	if (moves.length === 1 && /^branch: created from/i.test(moves[0])) {
		return state;
	}

	for (const target of MERGE_TARGETS) {
		if (target === branch) continue;
		const head = await commit(`refs/heads/${target}`);
		if (!head) continue;
		if ((await ask("merge-base", "--is-ancestor", tip, head)) === null) continue;

		// The first commit on the target's own line that has the branch in
		// it: the merge commit. After a fast-forward there is none, and the
		// branch's last commit is itself on that line.
		const first =
			(
				await ask(
					"rev-list",
					"--first-parent",
					"--reverse",
					"--ancestry-path",
					`${tip}..${head}`,
				)
			)?.split("\n")[0] ?? "";
		const at = first && (await commit(`${first}^1`)) !== tip ? first : tip;
		const day = await ask("log", "-1", "--date=short", "--format=%cd", at);
		if (day && (state.merged === null || day < state.merged)) {
			state.merged = day;
		}
	}
	return state;
}

/**
 * Whether each branch is merged, looking in each repository in turn.
 *
 * Never throws: a branch that cannot be checked comes back with `error` set,
 * and the review then goes by the task list for its ticket.
 */
export async function collectBranchStates(
	run: GitRunner,
	repoPaths: string[],
	branches: string[],
): Promise<BranchState[]> {
	const paths = repoPaths.map((path) => path.trim()).filter(Boolean);
	return Promise.all(
		branches.map(async (branch): Promise<BranchState> => {
			const unknown = (error: string): BranchState => ({
				branch,
				merged: null,
				error,
			});
			if (!/^[\w./-]+$/.test(branch) || branch.startsWith("-")) {
				return unknown("not a branch name");
			}
			if (paths.length === 0) return unknown("no code repository is set");
			try {
				for (const path of paths) {
					const state = await branchStateIn(run, path, branch);
					if (state) return state;
				}
			} catch (err) {
				return unknown(err instanceof Error ? err.message : String(err));
			}
			return unknown("no such branch in the review's repositories");
		}),
	);
}
