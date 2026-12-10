// (#178) What a bot's session gets in place of folders that hold every session's: T3's attachments and `request_secret` files, only
// its thread's; and of Claude's own folder, a copy of its own. Kept in `$KINBOT_HOME/bot-sessions`, which the wrapper hides and mounts
// the session's parts of (docs/design/ISOLATION.md):
//   threads/<thread id>/attachments, secrets   links to T3's files: the relay links the first, the gateway the second
//   claude/<Claude's name for the folder it starts in>/...   Claude's folders (`KEPT`), and its `.claude.json`
// The steps are shell for the wrapper (`renderWrapper`), each ending in `;`. They set `e` (Claude's name for the folder), `c` (that
// folder's part of `claude/`) and `V` (the thread's part of `threads/`), empty where there is none, and use the wrapper's `$w` and functions.
import { chmodSync, copyFileSync, linkSync, lstatSync, readdirSync, realpathSync, rmSync } from "node:fs";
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

type ClaudePaths = { dir: string; config: string };
/** What of Claude's a bot's session doesn't see, for the Access tab. */
export const claudeStatePaths = ({ dir, config }: ClaudePaths) => [
  ...[...EMPTY, ...KEPT, ...FRESH].map((name) => path.join(dir, name)),
  config,
];

const quote = (value: string) => `'${value.replaceAll("'", `'\\''`)}'`;
/** The relay, run for an answer: nothing of the session's, its stdin above all. */
const ask = ({ runtime, script }: T3Relay, words: string) =>
  `( cd / && exec timeout 5 env -i HOME=/nonexistent PATH=/usr/bin:/bin ${quote(runtime)} ${quote(script)} ${words} ) </dev/null 2>/dev/null`;

/**
 * `e`: the name Claude gives the folder a session starts in (every character but a letter or digit made `-`). Over 200 characters
 * Claude cuts it and adds a hash, which the relay works out (`claudeFolder`); without it there is no name, and the session keeps nothing.
 */
export const claudeFolderStep = (relay?: T3Relay) =>
  `e=$(printf %s "$w" | LC_ALL=C.UTF-8 sed 's/[^A-Za-z0-9]/-/g'); [ \${#e} -le 200 ] || ${relay ? `e=$(${ask(relay, '--folder "$w"')}) || e=` : "e="}; case "$e" in *[!A-Za-z0-9-]*) e= ;; esac;`;

/** `c` and `V`. A part that can't be made, or is a link, is as none: the session starts all the same. */
export const roomsStep = (dir: string) =>
  `B=${quote(dir)}; c=; V=; if room "$B"; then [ -n "$e" ] && room "$B/claude" && room "$B/claude/$e" && c=$B/claude/$e; ` +
  `case "\${T3CODE_THREAD_ID:-}" in "" | .* | *[!A-Za-z0-9%:._-]*) ;; *) room "$B/threads" && room "$B/threads/$T3CODE_THREAD_ID" && V=$B/threads/$T3CODE_THREAD_ID ;; esac; fi;`;

/** The thread's own view over a folder of T3's, which is empty for the session by then: files linked in the view later show up in it. */
export const threadViewStep = (dir: string, view: ThreadView) =>
  `[ -d ${quote(path.dirname(dir))} ] && { if [ -n "$V" ] && room "$V/${view}"; then set -- --ro-bind "$V/${view}" ${quote(dir)} "$@"; else set -- --dir ${quote(dir)} "$@"; fi; };`;

/**
 * Claude's own folder in a bot's session. `.credentials.json` stays (the bot runs signed in with it), and so do the settings, skills and
 * plugins, read-only. `.claude.json` is the bot's own copy, with the owner's sign-in and MCP servers put in it by the relay
 * (`seedClaudeConfig`): if that can't be done the owner's stays, or the session could start signed out.
 */
export const claudeStateStep = ({ dir, config }: ClaudePaths, relay?: T3Relay) =>
  `x=$(readlink -f -- ${quote(dir)}) && [ -d "$x" ] && { ` +
  `for n in ${[...KEPT, ...FRESH].join(" ")}; do mkdir -p -m 700 -- "$x/$n" 2>/dev/null; p=$(readlink -f -- "$x/$n") && [ -d "$p" ] && ! holds "$p" || continue; ` +
  `case "$n" in ${KEPT.join(" | ")}) [ -n "$c" ] && room "$c/$n" && { set -- --bind "$c/$n" "$p" "$@"; continue; } ;; esac; set -- --tmpfs "$p" "$@"; done; ` +
  `[ -e "$x/history.jsonl" ] || ( umask 077; : > "$x/history.jsonl" ) 2>/dev/null; ` +
  `for f in ${EMPTY.map((name) => `"$x/${name}"`).join(" ")}; do f=$(readlink -f -- "$f") && [ -f "$f" ] && set -- --dev-bind /dev/null "$f" "$@"; done; };` +
  (relay
    ? ` j=$(readlink -f -- ${quote(config)}) && [ -f "$j" ] && { if [ -n "$c" ] && [ ! -L "$c/claude.json" ] && ${ask(relay, '--seed "$j" "$c/claude.json" "$w"')} >/dev/null && [ -f "$c/claude.json" ]; then set -- --bind "$c/claude.json" "$j" "$@"; else echo "kinbot-claude: $j couldn't be kept from this session." >&2; fi; };`
    : "") +
  ` for f in ${quote(config)}.backup*; do [ -f "$f" ] && [ ! -L "$f" ] && set -- --dev-bind /dev/null "$f" "$@"; done;`;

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

/** Takes out of every thread's view the files T3 no longer has (a secret, after a day). A folder of T3's that isn't there is left out. */
export function sweepThreadViews(botSessions: string, sources: Record<ThreadView, string>): number {
  const names = (dir: string) => {
    try {
      return readdirSync(dir);
    } catch {
      return null;
    }
  };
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
