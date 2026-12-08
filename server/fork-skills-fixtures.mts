// fork (#120): a stand-in for GitHub for tests and the fixture gateway: bare-bones git repositories on disk, laid out as
// `<base>/<owner>/<repo>`, which the skills worker reads when KINBOT_SKILLS_GIT_BASE names `file://<base>`.
import { execFileSync } from "node:child_process";
import { mkdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import path from "node:path";

export type FixtureSkill = { files: Record<string, string>; links?: Record<string, string> };

const git = (cwd: string, ...args: string[]) =>
  execFileSync(
    "git",
    ["-c", "user.name=Kinbot test", "-c", "user.email=test@kinbot.invalid", "-c", "commit.gpgsign=false", ...args],
    {
      cwd,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      env: { PATH: process.env.PATH ?? "", HOME: cwd, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null" },
    },
  ).trim();

/** Writes (or rewrites) one repository with these skills under `skills/<name>/` and commits; returns the commit's SHA. */
export function commitRepo(
  base: string,
  repo: string,
  skills: Record<string, FixtureSkill>,
  message = "update",
): string {
  const dir = path.join(base, ...repo.split("/"));
  mkdirSync(dir, { recursive: true });
  try {
    git(dir, "rev-parse", "--git-dir");
  } catch {
    git(dir, "init", "-q", "-b", "main");
  }
  rmSync(path.join(dir, "skills"), { recursive: true, force: true });
  for (const [name, skill] of Object.entries(skills)) {
    for (const [file, text] of Object.entries(skill.files)) {
      const target = path.join(dir, "skills", name, ...file.split("/"));
      mkdirSync(path.dirname(target), { recursive: true });
      writeFileSync(target, text);
    }
    for (const [file, to] of Object.entries(skill.links ?? {})) symlinkSync(to, path.join(dir, "skills", name, file));
  }
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "--allow-empty", "-m", message);
  return git(dir, "rev-parse", "HEAD");
}

export const skillMd = (name: string, description: string, extra = "") =>
  `---\nname: ${name}\ndescription: ${JSON.stringify(description)}\n${extra}---\n\n# ${name}\n\nDo the thing.\n`;
