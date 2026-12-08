// fork (#120): the only file that calls the `skills` package (pinned in server/package.json), as a library, never its
// interactive CLI. It runs as its own process with the clean environment `fork-skills-runner.mts` gives it (a HOME of
// Kinbot's own, no GitHub token, no telemetry), so the owner's `gh`, git credentials and `~/.claude` are never in reach, and
// so a clone in flight can be killed.
//
// One request per process: a JSON line on stdin, `{ op, ... }`. A later stdin line `{"cancel":true}` aborts it.
// Out, one JSON object per line: `{type:"progress",...}`, `{type:"warning",...}`, then `{type:"result",value}` or
// `{type:"error",code,message}`.
import { execFile } from "node:child_process";
import { createInterface } from "node:readline";
import path from "node:path";
import { isSkillName, repoIdOrNull } from "./fork-skills-source.mts";
import { mkdir } from "node:fs/promises";

export type WorkerRequest =
  | { op: "search"; query: string; limit?: number; owner?: string }
  | { op: "head"; repo: string }
  | { op: "repo"; repo: string; sha: string }
  | { op: "stage"; repo: string; sha: string; skill: string; stageDir: string }
  | { op: "install"; repo: string; sha: string; skill: string; bots: { slug: string; cwd: string }[] };

export type WorkerEvent =
  | {
      type: "progress";
      step: "fetched" | "checked" | "copying" | "copied";
      slug?: string;
      commit?: string;
      files?: number;
    }
  | { type: "warning"; code: string; message: string }
  | { type: "result"; value: unknown }
  | { type: "error"; code: string; message: string };

/** What the `skills` package may write to: Claude Code's folder, and the one Codex, Pi and OpenCode read. */
const AGENTS = ["claude-code", "codex"];
const ALLOWED = ["claude-code", "codex", "pi", "opencode", "universal"];
const emit = (event: WorkerEvent) => process.stdout.write(`${JSON.stringify(event)}\n`);

/** The `owner/repo` shorthand, or a base for a mirror (a fixture's local repositories, `file:///...`) when one is given. */
function sourceFor(repo: string): string {
  // Only `owner/repo` of GitHub goes anywhere near the package: never a URL, an ssh address or a path.
  const id = repoIdOrNull(repo);
  if (!id)
    throw Object.assign(new Error("Only GitHub repositories (owner/repo) can be used."), {
      code: "SKILLS_BAD_REQUEST",
    });
  const base = process.env.KINBOT_SKILLS_GIT_BASE;
  return base ? `${base.replace(/\/$/, "")}/${id}` : id;
}

/** Checks a request before anything runs: its repository, its skill's name and where it writes. */
function check(request: WorkerRequest) {
  const bad = (message: string) => Object.assign(new Error(message), { code: "SKILLS_BAD_REQUEST" });
  if ("repo" in request) sourceFor(request.repo);
  if ("skill" in request && !isSkillName(request.skill)) throw bad("That skill's name isn't one Kinbot can use.");
  if (request.op === "search" && request.owner !== undefined && !/^[A-Za-z0-9][A-Za-z0-9-]{0,38}$/.test(request.owner))
    throw bad("That owner isn't one Kinbot can use.");
  if (request.op === "stage" && !path.isAbsolute(request.stageDir))
    throw bad("A skill is staged in a folder of Kinbot's own.");
  if (request.op === "install" && request.bots.some((bot) => !path.isAbsolute(bot.cwd)))
    throw bad("A skill is staged in a folder of Kinbot's own.");
}

function failure(error: unknown): { code: string; message: string } {
  const { code, message } = (error ?? {}) as { code?: unknown; message?: unknown };
  return {
    code: typeof code === "string" ? code : "SKILLS_FAILED",
    message: typeof message === "string" ? message : String(error),
  };
}

function lsRemoteHead(repo: string, signal: AbortSignal): Promise<string> {
  const url = process.env.KINBOT_SKILLS_GIT_BASE ? sourceFor(repo) : `https://github.com/${sourceFor(repo)}.git`;
  return new Promise((resolve, reject) => {
    execFile(
      "git",
      ["ls-remote", url, "HEAD"],
      { timeout: 30_000, signal, env: process.env, windowsHide: true },
      (error, stdout) => {
        if (error)
          return reject(
            Object.assign(new Error("Couldn't reach that GitHub repository."), {
              code: "SKILLS_GIT_CLONE_FAILED",
              cause: error,
            }),
          );
        const sha = /^([0-9a-f]{40})\s+HEAD/m.exec(stdout)?.[1];
        return sha
          ? resolve(sha)
          : reject(Object.assign(new Error("That repository has no commits."), { code: "SKILLS_GIT_CLONE_FAILED" }));
      },
    );
  });
}

const STRICT = {
  scope: "project",
  mode: "copy",
  telemetry: false,
  symlinks: "reject",
  duplicates: "error",
  config: { agents: { include: ALLOWED } },
} as const;

