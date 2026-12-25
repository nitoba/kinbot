// In a conversation people read or write, what the bot obeys later is read-only for its shell and file tools (docs/design/ISOLATION.md,
// "As instruções do bot nas conversas com pessoas"): someone who talks to a bot can't have it write what the owner's conversations then
// read. The bot saves through Kinbot's tools, which know whose turn it is. Which conversations are the owner's is the gateway's to say
// (`late-work.mts`, `forPeople`): the wrapper asks it when a session starts, and takes one nobody answers for as people's.
//
// A mount on a file is gone in every session once somebody outside renames a new one over it, so the gateway writes `AGENTS.md` in place
// (`written-over.mts`), the folders are held whole, and `CLAUDE.md` is a file that says `@AGENTS.md`: a link can't be held. What still
// replaces one of the files (an edit in the owner's own conversation, a `git checkout`) is caught by which files they are (`filesMark`),
// which the session's mark carries.
import { promises as fs, statSync } from "node:fs";
import path from "node:path";
import type { T3Relay } from "./isolation.mts";
import type { WhoseConversation } from "./late-work.mts";
import { replaceFile } from "./safe-write.mts";

/** The owner's conversations as the gateway last knew them, one a line, for when it doesn't answer; `EVERY` when nobody else has an account. */
export const OWNER_CONVERSATIONS_NAME = "kinbot-owner-conversations";
export const EVERY = "*";
/**
 * The list's first line, which is no conversation's. A list without it is started over: 0.14 and 0.15 put conversations of people in it.
 * The owner's come back as they are used. Those versions write the lines sorted, and this one comes after any conversation: a list one of
 * them wrote in since doesn't begin with it.
 */
const LIST = "~ 2";
/**
 * The bots whose memory is in two parts (`own-memory.mts`), by folder, one a line: what is in their `AGENTS.md` is what everybody may
 * know. Any other bot's is taken out of it for a conversation with people.
 */
export const APART_NAME = "kinbot-memory-apart";
/** Claude's user settings in the owner's own conversations with such a bot. `BOT` stands for its folder. */
export const OWN_SETTINGS_NAME = "kinbot-own-settings.json";
/** What proves to the gateway that a call comes from one conversation of the owner's: made by the wrapper, new for each session. */
export const CONVERSATION_KEY = "KINBOT_CONVERSATION";
/** Claude's user settings in such a session: only what tells the bot why a write was refused. `BOT` stands for its folder. */
export const PEOPLE_SETTINGS_NAME = "kinbot-people-settings.json";
const BOT = "@BOT@";
/** Held read-only. A folder first made where there is none, or the bot would make it. */
const FOLDERS = [".bot", "memory", ".agents"];
const FILES = ["AGENTS.md", "CLAUDE.md", "CLAUDE.local.md"];
/** Of another provider, which an owner may move the bot to: only where they are. */
const OTHERS = [".codex", ".pi", ".kiro"];
/** What programs put in `.bot`, and nobody's conversation reads as instructions. */
const OPEN = [".bot/tmp", ".bot/cache"];
/** Nothing in them: what the bot remembers, and where it was before. */
const EMPTY = ["memory", ".bot/routines", ".git"];
/** What the owner's conversation last said, for another computer (bot-placement.mts). */
const LAST_CONTEXT = ".bot/last-context.md";
/** The installs of these conversations: the owner's sessions have `.bot/tools/bin` first on their PATH, and Claude itself runs `git` from there. */
export const PEOPLE_DIR = ".bot/people";

