// (#178) What a bot's session gets in place of folders that hold every session's: T3's attachments and `request_secret` files, only
// its thread's; and of Claude's own folder, a copy of its own. Kept in `$KINBOT_HOME/bot-sessions`, which the wrapper hides and mounts
// the session's parts of (docs/design/ISOLATION.md):
//   threads/<thread id>/attachments, secrets   links to T3's files: the relay links the first, the gateway the second
//                       plans, tmp             the plans Claude wrote in it; a link to its temporary files (`tempStep`)
//   claude/<Claude's name for the folder it starts in>.<which folder that is>/...   Claude's folders (`KEPT`), and its `.claude.json`; another account's
//                                              (`accountsStep`) in `at<its folder's name>/`; `.of` names the folder
// The steps are shell for the wrapper (`renderWrapper`), each ending in `;`. They set `e` (Claude's name for the folder), `c` (that
// folder's part of `claude/`) and `V` (the thread's part of `threads/`), empty where there is none, and use the wrapper's `$w` and functions.
import {
  chmodSync,
  copyFileSync,
  existsSync,
  linkSync,
  lstatSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
} from "node:fs";
import path from "node:path";
import type { T3Relay } from "./isolation.mts";

export const BOT_SESSIONS_DIR = "bot-sessions";
export type ThreadView = "attachments" | "secrets";

/** Claude's folders whose content a bot's next session in the same folder needs: kept for it, apart from everyone's. */
const KEPT = [
  "file-history", // what a file was before each edit, to rewind
  "todos",
  "tasks",
  "teams",
  "plans",
  "jobs",
  "session-env",
  "paste-cache",
  "uploads",
  "agent-memory",
  "scheduled-tasks",
];
/** The ones of those that only the same conversation needs, and no `Read` rule can guard: a file under one couldn't be written either. */
const KEPT_BY_THREAD = ["plans"];
/** Folders a session fills for itself: empty in each. `sessions`, `daemon` and `ide` hold keys that reach other running sessions. */
const FRESH = [
  "sessions",
  "daemon",
  "ide",
  "debug",
  "shell-snapshots",
  "backups", // copies of `.claude.json`
  "telemetry",
  "usage-data",
  "downloads",
  "feedback",
  "child-logs",
  "bridge-spawn",
  "spares",
];
/** Files that read as empty: what was typed in every session, and how much each was used. */
const EMPTY = ["history.jsonl", "stats-cache.json"];

/**
 * What Claude reads from an account's folder in every session on it, the owner's too: programs (`hooks`, `plugins`, `settings.json`) and
 * text it obeys. A bot's session has them read-only. bubblewrap needs something there to hold, so one that isn't there is made, empty.
 */
const LOCKED_DIRS = ["hooks", "skills", "agents", "commands", "plugins", "rules", "output-styles", "workflows"];
/** The rules that keep a bot's tools from writing them, in every account: also where one is a link, which no mount can hold. */
export const claudeLockedPaths = ({ dir, others }: ClaudePaths) => ({
  dirs: [dir, ...others].flatMap((one) => LOCKED_DIRS.map((name) => path.join(one, name))),
  files: [dir, ...others].flatMap((one) =>
    ["CLAUDE.md", "settings.json", "settings.local.json", "remote-settings.json"].map((name) => path.join(one, name)),
  ),
});

/**
 * What Claude keeps of conversations, in every account, for the rules on a bot's own tools: the wrapper leaves a session this bot's part of
 * it, which is every conversation of the bot's, the owner's among them. Claude itself reads and writes these outside its sandbox, so
 * resuming, `/compact` and undoing an edit go on. Checked with Claude Code 2.1.346 (docs/design/ISOLATION.md):
 *   `hidden`  no command reads them
 *   `unread`  nor do Read, Grep, Glob and a file named with `@`. Not all of `projects`: `tool-results` in it holds an output too long
 *             for the conversation, which Claude has the bot read; no rule stops a list of those folders (`@folder/`) and leaves that
 *             (`prompt-words.mts` stops other people's `@`). Nor `plans`: a file under a `Read` rule can't be written, and plan mode
 *             writes there. Each conversation has its own instead (`KEPT_BY_THREAD`).
 *   `unwritten`  nor written: a line put in a transcript is read back as what was said.
 */
