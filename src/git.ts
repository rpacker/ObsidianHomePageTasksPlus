/**
 * Reads recent activity from a local git repository, for the weekly review.
 *
 * Desktop only, like the Claude CLI call: it runs `git`. Nothing is written to
 * the repository; the three commands used are `log`, `rev-parse` and `status`.
 */

import {
	GIT_LOG_FORMAT,
	parseGitLog,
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
						"git cannot be run here. The weekly review's code section needs Obsidian desktop.",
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
