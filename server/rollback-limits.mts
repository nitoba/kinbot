// What `kinbot rollback` says before it goes back to a version from before the limits of "Acesso fino": that version knows nothing
// of them, so it lets every bot do what it did then. The files stay in the keys' folder, and hold again after the next update.
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

/** The part of a version that enforces a limit, the file that keeps it, and what is no longer held without it. */
const LIMITS = [
  {
    by: "tool-gate.mts",
    file: "tool-access.json",
    mark: "tool-access-made",
    says: "every bot can use every tool of its connected apps again, with no approval, whatever level you set",
  },
  {
    by: "vault-asks.mts",
    file: "vault-ask.json",
    mark: "vault-ask-made",
    says: "bots use every login they have without asking, those you set to ask included",
  },
] as const;

/**
 * The limits in use here that the version in `target` would ignore. A file that can't be read counts: it is holding calls now. So
 * does the note in `appDir` that something was limited: a bot made since may have no level written of its own.
 */
export function limitsIgnored(target: string, keysDir: string, appDir: string): string[] {
  return LIMITS.filter(({ by, file, mark }) => {
    if (existsSync(path.join(target, "server", by))) return false;
    return (
      existsSync(path.join(appDir, mark)) || (existsSync(path.join(keysDir, file)) && inUse(path.join(keysDir, file)))
    );
  }).map(({ says }) => says);
}

function inUse(file: string): boolean {
  try {
    const { settings, later, items } = JSON.parse(readFileSync(file, "utf8"));
    if (items) return Object.values(items as Record<string, { ask?: unknown }>).some((item) => item.ask === true);
    return Object.keys(settings).length > 0 || Object.keys(later ?? {}).length > 0;
  } catch {
    return true;
  }
}

/**
 * What a version from before the pauses would do with the ones there are: it never switches their routines on again, and sends none
 * of the messages that wait. Empty when `target` knows of them, or no bot is paused.
 */
export function pausesWarning(target: string, appDir: string): string {
  if (existsSync(path.join(target, "server", "bot-pause.mts"))) return "";
  try {
    const { bots, kept } = JSON.parse(readFileSync(path.join(appDir, "bot-pauses.json"), "utf8"));
    const held = Object.entries(bots as Record<string, { phase?: string; off?: unknown[] }>)
      .filter(([, one]) => one.phase === "paused" || one.off?.length)
      .map(([slug]) => slug);
    if (!held.length && !kept?.length) return "";
    return `Careful: ${[
      ...(held.length
        ? [
            `the routines of ${held.join(", ")} are off for a pause, and that version doesn't know to switch them on again: bring the bot back first`,
          ]
        : []),
      ...(kept?.length ? [`${kept.length} message(s) kept for a paused bot are only sent by this version`] : []),
    ].join("; and ")}.`;
  } catch {
    return "";
  }
}

/** The routines that have an end a version from before ends doesn't know: there they go on for ever. Empty when there are none. */
export function endsWarning(target: string, appDir: string): string {
  if (existsSync(path.join(target, "server", "routine-end.mts"))) return "";
  try {
    const { ends } = JSON.parse(readFileSync(path.join(appDir, "routine-ends.json"), "utf8"));
    const going = Object.values(ends as Record<string, { phase?: string }>).filter(
      ({ phase }) => phase === "on",
    ).length;
    return going
      ? `Careful: ${going === 1 ? "one routine has an end" : `${going} routines have an end`}, and that version doesn't know of it: there ${going === 1 ? "it runs" : "they run"} for ever. Pause or delete ${going === 1 ? "it" : "them"} by hand.`
      : "";
  } catch {
    return "";
  }
}

export const limitsWarning = (version: string, ignored: readonly string[]) =>
  `Careful: ${version} is from before the limits you set, and ignores them. While it runs, ${ignored.join("; and ")}. They are kept, and hold again when you update.`;

/**
 * (#423) What the conversations on a reserve model are left with in a version that knows nothing of it: they stay there, and the
 * money accepted for one paid by use isn't held; a message kept for later is never sent. Null when there is none, or the version has it.
 */
export function reserveLeft(target: string, appDir: string): string | null {
  if (existsSync(path.join(target, "server", "reserve.mts"))) return null;
  try {
    const { moves = {}, kept = {} } = JSON.parse(readFileSync(path.join(appDir, "reserve-state.json"), "utf8"));
    const count = Object.keys(moves).length;
    const waiting = Object.keys(kept).length;
    const said: string[] = [];
    if (count)
      said.push(
        `${count === 1 ? "1 conversation is" : `${count} conversations are`} on a reserve model and ${count === 1 ? "stays" : "stay"} on it: ${path.basename(target)} doesn't know to bring ${count === 1 ? "it" : "them"} back, nor to stop at the money you accepted. Turn the reserve model off and send a message in each first, or change the model there. Routines go back by themselves.`,
      );
    // T3's own "go on when the plan is back" was switched off for these, so nothing would ever send them.
    if (waiting)
      said.push(
        `${waiting === 1 ? "1 message is kept until an AI plan is back, and won't" : `${waiting} messages are kept until an AI plan is back, and won't`} be sent by ${path.basename(target)}: write ${waiting === 1 ? "it" : "them"} again there.`,
      );
    return said.join(" ") || null;
  } catch {
    return null; // never used, or not readable: nothing to say
  }
}