export function claudeConversationRules({ dir, others }: ClaudePaths, realPath: (file: string) => string) {
  /** The folder in every account, also by where a link leads. */
  const at = (name: string) =>
    [dir, ...others].map((one) => path.join(one, name)).flatMap((one) => [...new Set([one, realPath(one)])]);
  const projects = at("projects");
  return {
    hidden: [...projects, ...KEPT.flatMap(at)],
    unread: [
      ...projects.flatMap((one) =>
        ["*.jsonl*", "memory/**", "session-memory/**"].map((inside) => `${one}/**/${inside}`),
      ),
      ...KEPT.filter((name) => !KEPT_BY_THREAD.includes(name)).flatMap((name) => at(name).map((one) => `${one}/**`)),
    ],
    unwritten: projects.map((one) => `${one}/**`),
  };
}

/** What an account's folder lends a session that runs on another one, whose own may link here. The rest of it is not there. */
const LENT = [
  "settings.local.json",
  "keybindings.json",
  "skills",
  "plugins",
  "agents",
  "commands",
  "hooks",
  "output-styles",
  "rules",
  "local", // an older way to install Claude itself
];

/** `dir`: Claude's own folder, `~/.claude`. `config`: `~/.claude.json`. `others`: other accounts' folders, which T3 was told of or `~/.claude?*`. */
export type ClaudePaths = { dir: string; config: string; others: string[] };
/** What of Claude's a bot's session doesn't see, for the Access tab. */
export const claudeStatePaths = ({ dir, config, others }: ClaudePaths) =>
  [
    ...[...EMPTY, ...KEPT, ...FRESH].map((name) => path.join(dir, name)),
    ...claudeFilePaths({ dir, config, others }).filter((file) => file !== path.join(dir, ".claude.json")),
    ...others.map((other) => path.join(other, "projects")),
  ].filter((file, at, all) => all.indexOf(file) === at);
/**
 * The files of that a bot's tools may not read, by their path (the `Read` rules and Claude's `denyRead`): Claude writes most of them by
 * renaming a new one over the old, and a rename outside the session undoes what is mounted on a file. The bot's own copy is among them.
 */
export const claudeFilePaths = ({ dir, config, others }: ClaudePaths) => [
  config,
  path.join(dir, ".claude.json"),
  ...EMPTY.map((name) => path.join(dir, name)),
  ...others.flatMap((other) => [".claude.json", ".credentials.json", ...EMPTY].map((name) => path.join(other, name))),
];
/** The ones among them that name programs Claude starts outside its sandbox (MCP servers): no tool writes them. */
export const claudeConfigPaths = ({ dir, config, others }: ClaudePaths) => [
  config,
  ...[dir, ...others].map((one) => path.join(one, ".claude.json")),
];

const ACCOUNT_MARKS = [".claude.json", ".credentials.json", "projects"];
/** The folders of Claude accounts besides `~/.claude`: `~/.claude?*`, and the ones in `told` (T3's instances). */
export function claudeAccounts(home: string, told: readonly string[] = []): string[] {
  const own = path.join(home, ".claude");
  const there = (names(home) ?? []).filter((name) => /^\.claude./.test(name)).map((name) => path.join(home, name));
  return [...new Set([...there, ...told.filter((dir) => path.isAbsolute(dir)).map((dir) => path.resolve(dir))])].filter(
    (dir) => dir !== own && !/[\r\n]/.test(dir) && ACCOUNT_MARKS.some((name) => existsSync(path.join(dir, name))),
  );
}

