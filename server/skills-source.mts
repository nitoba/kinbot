// (#120) What the skills store accepts as a source, and the words the rest of it shares. Only GitHub repositories:
// the store pins every install to a commit of one, so a source it cannot pin (a local path, any other host, a Notion
// page) is refused before anything is fetched.

export type GithubSource = {
  owner: string;
  repo: string;
  /** `owner/repo`, what the `skills` package calls a GitHub shorthand. */
  repoId: string;
  /** The skill a link or `owner/repo@skill` names, when it names one. */
  skill: string | null;
};

const OWNER = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/;
const REPO = /^[A-Za-z0-9._-]{1,100}$/;
const SKILL = /^[a-z0-9][a-z0-9._-]{0,63}$/;
const SHA = /^[0-9a-f]{40}$/;

export const isCommitSha = (value: unknown): value is string => typeof value === "string" && SHA.test(value);
export const isSkillName = (value: unknown): value is string => typeof value === "string" && SKILL.test(value);

const refusal = (message: string) => Object.assign(new Error(message), { status: 400, code: "bad-source" });

/**
 * `owner/repo`, `owner/repo@skill`, `https://github.com/owner/repo`, `.../tree/<ref>/skills/<skill>` and `.git` links.
 * Anything else throws a 400 that says so in plain words.
 */
export function parseGithubSource(input: unknown): GithubSource {
  if (typeof input !== "string") throw refusal("Say which GitHub repository the skill is in.");
  const text = input.trim();
  if (!text || text.length > 300) throw refusal("Say which GitHub repository the skill is in.");
  let owner: string | undefined;
  let repo: string | undefined;
  let skill: string | null = null;
  if (/^https?:\/\//i.test(text)) {
    let url: URL;
    try {
      url = new URL(text);
    } catch {
      throw refusal("That doesn't look like a link.");
    }
    if (
      url.protocol !== "https:" ||
      !["github.com", "www.github.com"].includes(url.hostname.toLowerCase()) ||
      url.username ||
      url.password ||
      url.port
    ) {
      throw refusal("Only GitHub links work for now.");
    }
    const parts = url.pathname.split("/").filter(Boolean);
    [owner, repo] = parts;
    // A link to a folder of the repository: its last part names the skill (`/tree/main/skills/pdf`).
    if (parts[2] === "tree" || parts[2] === "blob") {
      const last = parts.at(-1);
      if (parts.length >= 6 && last && last !== "SKILL.md") skill = last;
      else if (parts.length >= 7 && last === "SKILL.md") skill = parts.at(-2) ?? null;
    }
  } else {
    if (/^[a-z][a-z0-9+.-]*:/i.test(text) || text.startsWith("/") || text.startsWith(".") || text.includes("\\")) {
      throw refusal("Only GitHub links work for now.");
    }
    const [path, at] = text.split("@");
    [owner, repo] = path.split("/");
    if (path.split("/").length !== 2) throw refusal("Use a GitHub link or owner/repo.");
    skill = at ?? null;
  }
  if (repo?.endsWith(".git")) repo = repo.slice(0, -4);
  if (!owner || !repo || !OWNER.test(owner) || !REPO.test(repo) || repo === "." || repo === "..") {
    throw refusal("That doesn't look like a GitHub repository.");
  }
  if (skill !== null && !SKILL.test(skill)) throw refusal("That skill's name isn't one Kinbot can use.");
  return { owner, repo, repoId: `${owner}/${repo}`, skill };
}

/** Repositories whose skills the store marks "Official": made by whoever makes the agent or the product. */
const OFFICIAL = new Set(["anthropics/skills", "openai/skills"]);
export const isOfficialSource = (repoId: string) => OFFICIAL.has(repoId.toLowerCase());
export const OFFICIAL_SOURCES = [...OFFICIAL];

/** The two folders Kinbot installs into, for every bot, so changing its model never loses a skill. */
export const SKILL_FOLDERS = [".claude/skills", ".agents/skills"] as const;
/** The agents the `skills` package is told to target for them (`codex` and `universal` both write `.agents/skills`). */
export const SKILL_AGENTS = ["claude-code", "codex"] as const;
export const SKILL_AGENT_ALLOWLIST = ["claude-code", "codex", "pi", "opencode", "universal"] as const;

