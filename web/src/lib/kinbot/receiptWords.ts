// The receipt's lines in words (shared/receipt.mts): what the bot did, whether it can go back, and which lines are never folded away.
// Every title, subject and name in it is an app's text: it goes in quotes, or beside the app's name, and is drawn as plain text.
import type { ReceiptLine, ReceiptWhen } from "../../../../shared/receipt.mts";
import type { MessageKey } from "../../../../shared/i18n/index.mts";
import { fmt, getLocale, t } from "../i18n";

export const clock = (at: string | number) => fmt.date(new Date(at), "time");

const DAY = 86_400_000;
const dayOf = (at: number) => new Date(at).setHours(0, 0, 0, 0);
/** "hoje às 10:43", "amanhã às 10:43", or the day and the time. */
export function whenText(at: string, now = Date.now()): string {
  const time = clock(at);
  const days = Math.round((dayOf(Date.parse(at)) - dayOf(now)) / DAY);
  if (days === 0) return t("appReceipt.today", { time });
  if (days === 1) return t("appReceipt.tomorrow", { time });
  return t("appReceipt.onDay", { day: fmt.date(new Date(at), "dayMonthLong"), time });
}

const dateOf = ({ at, allDay }: ReceiptWhen) => new Date(allDay ? `${at}T12:00:00` : at);
const valid = (when: ReceiptWhen | null | undefined): when is ReceiptWhen =>
  Boolean(when) && !Number.isNaN(dateOf(when!).getTime());
/** "qui, 8 de janeiro, 14:00" */
export function eventWhen(when: ReceiptWhen | null | undefined): string {
  if (!valid(when)) return "";
  const at = dateOf(when);
  const day = new Intl.DateTimeFormat(getLocale(), { weekday: "short", day: "numeric", month: "long" })
    .format(at)
    .replace(".", "");
  return when.allDay ? day : `${day}, ${fmt.date(at, "time")}`;
}

/** Each name or address in quotes of its own: a stranger's words, that could read as Kinbot's. */
const people = (names: readonly string[], more: number) => {
  const quoted = names.map((text) => t("appReceipt.quoted", { text }));
  return fmt.list(more > 0 ? [...quoted, t("appReceipt.mail.more", { count: more })] : quoted);
};

/** What was done, as the line's title. */
export function whatText({ what }: Pick<ReceiptLine, "what">): string {
  switch (what.kind) {
    case "event": {
      if (!what.title) return t(`appReceipt.event.${what.did}No`);
      const { title, start, before } = what;
      if (what.did === "changed" && valid(start) && valid(before?.start) && before!.title === title) {
        const [from, to] = [dateOf(before!.start!), dateOf(start)];
        // Another time of the same day is the whole of it; another day says itself below.
        if (!start.allDay && !before!.start!.allDay && dayOf(+from) === dayOf(+to) && +from !== +to)
          return t("appReceipt.event.changedTime", { title, from: fmt.date(from, "time"), to: fmt.date(to, "time") });
      }
      return t(`appReceipt.event.${what.did}`, { title });
    }
    case "mail-sent":
      return what.to.length
        ? t("appReceipt.mail.sent", { to: people(what.to, what.more) })
        : t("appReceipt.mail.sentNo");
    case "mail-draft":
      return t("appReceipt.mail.draft");
    case "mail-marked":
      return t(`appReceipt.mail.${what.did}`, { count: what.count });
    case "sheet":
      return what.rows === null ? t("appReceipt.sheetNo") : t("appReceipt.sheet", { count: what.rows });
    case "program":
      return t("appReceipt.program");
    case "hidden":
      return t(`appReceipt.hidden.${what.of}`);
    case "tool":
      return t("appReceipt.tool");
  }
}

/** Under it: the app, and what tells this one from another. */
export function detailText({ what, app }: Pick<ReceiptLine, "what" | "app">): string {
  if (what.kind === "program") return t("appReceipt.programWarn");
  const said =
    what.kind === "event"
      ? eventWhen(what.start)
      : (what.kind === "mail-sent" || what.kind === "mail-draft") && what.subject
        ? t("appReceipt.quoted", { text: what.subject })
        : what.kind === "mail-marked" && what.from.length
          ? t("appReceipt.mail.from", { who: people(what.from, Math.max(0, what.count - what.from.length)) })
          : "";
  return [app.name, said].filter(Boolean).join(" · ");
}

/** What the title says while it goes back, and once it is back. */
export function backText({ what }: Pick<ReceiptLine, "what">, step: "doing" | "done"): string {
  if (what.kind === "event" && what.title)
    return t(`appReceipt.${step}.${what.did}` as MessageKey, { title: what.before?.title || what.title });
  if (what.kind === "mail-marked") return t(`appReceipt.${step}.mail`, { count: what.count });
  return t(`appReceipt.${step}.other`);
}