const quote = (value: string) => `'${value.replaceAll("'", `'\\''`)}'`;
/** The relay, run for an answer: nothing of the session's, its stdin above all. */
const ask = ({ runtime, script }: T3Relay, words: string, timeout = "timeout") =>
  `( cd / && exec ${timeout} 5 env -i HOME=/nonexistent PATH=/usr/bin:/bin ${quote(runtime)} ${quote(script)} ${words} ) </dev/null 2>/dev/null`;

/**
 * `e`: the name Claude gives the folder a session starts in (every character but a letter or digit made `-`). Over 200 characters
 * Claude cuts it and adds a hash, which the relay works out (`claudeFolder`); without it there is no name, and the session keeps nothing.
 */
export const claudeFolderStep = (relay?: T3Relay, timeout?: string) =>
  `e=$(printf %s "$w" | LC_ALL=C.UTF-8 sed 's/[^A-Za-z0-9]/-/g'); [ \${#e} -le 200 ] || ${relay ? `e=$( ${ask(relay, '--folder "$w"', timeout)} ) || e=` : "e="}; case "$e" in *[!A-Za-z0-9-]*) e= ;; esac;`;

/**
 * `c` and `V`. A part that can't be made, or is a link, is as none: the session starts all the same. `c`'s name ends in which folder it
 * is for (its number and when it was made, and its bot's), so a bot made anew where another was has nothing of that one's.
 */
export const roomsStep = (dir: string) =>
  `B=${quote(dir)}; c=; V=; if room "$B"; then i=$(stat -c %i.%W -- "$w" "\${o:-$w}" 2>/dev/null | tr -c '0-9.\\n' - | tr '\\n' _); ` +
  `[ -n "$e" ] && room "$B/claude" && room "$B/claude/$e.$i" && c=$B/claude/$e.$i && [ ! -L "$c/.of" ] && printf %s "$w" 2>/dev/null > "$c/.of"; ` +
  `case "\${T3CODE_THREAD_ID:-}" in "" | .* | *[!A-Za-z0-9%:._-]*) ;; *) room "$B/threads" && room "$B/threads/$T3CODE_THREAD_ID" && V=$B/threads/$T3CODE_THREAD_ID ;; esac; fi;`;

/** The thread's own view over a folder of T3's, which is empty for the session by then: files linked in the view later show up in it. */
export const threadViewStep = (dir: string, view: ThreadView) =>
  `[ -d ${quote(path.dirname(dir))} ] && { if [ -n "$V" ] && room "$V/${view}"; then set -- --ro-bind "$V/${view}" ${quote(dir)} "$@"; else set -- --dir ${quote(dir)} "$@"; fi; };`;

const empty = (word: string) => `f=$(readlink -f -- ${word}) && [ -f "$f" ] && set -- --dev-bind /dev/null "$f" "$@"`;
const copies = (word: string) =>
  `for f in ${word}.*; do [ -f "$f" ] && [ ! -L "$f" ] || continue; case "$f" in *.tmp.*) [ -n "$(find "$f" -prune -mmin +1 2>/dev/null)" ] || continue ;; esac; set -- --dev-bind /dev/null "$f" "$@"; done`;

/**
 * Claude's accounts in a bot's session (#178). `L`: their folders (`~/.claude`, the one T3 gives in `CLAUDE_CONFIG_DIR`, `~/.claude?*` and
 * `others`). `O`: the ones this session runs on. Usually T3's, or `~/.claude`; but where the Claude T3 runs is the owner's own script
 * (`Z`), the ones it names, since only it knows; one that chooses in a way this can't read leaves every account's sign-in there, or the
 * session might start signed out.
 *
 * An account the session runs on keeps its `.credentials.json` (renewed by any session, so never a copy), and its settings, skills and
 * plugins, read-only (`LOCKED_DIRS`), also the ones it doesn't have yet. Its `.claude.json` is the bot's own copy, with the owner's sign-in and MCP servers put in it by the relay
 * (`seedClaudeConfig`). For `~/.claude` that copy is `~/.claude/.claude.json`, where `CLAUDE_CONFIG_DIR` makes Claude look and the owner's
 * Claude, which keeps its own in the home folder, never writes: nothing undoes the mount. With a script of the owner's it isn't
 * copied: a script may write that file, which a mount would stop, and the session with it.
 *
 * Any other account's folder is not there, but for what the session's own may link to in `~/.claude` (`LENT`).
 */
/** `botSettings`: the shell word for the settings the session reads as the user's. */
export const accountsStep = ({ dir, config, others }: ClaudePaths, botSettings: string, relay?: T3Relay) => {
  const seed = (words: string) => (relay ? `${ask(relay, words)} >/dev/null` : "false");
  const named = `case "$s" in *[!A-Za-z0-9._-]"\${a##*/}"[!A-Za-z0-9._-]*) O=$O$a$N ;; esac`;
  return [
    `C=; case "\${CLAUDE_CONFIG_DIR:-}" in /*) C=$(readlink -f -- "$CLAUDE_CONFIG_DIR") || C= ;; esac; M=$(readlink -f -- ${quote(dir)}) || M=; L=; O=; Z=; s=;`,
    `for a in "$M" "$C" "$HOME"/.claude?* ${others.map(quote).join(" ")}; do a=$(readlink -f -- "$a") && [ -d "$a" ] || continue; case "$a" in *"$N"*) continue ;; esac; case "$N$L" in *"$N$a$N"*) continue ;; esac; `,
    `[ "$a" = "$M" ] || [ "$a" = "$C" ] || ${ACCOUNT_MARKS.map((name) => `[ -e "$a/${name}" ]`).join(" || ")} || continue; L=$L$a$N; done;`,
    `case "$(readlink -f -- "$CLAUDE")" in */@anthropic-ai/*) ;; *) [ "$(head -c 2 -- "$CLAUDE" 2>/dev/null | tr -d '\\000')" = "#!" ] && s=$N$(head -c 65536 -- "$CLAUDE" 2>/dev/null | tr -d '\\000')$N ;; esac;`,
    `[ -n "$s" ] && { set -f; IFS=$N; for a in $L; do [ "$a" = "$M" ] || ${named}; done; unset IFS; set +f; [ -n "$O" ] && Z=1 || case "$s" in *CLAUDE_CONFIG_DIR*) Z=1; O=$L; echo "kinbot-claude: $CLAUDE doesn't say which Claude account it uses, so the others stay reachable in this session." >&2 ;; esac; };`,
    `[ -n "$O" ] || O=\${C:-$M}$N;`,
    `set -f; IFS=$N; for a in $L; do unset IFS; set +f; g=$c; [ "$a" = "$M" ] || { g=; [ -n "$c" ] && r=$(printf %s "$a" | LC_ALL=C.UTF-8 sed 's/[^A-Za-z0-9]/-/g') && room "$c/at$r" && g=$c/at$r; };`,
    // Another account's.
    `case "$N$O" in *"$N$a$N"*) ;; *) holds "$a" || case "$N$CLAUDE$N$(readlink -f -- "$CLAUDE")" in *"$N$a"/*) ;; *) false ;; esac || { [ "$a" = "$M" ] && for f in ${LENT.map((name) => `"$a/${name}"`).join(" ")} "$a"/*.md; do [ -e "$f" ] && set -- --ro-bind "$f" "$f" "$@"; done; set -- --tmpfs "$a" "$@"; continue; }; ${empty('"$a/.credentials.json"')} ;; esac;`,
    // The session's own (or one that can't be hidden whole).
    `holds "$a" || { for n in ${LOCKED_DIRS.join(" ")}; do mkdir -m 700 -- "$a/$n" 2>/dev/null; done; ( umask 077; set -C; printf "" > "$a/CLAUDE.md"; echo "{}" > "$a/settings.json" ) 2>/dev/null; };`,
    `for n in ${LOCKED_DIRS.join(" ")} CLAUDE.md; do p=$(readlink -f -- "$a/$n") && [ -e "$p" ] && ! holds "$p" && set -- --ro-bind "$p" "$p" "$@"; done; for f in "$a"/*.md "$a/settings.local.json"; do [ "$f" != "$a/CLAUDE.md" ] && p=$(readlink -f -- "$f") && [ -f "$p" ] && ! holds "$p" && set -- --ro-bind "$p" "$p" "$@"; done; p=$(readlink -f -- "$a/settings.json") && [ -f "$p" ] && set -- --ro-bind ${botSettings} "$p" "$@";`,
    `p=$(readlink -f -- "$a/projects") && [ -d "$p" ] && ! holds "$p" && { if [ -n "$e" ] && mkdir -p -- "$p/$e" 2>/dev/null && [ -d "$p/$e" ] && [ ! -L "$p/$e" ]; then set -- --bind "$p/$e" "$p/$e" "$@"; fi; set -- --tmpfs "$p" "$@"; };`,
    `for n in ${[...KEPT, ...FRESH].join(" ")}; do mkdir -p -m 700 -- "$a/$n" 2>/dev/null; p=$(readlink -f -- "$a/$n") && [ -d "$p" ] && ! holds "$p" || continue; `,
    `case "$n" in ${KEPT_BY_THREAD.join(" | ")}) [ -n "$V" ] && room "$V/$n" && { set -- --bind "$V/$n" "$p" "$@"; continue; } ;; ${KEPT.filter((name) => !KEPT_BY_THREAD.includes(name)).join(" | ")}) [ -n "$g" ] && room "$g/$n" && { set -- --bind "$g/$n" "$p" "$@"; continue; } ;; esac; set -- --tmpfs "$p" "$@"; done;`,
    `[ -e "$a/history.jsonl" ] || ( umask 077; : > "$a/history.jsonl" ) 2>/dev/null; for f in ${EMPTY.map((name) => `"$a/${name}"`).join(" ")}; do ${empty('"$f"')}; done; ${copies('"$a/.claude.json"')};`,
    `case "$Z$N$O" in "$N$a$N") j=$(readlink -f -- ${quote(config)}) || j=; f=$a/.claude.json; l=$j; [ -n "$C" ] && { f=$(readlink -f -- "$f"); l=$f; }; [ -e "$f" ] || [ -n "$C" ] || ( umask 077; echo '{}' > "$f" ) 2>/dev/null;`,
    `[ -f "$l" ] && { if [ -n "$g" ] && [ ! -L "$g/claude.json" ] && [ -f "$f" ] && [ ! -L "$f" ] && ${seed('--seed "$l" "$g/claude.json" "$w"')} && [ -f "$g/claude.json" ]; then set -- --bind "$g/claude.json" "$f" "$@"; [ -n "$C" ] || set -- --setenv CLAUDE_CONFIG_DIR ${quote(dir)} "$@"; [ "$j" = "$f" ] || [ ! -f "$j" ] || set -- --dev-bind /dev/null "$j" "$@"; else echo "kinbot-claude: $l couldn't be kept from this session." >&2; fi; } ;; esac;`,
    `done; unset IFS; set +f;`,
    // A script that reads the owner's MCP servers from there finds them, and nothing else.
    `[ -n "$Z" ] && j=$(readlink -f -- ${quote(config)}) && [ -f "$j" ] && { if [ -n "$c" ] && [ ! -L "$c/servers.json" ] && ${seed('--servers "$j" "$c/servers.json"')} && [ -f "$c/servers.json" ]; then set -- --bind "$c/servers.json" "$j" "$@"; else echo "kinbot-claude: $j couldn't be kept from this session." >&2; fi; };`,
    `${copies(quote(config))};`,
  ].join(" ");
};

/**
 * What programs keep in a temporary folder, by user, for every session and terminal of that user: the output of Claude's background
 * commands and its scratch files, the sockets its sessions and daemon take messages on, and the ones T3 Code's and OpenCode's terminals
 * answer on, which type in a shell outside the sandbox.
 */
const PRIVATE_TEMP = [
  "claude-UID",
  "claude-host-UID",
  "cc-daemon-UID",
  "cc-socks",
  "cc-socks-UID",
  "t3code-UID",
  "opencode-pty-UID",
];
/** Files other sessions left for themselves at the top of it: what was pasted, sent and read there. */
const PRIVATE_TEMP_FILES = ["claude-paste-", "claude-upload-", "claude-pdf-"];
/** Whether `file` (a real path) in the temporary folder `root` is one a bot's session doesn't see (`tempStep`). */
export function privateTemp(file: string, root: string, uid = process.getuid?.() ?? 0): boolean {
  const [top = ""] = path.relative(realpathSync(root), file).split(path.sep);
  return (
    PRIVATE_TEMP.some((name) => name.replace("UID", String(uid)) === top) ||
    PRIVATE_TEMP_FILES.some((start) => top.startsWith(start))
  );
}

/** `si`: the conversation Claude opens, from the arguments T3 gives it (`$@`, before anything is put in front); empty when not said. */
export const sessionIdStep = `si=; sr=; sn=; for a in "$@"; do case "$sn" in id) si=$a ;; resume) sr=$a ;; esac; sn=; case "$a" in --session-id) sn=id ;; --session-id=*) si=\${a#*=} ;; --resume | -r) sn=resume ;; --resume=*) sr=\${a#*=} ;; esac; done; si=\${si:-$sr}; case "$si" in *[!0-9a-f-]*) si= ;; esac`;

/**
 * Those of `PRIVATE_TEMP` as empty folders of the session's own, in every temporary folder Claude may use (`tq`: the one it does) and the
 * user's runtime folder. A folder that isn't there is made first, or one made while the session runs would show. The conversation's own
 * part of Claude's is put back at the same path, so what it leaves there is still there when it goes on, and T3, outside, can show a
 * picture the bot made in it; `tmp` in the thread's view says which it is (`t3-tools-proxy.mts`). After `e` and `V`. Its own names start
 * with `t`, but for `tt`, `tb` and `td`. An unset variable is skipped: some `readlink` (Ubuntu's) take an empty path for the folder it is in. `tp`: closed to other users, where bubblewrap can (0.5 on); only this session sees them anyway.
 */
export const tempStep =
  `tp=; "$BWRAP" --die-with-parent --dev-bind / / --perms 0700 --tmpfs /tmp -- true >/dev/null 2>&1 && tp="--perms 0700"; tu=$(id -u); tq=$(readlink -f -- "\${CLAUDE_CODE_TMPDIR:-\${TMPDIR:-/tmp}}"); for tr in /tmp "\${TMPDIR:-}" "\${CLAUDE_CODE_TMPDIR:-}" "\${XDG_RUNTIME_DIR:-/run/user/$tu}"; do [ -n "$tr" ] && tr=$(readlink -f -- "$tr") && [ -d "$tr" ] && [ -w "$tr" ] || continue; ` +
  `tx=$(readlink -f -- "\${XDG_RUNTIME_DIR:-/run/user/$tu}"); for tn in ${PRIVATE_TEMP.map((name) => name.replace("UID", "$tu")).join(" ")}; do [ "$tr" = "$tx" ] && case "$tn" in cc-*) ;; *) continue ;; esac; mkdir -m 700 -- "$tr/$tn" 2>/dev/null; tf=$(readlink -f -- "$tr/$tn") && [ -d "$tf" ] && [ -O "$tf" ] && ! holds "$tf" || continue; ` +
  `[ "$tr/$tn" = "$tq/claude-$tu" ] && [ -n "$e" ] && [ -n "$si" ] && room "$tf/$e" && room "$tf/$e/$si" && { set -- --bind "$tf/$e/$si" "$tf/$e/$si" "$@"; [ -n "$V" ] && ln -sfn -- "$tf/$e/$si" "$V/tmp"; }; set -- $tp --tmpfs "$tf" "$@"; done; ` +
  `for tf in ${PRIVATE_TEMP_FILES.map((start) => `"$tr"/${start}*`).join(" ")}; do [ -O "$tf" ] && [ ! -L "$tf" ] || continue; if [ -d "$tf" ]; then set -- --tmpfs "$tf" "$@"; elif [ -f "$tf" ]; then set -- --dev-bind /dev/null "$tf" "$@"; fi; done; done;`;

const SECRET = /^[0-9a-f]{32}$/;
/** The names of `request_secret`'s files in what T3 answered. */
export const secretNames = (text: string) => [
  ...new Set([...text.matchAll(/[/\\]([0-9a-f]{32})(?![0-9a-f])/g)].map((found) => found[1]!)),
];

/** Puts one of `request_secret`'s files in the view of the thread it was asked in. `view` is the relay's word; it must be one of ours. */
export function linkSecret(botSessions: string, view: string, secretsDir: string, name: string): boolean {
  if (!SECRET.test(name) || path.dirname(view) !== path.join(botSessions, "threads")) return false;
  const from = path.join(secretsDir, name);
  const to = path.join(view, "secrets", name);
  try {
    if (!lstatSync(from).isFile() || realpathSync(path.dirname(to)) !== path.join(realpathSync(view), "secrets"))
      return false;
    try {
      linkSync(from, to);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "EEXIST") return true;
      copyFileSync(from, to);
      chmodSync(to, 0o600);
    }
    return true;
  } catch {
    return false;
  }
}

const names = (dir: string) => {
  try {
    return readdirSync(dir);
  } catch {
    return null;
  }
};

/** Takes out of every thread's view the files T3 no longer has (a secret, after a day). A folder of T3's that isn't there is left out. */
export function sweepThreadViews(botSessions: string, sources: Record<ThreadView, string>): number {
  const threads = path.join(botSessions, "threads");
  let removed = 0;
  for (const [view, source] of Object.entries(sources)) {
    const there = names(source);
    if (!there) continue;
    const held = new Set(there);
    for (const thread of names(threads) ?? [])
      for (const name of names(path.join(threads, thread, view)) ?? [])
        if (!held.has(name)) {
          rmSync(path.join(threads, thread, view, name), { force: true });
          removed++;
        }
  }
  return removed;
}

/** Takes out what Kinbot keeps for a folder that is gone, or is another by now, a month after its last session. Returns how many. */
export function sweepClaudeRooms(botSessions: string, now = Date.now()): number {
  const rooms = path.join(botSessions, "claude");
  let removed = 0;
  for (const name of names(rooms) ?? [])
    try {
      const mark = path.join(rooms, name, ".of");
      const folder = readFileSync(mark, "utf8");
      if (!path.isAbsolute(folder) || now - statSync(mark).mtimeMs < 30 * 86_400_000) continue;
      if (existsSync(folder) && name.split(".")[1] === String(statSync(folder).ino)) continue;
      rmSync(path.join(rooms, name), { recursive: true, force: true });
      removed++;
    } catch {}
  return removed;
}