const quote = (value: string) => `'${value.replaceAll("'", `'\\''`)}'`;

const REFUSED =
  "Kinbot keeps your instructions, memory/, .bot/ and .agents/ read-only in a conversation with people. " +
  "To remember something, use the memory_remember tool. To change your instructions, a skill, your name, job line or colour, use the self_change_* tools. " +
  "For a routine note, use routine_progress_save. If none of them does it, say that it can only be changed in a conversation of the owner. Do not look for another way.";

/** The settings file, for bots under `botsRoot`. The wrapper puts the bot's folder name where `BOT` is. */
export function peopleSettings(botsRoot: string): string {
  const at = (name: string) => path.join(botsRoot, BOT, name);
  const refuse = { type: "command", command: `echo ${quote(REFUSED)} >&2; exit 2` };
  const tools = ["Edit", "Write"];
  const failed = JSON.stringify({
    hookSpecificOutput: { hookEventName: "PostToolUseFailure", additionalContext: REFUSED },
  });
  return `${JSON.stringify(
    {
      // By path, so these also hold a file whose mount somebody's rename undid.
      sandbox: { filesystem: { denyWrite: FILES.map(at) } },
      hooks: {
        PreToolUse: tools.map((tool) => ({
          matcher: tool,
          hooks: [...FILES, ...FOLDERS.map((name) => `${name}/**`)].map((name) => ({
            ...refuse,
            if: `${tool}(/${at(name)})`,
          })),
        })),
        PostToolUseFailure: [
          {
            matcher: "Bash",
            hooks: [
              {
                type: "command",
                command: `i=$(cat); case "$i" in *ead-only\\ file\\ system* | *esource\\ busy*) case "$i" in *AGENTS.md* | *CLAUDE.* | *memory* | *.bot* | *.agents*) printf %s ${quote(failed)} ;; esac ;; esac; exit 0`,
              },
            ],
          },
        ],
      },
    },
    null,
    2,
  )}\n`;
}

/** The settings file of the owner's own conversations: `command` gives them the part of the memory only they hear. */
export const ownSettings = (botsRoot: string, command: (mcpFile: string) => string) =>
  `${JSON.stringify(
    {
      hooks: {
        // With no matcher: also when a conversation is resumed, cleared or compacted.
        SessionStart: [
          {
            hooks: [{ type: "command", command: command(path.join(botsRoot, BOT, ".mcp.json")), timeout: 12 }],
          },
        ],
      },
    },
    null,
    2,
  )}\n`;

/**
 * Asks the gateway whose the conversation is, while the wrapper goes on: `R` is set when it may be people's, `RJ` is the question, and
 * `RF` what the list says without an answer. No question where nobody else has an account. After `k`, `w` and `o`. `rs`: the bot's memory
 * is in two parts, and then `rk` is the conversation's key, which the gateway takes with the question and keeps if it is the owner's.
 */
export const whoseStep = (list: string, apart: string, relay?: T3Relay) =>
  `R=; RJ=; RF=1; rs=; rk=; if [ -n "$k" ]; then R=1; ` +
  `[ -n "$o" ] && [ -f ${quote(apart)} ] && while IFS= read -r l || [ -n "$l" ]; do [ "$l" = "$o" ] && rs=1; done < ${quote(apart)}; ` +
  `[ -n "$rs" ] && rk=$(head -c 32 /dev/urandom | od -An -v -tx1 | tr -d ' \\n'); ` +
  `case "\${T3CODE_THREAD_ID:-}" in "" | .* | *[!A-Za-z0-9%:._-]*) rt= ;; *) rt=$T3CODE_THREAD_ID ;; esac; ` +
  `[ -f ${quote(list)} ] && while IFS= read -r l || [ -n "$l" ]; do case "$l" in ${quote(EVERY)}) R= ;; "$rt") [ -n "$rt" ] && RF= ;; esac; done < ${quote(list)}; ` +
  (relay
    ? `[ -n "$R$rs" ] && [ -n "$rt" ] && { ( cd / && exec timeout 5 env -i HOME=/nonexistent PATH=/usr/bin:/bin ${quote(relay.runtime)} ${quote(relay.script)} --whose ${quote(relay.info)} "$w" "$rt" "$rk" ) </dev/null >/dev/null 2>&1 & RJ=$!; }; `
    : "") +
  `fi;`;

/**
 * Takes the answer into `R` (`relay`: 0 the owner's, 5 the owner's with only what is common and so no key, 3 people's), and says so when there was none and the list doesn't know. A
 * conversation with people has no key.
 */
export const whoseAnswer =
  `[ -n "$R$RJ" ] && { ra=; [ -n "$RJ" ] && { wait "$RJ"; ra=$?; }; case "$ra" in 0) R= ;; 5) R=; rk= ;; 3) R=1 ;; *) [ -z "$R" ] || R=$RF; ` +
  `[ -z "$R" ] || echo "kinbot-claude: Kinbot didn't say whose this conversation is, so the bot's instructions are read-only in it." >&2 ;; esac; }; [ -z "$R" ] || rk=;`;

/**
 * In the owner's own conversation with a bot whose memory is in two parts: the key, and the settings that ask for the owner's part. Any
 * other session of a bot has neither. After `whoseAnswer`, with `us` and `V` as in `holdInstructions`.
 */
export const ownStep = (settings: string) =>
  `[ -n "$k" ] && if [ -n "$rk" ]; then set -- --setenv ${CONVERSATION_KEY} "$rk" "$@"; rn=\${o##*/}; case "$rn" in "" | *[!A-Za-z0-9._-]*) ;; *) ` +
  `[ -n "$V" ] && [ -f ${quote(settings)} ] && sed "s/${BOT}/$rn/g" ${quote(settings)} 2>/dev/null > "$V/settings.json" && us=$V/settings.json ;; esac; else set -- --unsetenv ${CONVERSATION_KEY} "$@"; fi;`;

/** Made as the owner, but where only the bot's folder can be written: a link swapped in on the way makes nothing elsewhere. */
const PREPARE = [
  `for n in ${FOLDERS.join(" ")} ${PEOPLE_DIR} ${PEOPLE_DIR}/tools ${PEOPLE_DIR}/tools/bin; do [ ! -L "$n" ] || exit 1; [ -d "$n" ] || mkdir -m 700 -- "$n" || exit 1; done`,
  `set -C`,
  `[ -e AGENTS.md ] || [ -L AGENTS.md ] || printf "" > AGENTS.md`,
  `[ -e CLAUDE.local.md ] || [ -L CLAUDE.local.md ] || printf "" > CLAUDE.local.md`,
  // There before it is ever written, so the session has something to hide; as old as can be, so another computer's is still the newer.
  `[ -e ${LAST_CONTEXT} ] || [ -L ${LAST_CONTEXT} ] || { printf "" > ${LAST_CONTEXT} && touch -t 197001020000 ${LAST_CONTEXT}; }`,
  // Whole beside it, and then in its place: on a full disk what was there stays, never an empty file, which would be the owner's
  // instructions gone from every conversation. An empty one is as none.
  `c=; if [ -L CLAUDE.md ]; then case "$(readlink CLAUDE.md)" in AGENTS.md | ./AGENTS.md | "$PWD/AGENTS.md") c=1 ;; esac; elif [ ! -e CLAUDE.md ]; then c=1; elif [ -f CLAUDE.md ] && [ ! -s CLAUDE.md ]; then c=1; fi`,
  `t=.CLAUDE.md.$$.tmp; [ -z "$c" ] || { rm -f -- "$t"; ( umask 022; printf "@AGENTS.md\\n" > "$t" ) && [ "$(cat "$t")" = @AGENTS.md ] && sync "$t" && mv -f -- "$t" CLAUDE.md || { rm -f -- "$t"; exit 1; }; }`,
  `exit 0`,
].join("\n");

/** Which file one is: its number, and when it was made, since a number is given again to a new file. `stat`'s `%i-%.9W`. */
const fileMark = (file: string) => {
  try {
    const { ino, birthtimeNs } = statSync(file, { bigint: true });
    return `${ino}-${birthtimeNs / 1_000_000_000n}.${String(birthtimeNs % 1_000_000_000n).padStart(9, "0")}`;
  } catch {
    return "-";
  }
};
/** Which files a bot's instructions are now, as the wrapper writes the ones it holds in the session's mark (`holdInstructions`). */
export const filesMark = (dir: string) => FILES.map((name) => fileMark(path.join(dir, name))).join("_");
/**
 * Whether the files held are the ones there now. Where the disk or `stat` doesn't tell when a file was made, by the number alone; where it
 * tells only the second (Ubuntu's own `stat` takes no `.9`), by that.
 */
export function sameFiles(held: string, now: string): boolean {
  const [was, is] = [held.split("_"), now.split("_")];
  return (
    was.length === is.length &&
    was.every((mark, at) => {
      const [number, made = ""] = mark.split("-");
      if (!/^\d+$/.test(number!)) return false;
      if (/^[1-9]\d*\.\d{9}$/.test(made)) return mark === is[at];
      const [numberNow, madeNow = ""] = is[at]!.split("-");
      return number === numberNow && (!/^[1-9]\d*$/.test(made) || made === madeNow.split(".")[0]);
    })
  );
}

/**
 * The mounts, for the bot's folder (`o`) and the worktree the session starts in (`v`), which run first and so go over every other. `ri`: which
 * files are held, for the mark (`filesMark`): by the number alone where `stat` fails, `unknown` where nothing tells (never taken as held),
 * and `-` with no folder of the bot's to hold. What can't be held in the bot's folder stops the session. `us`: the settings Claude
 * reads as the user's, the bot's own copy in the conversation's part of `bot-sessions` (`V`). Its own names start with `r`.
 *
 * What the owner and the bot last said, kept for another computer to go on from (bot-placement.mts), reads as empty too.
 * `memory/`, the routines' notes and the history of the bot's folder (which has both, and `AGENTS.md`, as they were) are empty there: the
 * bot is told what it may say by `AGENTS.md` and by Kinbot's tools. While its memory isn't in two parts yet (`rs`), what it remembers is
 * taken out of `AGENTS.md` too, or the session doesn't start; and always out of a worktree's, which is as some old commit had it.
 */
export const holdInstructions = (settings: string) =>
  `ri=; if [ -n "$R" ]; then ri=-; [ -n "$o" ] && { "$BWRAP" --die-with-parent --ro-bind / / --bind "$o" "$o" --chdir "$o" --setenv PATH /usr/bin:/bin -- /bin/sh -c ${quote(PREPARE)} >/dev/null 2>&1; ` +
  `for rn in ${[...FOLDERS, ...FILES].join(" ")}; do [ -e "$o/$rn" ] && [ ! -L "$o/$rn" ] || fail "$o/$rn is a link, or can't be made, so it can't be kept read-only in a conversation with people. Make it a real file or folder."; done; ` +
  `[ -s "$o/CLAUDE.md" ] || fail "$o/CLAUDE.md is empty and couldn't be written, so the bot would start without its instructions. Is the disk full?"; ` +
  `ri=$(stat --printf=%i-%.9W_ -- ${FILES.map((name) => `"$o/${name}"`).join(" ")}) || ri=; ri=\${ri%_}; case "$ri" in "" | *[!0-9._-]*) ri=; for rn in ${FILES.join(" ")}; do rr=$(ls -di -- "$o/$rn" 2>/dev/null) || rr=; rr=\${rr#"\${rr%%[! ]*}"}; ri=\${ri:+\${ri}_}\${rr%% *}; done; case "$ri" in *[!0-9_]* | "" | _* | *_ | *__*) ri=unknown ;; esac ;; esac; }; ` +
  `rv=$v; [ "$rv" = "$o" ] && rv=; for rr in "$o" "$rv"; do [ -n "$rr" ] || continue; ` +
  `for rn in ${EMPTY.join(" ")}; do [ -d "$rr/$rn" ] && [ ! -L "\${rr}/\${rn%%/*}" ] && [ ! -L "$rr/$rn" ] && set -- --tmpfs "$rr/$rn" --remount-ro "$rr/$rn" "$@"; done; ` +
  `[ ! -L "$rr/.bot" ] && [ -f "$rr/${LAST_CONTEXT}" ] && [ ! -L "$rr/${LAST_CONTEXT}" ] && set -- --dev-bind /dev/null "$rr/${LAST_CONTEXT}" "$@"; ` +
  `{ [ -z "$rs" ] || [ "$rr" != "$o" ]; } && [ -f "$rr/AGENTS.md" ] && [ ! -L "$rr/AGENTS.md" ] && grep -q '^<memory>' "$rr/AGENTS.md" && { rn=AGENTS.md; [ "$rr" = "$o" ] || rn=worktree.md; ` +
  `[ -n "$V" ] && sed '/^<memory>/,/^<\\/memory>/d' "$rr/AGENTS.md" 2>/dev/null > "$V/$rn" && set -- --ro-bind "$V/$rn" "$rr/AGENTS.md" "$@" || fail "what the bot remembers couldn't be kept out of a conversation with people. Is the disk full?"; }; ` +
  `for rn in ${[...OPEN, PEOPLE_DIR].join(" ")}; do [ -d "$rr/$rn" ] && [ ! -L "$rr/.bot" ] && [ ! -L "$rr/$rn" ] && set -- --bind "$rr/$rn" "$rr/$rn" "$@"; done; ` +
  `for rn in ${[...FOLDERS, ...FILES, ...OTHERS].join(" ")}; do [ -e "$rr/$rn" ] && [ ! -L "$rr/$rn" ] && set -- --ro-bind "$rr/$rn" "$rr/$rn" "$@"; done; done; ` +
  `rn=\${o##*/}; case "$rn" in "" | *[!A-Za-z0-9._-]*) ;; *) [ -n "$V" ] && [ -f ${quote(settings)} ] && sed "s/${BOT}/$rn/g" ${quote(settings)} 2>/dev/null > "$V/settings.json" && us=$V/settings.json ;; esac; fi;`;

/** Keeps the list the wrapper falls back on. `alone`: nobody but the owner has an account here, so nothing is held back at all. */
export function createOwnerConversations(file: string, alone: () => boolean) {
  let writes: Promise<unknown> = Promise.resolve();
  /** `whose`: what was just said of some conversations; one that is unknown keeps what the list says. */
  function tell(whose: ReadonlyMap<string, WhoseConversation> = new Map()): Promise<void> {
    const run = writes.then(async () => {
      const text = await fs.readFile(file, "utf8").catch(() => "");
      const known = new Set(text.split("\n").filter((line) => line && line !== EVERY && line !== LIST));
      if (!text.startsWith(`${LIST}\n`)) known.clear();
      for (const [id, answer] of whose)
        if (answer === "people" || !/^[\w%:.-]+$/.test(id)) known.delete(id);
        else if (answer === "owner") known.add(id);
      const next = [LIST, ...(alone() ? [EVERY] : []), ...[...known].toSorted()].map((line) => `${line}\n`).join("");
      if (next === text) return;
      await fs.mkdir(path.dirname(file), { recursive: true });
      await replaceFile(file, next, 0o644);
    });
    writes = run.catch(() => {});
    return run;
  }
  return { tell };
}