const SCRIPT_EXTENSIONS = new Set([
  "py",
  "sh",
  "bash",
  "zsh",
  "fish",
  "js",
  "mjs",
  "cjs",
  "ts",
  "mts",
  "rb",
  "pl",
  "php",
  "ps1",
  "bat",
  "cmd",
  "lua",
  "r",
  "go",
  "rs",
  "tsx",
  "jsx",
  "awk",
  "command",
  "tcl",
  "swift",
  "vbs",
  "mk",
  "exe",
  "com",
  "msi",
  "dll",
  "so",
  "dylib",
  "jar",
  "class",
  "pyz",
  "pyc",
  "wasm",
]);
/** Files a program runs by their name alone. */
const RUN_BY_NAME = /^(?:gnu)?makefile$|^(?:justfile|rakefile|dockerfile)$/iu;
const LANGUAGES: Record<string, string> = {
  py: "Python",
  sh: "Shell",
  bash: "Shell",
  zsh: "Shell",
  fish: "Shell",
  js: "JavaScript",
  mjs: "JavaScript",
  cjs: "JavaScript",
  ts: "TypeScript",
  mts: "TypeScript",
  rb: "Ruby",
  pl: "Perl",
  php: "PHP",
  ps1: "PowerShell",
  bat: "Batch",
  cmd: "Batch",
  lua: "Lua",
  r: "R",
  go: "Go",
  rs: "Rust",
};

/** The files of a skill that a bot could run: anything under `scripts/`, or with an extension of a language it can start, or of a program already built. */
export function scriptFiles(files: readonly string[]): string[] {
  return files.filter((file) => {
    const name = file.split("/").pop() ?? file;
    const ext = name.includes(".") ? name.split(".").pop()!.toLowerCase() : "";
    return file.startsWith("scripts/")
      ? ext !== "md" && ext !== "txt" && ext !== "json"
      : SCRIPT_EXTENSIONS.has(ext) || RUN_BY_NAME.test(name);
  });
}

/** `Python` for scripts all in one language, `Python and Shell` for two, `mixed` for more. */
export function scriptLanguage(files: readonly string[]): string | null {
  const names = [
    ...new Set(files.map((file) => LANGUAGES[file.split(".").pop()?.toLowerCase() ?? ""]).filter(Boolean)),
  ];
  if (names.length === 0) return null;
  return names.length === 1 ? names[0] : names.length === 2 ? `${names[0]} and ${names[1]}` : "mixed languages";
}

/** A rough scan of a script for network use. The store words it as "looked for, found none", never as a guarantee. */
const NETWORK_PATTERN =
  /\b(?:(?:import|from) requests\b|requests\.(?:get|post|put|delete|request|Session)|urllib|httpx|aiohttp|http\.client|socket\.|curl\s|wget\s|fetch\(|XMLHttpRequest|axios|Invoke-WebRequest|net\/http)|https?:\/\/(?!localhost|127\.0\.0\.1)/i;
export const usesNetwork = (text: string) => NETWORK_PATTERN.test(text);

/** `owner/repo`, exactly: what a lock, a record or a request must hold before it names a repository. Anything else (a URL, an ssh address) is no source. */
export function repoIdOrNull(value: unknown): string | null {
  if (typeof value !== "string" || !/^[A-Za-z0-9][A-Za-z0-9-]{0,38}\/[A-Za-z0-9._-]{1,100}$/.test(value)) return null;
  try {
    return parseGithubSource(value).repoId === value ? value : null;
  } catch {
    return null;
  }
}

/**
 * The mirrors and short cache lifetimes the fixture and the tests set (KINBOT_SKILLS_GIT_BASE, the skills.sh addresses, the TTLs)
 * count only when KINBOT_SKILLS_FIXTURE=1 is there too: a real install never reads them, whatever its environment holds.
 */
export const fixtureEnv = (env: NodeJS.ProcessEnv, name: string): string | undefined =>
  env.KINBOT_SKILLS_FIXTURE === "1" ? env[name] || undefined : undefined;
