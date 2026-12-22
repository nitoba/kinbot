// What is above a bot's folder is read-only in every session of a bot, the owner's conversations too (docs/design/ISOLATION.md, "O que fica
// acima da pasta de um bot"). Claude reads instructions, settings and MCP servers from every folder above the one it starts in, and git and
// the package managers look up the same way: a `CLAUDE.md` a bot wrote in KINBOT_HOME was obeyed by every other bot, and an `.mcp.json`
// there named like one of the gateway's servers ran outside the sandbox.
//
// The folders are held whole, whatever the name of the file: nothing can be made, changed or removed directly in one. What stays writable
// under them is put back by the wrapper, and only that:
//   - under a folder of Kinbot's or T3's (`whole`), what the wrapper mounts for the session by name (`isolation.mts`), and the worktrees of
//     the projects bots were made from in a session of one of those;
//   - under any other (`~/Documents/repos`, `~/.local/share`, above a project a bot was made from), the folders that were there when the
//     session started, but for the ones programs look for on the way up (`SEARCHED`).
// The home folder can't be held like that, since the caches and Claude's own state are in it: its files are, and `ABOVE_DIRS`. Nor can an
// account's folder of Claude's (`~/.claude`), where Claude saves its login by a rename: with a project under it, what is obeyed there is
// held by name (`accountHold`). Only that folder: one inside it is held whole.
// The rules for the file tools (`aboveRules`) say the names again, for a session whose mounts something undid.
import { existsSync, lstatSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";

/** What Claude, the other agents, git, the package managers and the tool version managers look for in the folders above. */
export const ABOVE_FILES = [
  "CLAUDE.md",
  "CLAUDE.local.md",
  "AGENTS.md",
  "AGENTS.override.md",
  "GEMINI.md",
  ".mcp.json",
  "opencode.json",
  "package.json",
  "pnpm-workspace.yaml",
  ".pnpmfile.cjs",
  ".pnp.cjs",
  ".pnp.loader.mjs",
  "bunfig.toml",
  ".npmrc",
  ".yarnrc",
  ".yarnrc.yml",
  ".env",
  ".envrc",
  ".mise.toml",
  "mise.toml",
  ".tool-versions",
  ".gitattributes",
  ".gitmodules",
  ".worktreeinclude",
  ".ripgreprc",
  "pyproject.toml",
  "uv.toml",
  "Cargo.toml",
  "go.work",
];
export const ABOVE_DIRS = [
  ".agents",
  ".codex",
  ".pi",
  ".kiro",
  ".gemini",
  ".opencode",
  ".cursor",
  ".vscode",
  ".git",
  ".hg",
  ".jj",
  ".husky",
  "node_modules",
];
/** The folders programs look for on the way up, which a session is never given back in a folder above. */
const SEARCHED = [
  ...ABOVE_DIRS,
  ".agent",
  ".amp",
  ".asdf",
  ".augment",
  ".bundle",
  ".bzr",
  ".cargo",
  ".claude",
  ".cline",
  ".clinerules",
  ".config",
  ".continue",
  ".devcontainer",
  ".devenv",
  ".direnv",
  ".factory",
  ".githooks",
  ".github",
  ".goose",
  ".helix",
  ".idea",
  ".junie",
  ".kilocode",
  ".mise",
  ".moon",
  ".mvn",
  ".nuget",
  ".nvim",
  ".paket",
  ".pijul",
  ".pixi",
  ".proto",
  ".qwen",
  ".roo",
  ".rtx",
  ".sl",
  ".svn",
  ".trae",
  ".venv",
  ".windsurf",
  ".yarn",
  ".zed",
];
/** Claude's own file in the home folder, which it writes all the time: the wrapper gives a bot's session a copy, and no tool writes it. */
const HOME_WRITTEN = ".claude.json*";

const within = (root: string, file: string) => file === root || file.startsWith(root + path.sep);
const quote = (value: string) => `'${value.replaceAll("'", `'\\''`)}'`;
/** An `.mcp.json` that starts nothing. */
const NO_SERVERS = '{"mcpServers":{}}';

/** `dir`: held. `whole`: all that is under it too, but for what the wrapper mounts by name. `account`: only what is obeyed in it (these). */
export type Above = { dir: string; whole: boolean; account?: { dirs: string[]; files: string[] } };
export type AboveTops = {
  home: string;
  /** Kinbot's data folder, and T3's worktrees. */
  own: string[];
  /** The other folders that hold a bot's: the bots' one, and each one a bot's project is in. */
  tops: string[];
  /** Claude's accounts (`~/.claude`), which Claude writes itself, and what in them it reads programs and instructions from. */
  claude: { accounts: string[]; dirs: string[]; files: string[] };
};

/** Kinbot's folders and T3's: nobody else keeps anything there. */
const ours = ({ own }: AboveTops, dir: string) =>
  own.some((one) => within(one, dir)) || own.slice(1).some((worktrees) => path.dirname(worktrees) === dir);

/** `tops` and what is above them, up to the home folder (or to the root, outside it), the outer ones first. */
export function foldersAbove(all: AboveTops): Above[] {
  const { home, own, tops, claude } = all;
  const found = new Set<string>();
  for (const top of [...own, ...tops])
    for (let dir = top; dir !== path.dirname(dir) && !within(dir, home); dir = path.dirname(dir)) found.add(dir);
  const whole = (dir: string) =>
    ours(all, dir) ||
    // In an account of Claude's: its programs and instructions, and nobody works beside a project there.
    [...claude.accounts, ...claude.dirs].some((one) => within(one, dir)) ||
    // Read-only in every bot's session, with a project in it or not (`homeHeld`).
    ABOVE_DIRS.some((name) => within(path.join(home, name), dir));
  return [...found]
    .toSorted((a, b) => a.split(path.sep).length - b.split(path.sep).length || a.localeCompare(b))
    .map((dir) => {
      if (!claude.accounts.includes(dir)) return { dir, whole: whole(dir) };
      const inIt = (file: string) => path.dirname(file) === dir;
      return { dir, whole: false, account: { dirs: claude.dirs.filter(inIt), files: claude.files.filter(inIt) } };
    });
}

// ---- the wrapper (`renderWrapper`), each step one line of shell that puts its flags in front of `$@` --------------------------

/** Every name in a folder, as `isolation.mts` lists them. */
const every = (dir: string) => `"${dir}"/* "${dir}"/.[!.]* "${dir}"/..?*`;
const DIR_NAMES = ABOVE_DIRS.join(" | ");
const SEARCHED_NAMES = SEARCHED.join(" | ");

/**
 * `above`: whether the folder $1 is held in this session: a bot's, or one in a project a bot was made from (`xj`) that doesn't hold it. One
 * the user can't write, or anybody can (`/tmp`), is left as it is. `readonly`: puts what the link $1 leads to in `xl`.
 */
export const aboveFunctions = `above() { [ -n "$k$q" ] && [ -d "$1" ] && [ -w "$1" ] && [ ! -k "$1" ] || return 1; [ -z "$xj" ] || [ -n "\${2:-}" ] || case "$1/" in "$xj"/*) return 1 ;; esac; }
leads() { xo=$(readlink -f -- "$1") && [ -e "$xo" ] && ! holds "$xo" && case "$xo" in *"$N"*) ;; *) xl=$xl--ro-bind$N$xo$N$xo$N ;; esac; }`;
/**
 * An `.mcp.json` in the folder `word` reads empty in a bot's session: none of Kinbot's is above a bot's folder, and T3 runs Claude in a way
 * that starts every server it finds in one. `project`: in one of a project too.
 */
const noServers = (word: string, project = false) =>
  `f=${word}/.mcp.json; [ -n "$k${project ? "$q" : ""}" ] && [ -f "$f" ] && f=$(readlink -f -- "$f") && set -- --dev-bind /dev/null "$f" "$@";`;
const splitInto = (list: string) => `set -f; IFS=$N; set -- ${list} "$@"; unset IFS; set +f;`;

/**
 * An account's folder with a project under it: writable, so Claude saves its login there, but for what a session under it reads or runs.
 * A mount needs something there to hold, so what Claude itself reads is made, empty, as in the account a session runs on (`accountsStep`);
 * of the rest, a name that isn't there yet is refused by the rules (`aboveGlobs`), as at the top of the home folder.
 */
const accountHold = (dir: string, { dirs, files }: { dirs: string[]; files: string[] }) => {
  const at = quote(dir);
  const made = [...dirs, path.join(dir, ".claude")].map(quote).join(" ");
  const all = [...dirs, ...files, ...[...ABOVE_FILES, ...SEARCHED].map((name) => path.join(dir, name))].map(quote);
  return (
    `for f in ${made}; do mkdir -m 700 -- "$f" 2>/dev/null; done; ( umask 077; set -C; printf "" > ${at}/CLAUDE.md; printf "" > ${at}/CLAUDE.local.md; echo '${NO_SERVERS}' > ${at}/.mcp.json ) 2>/dev/null; ` +
    `${noServers(at, true)} xe=; xl=; for f in ${all.join(" ")} ${at}/*.md; do case "$f" in *"$N"*) continue ;; esac; if [ -L "$f" ]; then leads "$f"; elif [ -e "$f" ]; then xe=$xe--ro-bind-try$N$f$N$f$N; fi; done; ` +
    `${splitInto("$xe $xl")} set -- --bind ${at} ${at} "$@";`
  );
};

/** Whether `dir` is one of these, or in one held whole: for a step that would bind it writable again. */
export const heldAbove = (all: readonly Above[], dir: string): string => {
  const outer = all.find((one) => one.whole && within(one.dir, dir));
  const by = outer ?? all.find((one) => one.dir === dir);
  return by ? `above ${quote(by.dir)}${by.whole ? " 1" : ""}` : "";
};
/** The same for a folder only the session knows (`word`): sets `s`. */
export const heldAboveStep = (all: readonly Above[], word: string) =>
  all
    .map(({ dir, whole }) =>
      whole
        ? `case ${word}/ in ${quote(dir)}/*) above ${quote(dir)} 1 && s=1 ;; esac;`
        : `[ ${word} = ${quote(dir)} ] && above ${quote(dir)} && s=1;`,
    )
    .join(" ");

/**
 * The folders above, after the home folder is put back and before what the wrapper mounts in them. `projects`: the ones bots were made
 * from; `worktrees`: the gateway's list, whose lines marked `mark` are theirs.
 */
export function aboveSteps(
  all: readonly Above[],
  { projects, worktrees, mark }: { projects: readonly string[]; worktrees: string; mark: string },
): string[] {
  const hold = ({ dir, whole, account }: Above) => {
    const at = quote(dir);
    const became = `[ -n "$k$q" ] && [ -L ${at} ] && fail ${quote(`${dir} became a link.`)};`;
    if (account) return `${became} above ${at} && { ${accountHold(dir, account)} }`;
    if (whole) return `${became} above ${at} 1 && { ${noServers(at, true)} set -- --ro-bind ${at} ${at} "$@"; }`;
    return (
      `${became} above ${at} && { ${noServers(at)} xd=${at}; xe=; xl=; for f in ${every("$xd")}; do case "\${f##*/}" in *"$N"*) continue ;; ${SEARCHED_NAMES}) xn=1 ;; *) xn= ;; esac; ` +
      `if [ -L "$f" ]; then { [ -n "$xn" ] || [ -f "$f" ]; } && leads "$f"; elif [ -z "$xn" ] && [ -d "$f" ]; then xe=$xe--bind-try$N$f$N$f$N; fi; done; ` +
      `${splitInto("$xe $xl")} set -- --ro-bind ${at} ${at} "$@"; }`
    );
  };
  // A project in a folder held whole, or whose own name has a dot, isn't among the ones put back.
  const hidden = (dir: string) =>
    all.some((one) => one.whole && within(one.dir, dir)) || /^(\.|node_modules$)/.test(path.basename(dir));
  const lines = [
    ...all.map((one) => ({ dir: one.dir, line: hold(one) })),
    ...projects.filter(hidden).map((dir) => ({
      dir,
      line: `[ -n "$q" ] && [ -d ${quote(dir)} ] && [ ! -L ${quote(dir)} ] && set -- --bind ${quote(dir)} ${quote(dir)} "$@"`,
    })),
  ].toSorted((a, b) => a.dir.split(path.sep).length - b.dir.split(path.sep).length);
  const wholes = all.filter(({ whole }) => whole).map(({ dir }) => `${quote(dir)}/?*/?*`);
  const trees = wholes.length
    ? [
        `if [ -n "$q" ]; then xe=; T=$(printf '\\t'); [ -f ${quote(worktrees)} ] && while IFS= read -r l || [ -n "$l" ]; do case "$l" in *"$T"${mark}) l=\${l%"$T"*}; [ -d "$l" ] && [ ! -L "$l" ] && xe=$xe--bind$N$l$N$l$N ;; esac; done < ${quote(worktrees)}; ` +
          // One the gateway hasn't listed yet: this session's own.
          `case "$xv" in ${wholes.join(" | ")}) case "$N$xe" in *"$N$xv$N"*) ;; *) xe=$xe--bind$N$xv$N$xv$N ;; esac ;; esac; ${splitInto("$xe")} fi`,
      ]
    : [];
  return [...lines.map(({ line }) => line), ...trees];
}

/** Whether a name at the top of the home folder (`$f`) is put back read-only: every file but Claude's, and the folders looked for. */
export const homeHeld = `case "\${f##*/}" in ${HOME_WRITTEN}) false ;; ${DIR_NAMES}) true ;; *) [ -f "$f" ] ;; esac`;
/**
 * The top of the home folder: what a link there leads to; and where the folder isn't emptied for the session (`HL`), its files too. In a
 * project's session, what `~/.claude` lends every session besides what is held in all of them. After every folder held in place.
 */
export const homeFilesStep = (home: string, claudeDir: string) =>
  `[ -n "$k$q" ] && xd=$(readlink -f -- ${quote(home)}) && { [ -z "$xj" ] || case "$xd/" in "$xj"/*) false ;; esac; } && { xe=; xl=; for f in ${every("$xd")}; do case "$f" in *"$N"*) continue ;; esac; ${homeHeld} || continue; if [ -L "$f" ]; then leads "$f"; elif [ -z "$HL" ] && [ -e "$f" ]; then xe=$xe--ro-bind-try$N$f$N$f$N; fi; done; ` +
  `[ -n "$q" ] && for f in ${["rules", "output-styles", "workflows", "settings.local.json"].map((name) => quote(path.join(claudeDir, name))).join(" ")} ${quote(claudeDir)}/*.md; do [ -e "$f" ] && leads "$f"; done; ` +
  `${noServers("$xd")} ${splitInto("$xe $xl")} }`;

// ---- the rules for the file tools --------------------------------------------------------------------------------------------

const names = (dir: string) => [
  ...ABOVE_FILES.map((name) => path.join(dir, name)),
  ...ABOVE_DIRS.map((name) => path.join(dir, name, "**")),
];

/** The paths no file tool writes above `botDir`, as globs for an `Edit` rule. `kept`: folders a session writes in, wherever they are. */
export function aboveGlobs(tops: AboveTops, botDir: string, kept: readonly string[]): string[] {
  const { home, own, claude } = tops;
  const dotted = (dir: string) =>
    [botDir, ...kept].some((one) => within(dir, one) && path.relative(dir, one).split(path.sep)[0]!.startsWith("."));
  const searched = (dir: string) =>
    SEARCHED.map((name) => path.join(dir, name))
      .filter((one) => ![botDir, ...kept].some((writes) => within(one, writes)))
      .map((one) => path.join(one, "**"));
  const held = foldersAbove(tops).filter(({ dir, whole, account }) => !account && (whole || !within(botDir, dir)));
  // Each project's folder in T3's worktrees is above them too.
  const inside = own.slice(1).map((dir) => ({ dir: path.join(dir, "*"), whole: true }));
  return [
    ...[...held, ...inside].flatMap(({ dir, whole }) => [
      ...names(dir),
      ...(whole && !dotted(dir) ? [path.join(dir, ".*")] : searched(dir)),
    ]),
    ...(within(botDir, home) ? [] : names(home)),
    // In every account, with a project under it or not.
    ...claude.accounts
      .filter((dir) => !within(botDir, dir))
      .flatMap((dir) => [
        ...[...ABOVE_FILES, "*.md", "*.json", "rules/**", "output-styles/**", "workflows/**"].map((name) =>
          path.join(dir, name),
        ),
        ...searched(dir),
      ]),
  ];
}

// ---- what is already there ---------------------------------------------------------------------------------------------------

/** `obeyed`: text every session under it reads as instructions. `runs`: it starts a program, or changes how one runs. */
export type FoundAbove = { file: string; does: "obeyed" | "runs" };
const OBEYED = [
  "CLAUDE.md",
  "CLAUDE.local.md",
  ".claude/CLAUDE.md",
  ".claude/rules",
  ".claude/skills",
  ".claude/agents",
  ".claude/commands",
];
const RUNS = [
  ".mcp.json",
  ".claude/settings.json",
  ".claude/settings.local.json",
  ".git",
  "node_modules",
  "package.json",
  "bunfig.toml",
  ".npmrc",
  ".envrc",
  ".mise.toml",
  "mise.toml",
  ".tool-versions",
];
const there = (file: string) => {
  try {
    const found = lstatSync(file);
    if (found.isDirectory()) return readdirSync(file).length > 0;
    // The one `accountHold` makes.
    if (path.basename(file) === ".mcp.json" && found.isFile() && readFileSync(file, "utf8").trim() === NO_SERVERS)
      return false;
    // Kinbot keeps an empty `bunfig.toml` in its folder, so nobody else makes one.
    if (path.basename(file) === "bunfig.toml" && found.isFile())
      return readFileSync(file, "utf8")
        .split("\n")
        .some((line) => line.trim() && !line.trim().startsWith("#"));
    return !found.isFile() || found.size > 0;
  } catch {
    return false;
  }
};
const look = (dir: string): FoundAbove[] => [
  ...OBEYED.map((name) => ({ file: path.join(dir, name), does: "obeyed" as const })),
  ...RUNS.map((name) => ({ file: path.join(dir, name), does: "runs" as const })),
];

const foundIn = (dirs: string[]) => dirs.flatMap(look).filter(({ file }) => there(file));

/**
 * The files a session of a bot reads or runs from above, which Kinbot never puts there. `planted`: in Kinbot's and T3's folders, where
 * nobody does. `yours`: in the home folder, or above a project, where they may be the owner's.
 */
export function findAbove(tops: AboveTops): { planted: FoundAbove[]; yours: FoundAbove[] } {
  const all = foldersAbove(tops);
  const projects = tops.own.slice(1).flatMap((dir) => {
    try {
      return readdirSync(dir, { withFileTypes: true })
        .filter((entry) => entry.isDirectory() && !existsSync(path.join(dir, entry.name, ".git")))
        .map((entry) => path.join(dir, entry.name));
    } catch {
      return [];
    }
  });
  // The owner's own Claude settings, which every session of theirs reads.
  const ofClaude = (file: string) =>
    tops.claude.accounts.some((dir) => file === path.join(dir, "CLAUDE.md")) ||
    [...tops.claude.dirs, ...tops.claude.files].includes(file);
  return {
    planted: foundIn([...all.filter(({ dir }) => ours(tops, dir)).map(({ dir }) => dir), ...projects]),
    yours: foundIn([...all.filter(({ dir }) => !ours(tops, dir)).map(({ dir }) => dir), tops.home]).filter(
      ({ file }) =>
        !ofClaude(file) &&
        (/\.(md|local\.md)$|\.mcp\.json$/.test(file) || file.includes(`${path.sep}.claude${path.sep}`)),
    ),
  };
}