/** "4 ações, sem pedir antes" */
export function countText(lines: readonly ReceiptLine[]): string {
  const programs = lines.filter(
    ({ what }) => what.kind === "program" || (what.kind === "hidden" && what.of === "program"),
  );
  return t("appReceipt.count", { actions: lines.length - programs.length, programs: programs.length });
}

/** Whether a line may wait behind "See all": only one that went well, and that can go back or be asked about. */
export const mayFold = (line: ReceiptLine) =>
  line.outcome === "done" &&
  line.way !== "none" &&
  !line.undo &&
  !line.asked &&
  line.what.kind !== "program" &&
  line.what.kind !== "hidden";

/** The lines shown before "See all" is pressed: the first `room`, and every one that must not be hidden. */
export function firstLines(lines: readonly ReceiptLine[], room: number): ReceiptLine[] {
  if (lines.length <= room) return [...lines];
  let left = room - lines.filter((line) => !mayFold(line)).length;
  const shown = lines.filter((line) => !mayFold(line) || left-- > 0);
  // One line behind a button takes the room it saves.
  return lines.length - shown.length === 0 ? [...lines] : shown;
}

/** Whether there is nothing left to press for: it went back, all that could, or it isn't there. */
const isOver = ({ undo }: ReceiptLine) =>
  undo?.state === "done" || undo?.state === "gone" || (undo?.state === "partial" && !undo.again);

/** Until when something here can still be undone, on the server's clock; null when nothing can, `over` when it could. */
export function untilOf(lines: readonly ReceiptLine[]): { at: string } | "over" | null {
  const open = lines.filter((line) => line.way === "undo" && line.outcome === "done" && line.mayUndo && !isOver(line));
  if (!open.length) return null;
  const left = open.filter((line) => !line.late).map((line) => line.until!);
  return left.length ? { at: left.toSorted()[0]! } : "over";
}

export type Placed = {
  id: string;
  startedAt?: string | null;
  requestedAt?: string | null;
  completedAt?: string | null;
};
/** How far T3's clock may be ahead of the gateway's: a turn may seem to begin after what it did first. */
const AHEAD_MS = 5_000;
const beganAt = (run: Placed) => Date.parse(run.startedAt ?? run.requestedAt ?? "");
/** The lines of each turn: a line is of the last turn that had begun when it was made, or of one that begins right after. */
export function linesByRun(lines: readonly ReceiptLine[], runs: readonly Placed[]): Map<string, ReceiptLine[]> {
  const began = runs
    .map((run) => ({ id: run.id, at: beganAt(run), end: Date.parse(run.completedAt ?? "") }))
    .filter(({ at }) => Number.isFinite(at))
    .toSorted((a, b) => a.at - b.at);
  const out = new Map<string, ReceiptLine[]>();
  for (const line of lines) {
    const at = Date.parse(line.at);
    const before = began.findLast((run) => run.at <= at);
    const next = began.find((run) => run.at > at && run.at <= at + AHEAD_MS);
    // Between the two it is the next one's, unless the one before was still going.
    const run = next && (!before || before.end < at) ? next : before;
    if (run) out.set(run.id, [...(out.get(run.id) ?? []), line]);
  }
  return out;
}

/** What none of the turns on screen shows, of the time the page has loaded: a turn that left nothing to put it under. */
export function linesLeft(
  lines: readonly ReceiptLine[],
  shown: ReadonlySet<ReceiptLine>,
  runs: readonly Placed[],
): ReceiptLine[] {
  const began = runs.map(beganAt).filter(Number.isFinite);
  const first = began.length ? Math.min(...began) : -Infinity;
  return lines.filter((line) => !shown.has(line) && !(Date.parse(line.at) + AHEAD_MS < first));
}

/** In a room, what a bot did after its last answer: its turn stopped before one. Not while it is at work: the answer may come. */
export function linesUnanswered(
  lines: readonly ReceiptLine[],
  replies: readonly { slug: string; at: string }[],
  busy: ReadonlySet<string>,
): ReceiptLine[] {
  return lines.filter(
    (line) => !busy.has(line.bot.slug) && !replies.some((one) => one.slug === line.bot.slug && one.at >= line.at),
  );
}

/** In a room, each bot's lines go under its first answer after them. */
export function linesOfReply(
  lines: readonly ReceiptLine[],
  reply: { slug: string; at: string },
  replies: readonly { slug: string; at: string }[],
): ReceiptLine[] {
  const before = replies
    .filter((one) => one.slug === reply.slug && one.at < reply.at)
    .reduce((last, one) => (one.at > last ? one.at : last), "");
  return lines.filter((line) => line.bot.slug === reply.slug && line.at <= reply.at && line.at > before);
}