export async function handle(request: WorkerRequest, signal: AbortSignal): Promise<unknown> {
  // Imported here, not at the top: a test that only wants the protocol never loads the package.
  check(request);
  const skills = await import("skills");
  const onWarning = (warning: { code?: string; message?: string }) =>
    emit({ type: "warning", code: String(warning.code ?? "SKILLS_WARNING"), message: String(warning.message ?? "") });

  if (request.op === "search") {
    const found = await skills.searchSkills(request.query, {
      limit: request.limit ?? 20,
      owner: request.owner,
      signal,
      telemetry: false,
    } as never);
    return { skills: found.skills.map((hit) => ({ name: hit.name, source: hit.source, installs: hit.installs ?? 0 })) };
  }
  if (request.op === "head") return { sha: await lsRemoteHead(request.repo, signal) };
  // repo, stage and install fetch the repository at a commit. `ref` is always a full SHA, so the content is GitHub's at that
  // commit, never the skills.sh snapshot a call without a ref may use.
  if (request.op !== "repo" && request.op !== "stage" && request.op !== "install")
    throw Object.assign(new Error("Unknown request."), { code: "SKILLS_BAD_REQUEST" });
  if (!/^[0-9a-f]{40}$/.test(request.sha))
    throw Object.assign(new Error("A skill is only fetched at a full commit."), { code: "SKILLS_BAD_REQUEST" });
  emit({ type: "progress", step: "fetched" });
  const source = await skills.resolveSource(sourceFor(request.repo), {
    ref: request.sha,
    cwd: process.cwd(),
    signal,
    onWarning,
    config: STRICT.config,
  });
  try {
    if (request.op === "repo")
      return {
        commit: source.source.commit ?? null,
        skills: source.skills.map((skill) => ({ name: skill.name, description: skill.description })),
      };
    if (source.source.commit !== request.sha) {
      throw Object.assign(new Error("GitHub gave a different commit than the one asked for, so nothing was written."), {
        code: "SKILLS_COMMIT_MISMATCH",
      });
    }
    const found = source.skills.find((skill) => skill.name === request.skill);
    if (!found)
      throw Object.assign(new Error(`This repository has no skill called "${request.skill}".`), {
        code: "SKILLS_NO_MATCHING_SKILLS",
      });
    emit({ type: "progress", step: "fetched", commit: source.source.commit });
    const into =
      request.op === "stage"
        ? [{ slug: "", cwd: request.stageDir, agents: ["universal"] as string[] }]
        : request.bots.map((bot) => ({ ...bot, agents: AGENTS as string[] }));
    const results: unknown[] = [];
    for (const target of into) {
      signal.throwIfAborted();
      await mkdir(target.cwd, { recursive: true });
      const slug = target.slug || undefined;
      try {
        const result = await skills.installSkills(source, {
          ...STRICT,
          cwd: target.cwd,
          skills: [request.skill],
          agents: target.agents,
          signal,
          onWarning,
          onProgress: (event) => {
            if (event.type === "install:start") {
              emit({ type: "progress", step: "checked", slug });
              emit({ type: "progress", step: "copying", slug });
            }
            if (event.type === "install:done") emit({ type: "progress", step: "copied", slug });
          },
        });
        results.push({
          slug: target.slug,
          ok: result.failed.length === 0 && result.skipped.length === 0 && result.installed.length > 0,
          commit: source.source.commit,
          installed: result.installed.map((item) => item.path),
          failed: result.failed.map((item) => failure(item)),
        });
      } catch (error) {
        if (signal.aborted) throw error;
        results.push({
          slug: target.slug,
          ok: false,
          commit: source.source.commit,
          installed: [],
          failed: [failure(error)],
        });
      }
    }
    return {
      commit: source.source.commit,
      skill: { name: found.name, description: found.description, path: found.path ?? null },
      skills: source.skills.map((skill) => ({ name: skill.name, description: skill.description })),
      results,
    };
  } finally {
    await source.dispose();
  }
}

/** Runs the request on stdin and writes its events to stdout; resolves when the process should exit. */
export async function main(): Promise<void> {
  const lines = createInterface({ input: process.stdin });
  const controller = new AbortController();
  let started = false;
  const done = new Promise<void>((resolve) => {
    lines.on("line", (line) => {
      let message: unknown;
      try {
        message = JSON.parse(line);
      } catch {
        emit({ type: "error", code: "SKILLS_BAD_REQUEST", message: "Unreadable request." });
        return resolve();
      }
      if ((message as { cancel?: unknown })?.cancel === true)
        return controller.abort(Object.assign(new Error("Cancelled."), { name: "AbortError" }));
      if (started) return;
      started = true;
      handle(message as WorkerRequest, controller.signal)
        .then((value) => emit({ type: "result", value }))
        .catch((error) =>
          emit({
            type: "error",
            ...failure(
              controller.signal.aborted ? Object.assign(new Error("Cancelled."), { code: "CANCELLED" }) : error,
            ),
          }),
        )
        .finally(resolve);
    });
    lines.on("close", () => {
      if (!started) resolve();
    });
  });
  await done;
  lines.close();
}

if (process.argv[1] && path.basename(process.argv[1]) === "fork-skills-worker.mts") {
  main().then(
    () => process.exit(0),
    () => process.exit(1),
  );
}
