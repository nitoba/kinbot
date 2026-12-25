// The ways back Kinbot knows (docs/design/UNDO-RECEIPT.md): a short table of pairs, of Google Calendar and of Gmail, and nothing
// else. Each says what must be read before the change, what is kept to undo it, and how that is done and checked. Whatever isn't
// surely one of these has no way back here, and the bot may be asked to try instead.
//
// - Calendar, an event made: it is deleted. One deleted: it is put back (Google keeps it, cancelled). One changed: the fields the bot
//   changed get their values of before, and only when all of them are in `FIELDS`.
// - An event with guests has no way back: they were told, and undoing would tell them again. Nor has one that repeats. Both are looked
//   for in what was asked, in what the app answered and again when it is undone.
// - What isn't found isn't undone: the app may be connected to another account.
// - Gmail, labels (read, archived, in the trash): each message gets back exactly the labels it lost and loses the ones it got.
//
// The values are fixed when the line is written, never taken from who presses. Before anything is changed the thing is read again.
import type { ReceiptMail, ReceiptWhat, ReceiptWhen, UndoLeft } from "../shared/receipt.mts";
import { callHash } from "./call-approvals.mts";
import {
  calendarTool,
  eventOf,
  gmailTool,
  inputOf,
  labelWords,
  object,
  words,
  type Json,
  type SeenCall,
} from "./receipt-calls.mts";

/** One call to a tool of the app, for the account the change was made with. */
export type AppCall = { tool: string; path?: Json; query?: Json; body?: Json };
/**
 * `gone`: the app says there is no such thing in this account. `refused`: it surely didn't do it. `why`: Executor doesn't take what it
 * was given (`input`), or asked for more than the one yes there is (`approval`); neither goes better a second time.
 */
export type Called =
  { ok: true; value: unknown } | { ok: false; gone: boolean; refused: boolean; why?: "input" | "approval" };
/** Makes the calls together; throws when their answer can't be had. `writes`: they change something. */
export type Run = (calls: readonly AppCall[], options?: { writes?: boolean }) => Promise<Called[]>;

/** `old`: its version before the bot's change, when Gmail says it and was seen to give another one after it. */
type LabelMail = ReceiptMail & { id: string; old?: string; added: string[]; removed: string[] };
/** What is kept to undo a change; `mark`: a hash of whose account it was made in, when the app says. */
export type Back = { mark?: string } & (
  | {
      kind: "event-made";
      account: string | null;
      tool: string;
      calendarId: string;
      eventId: string;
      etag: string;
      print: string;
    }
  | {
      kind: "event-gone";
      account: string | null;
      tool: string;
      calendarId: string;
      eventId: string;
      old: string;
      /** When it had last been updated then. */
      updated: number;
      /** Its version once deleted. */
      etag: string;
      status: string;
    }
  | {
      kind: "event-changed";
      account: string | null;
      tool: string;
      calendarId: string;
      eventId: string;
      etag: string;
      print: string;
      /** Its version before the bot's change: a read that still says this one is of before it. */
      old: string;
      /** When it had last been updated then. */
      updated: number;
      /** The fields that changed: what they were, and what the bot left. */
      was: Json;
      left: Json;
    }
  | { kind: "labels"; account: string | null; tool: string; batch: boolean; mails: LabelMail[] }
);

/** What was there before a change. */
export type Before = { event: Json } | { mails: Mail[] };
/** `version`: Gmail's `historyId`, another one after each change. */
type Mail = ReceiptMail & { id: string; version?: string; thread?: string; labels: string[] };

/** How an undo went. `again`: pressing once more may do the rest. */
export type UndoEnd =
  | { state: "done" }
  | { state: "partial"; back: number; total: number; left: UndoLeft[]; again: boolean }
  | {
      state: "moved";
      movedAt: string | null;
      now: { title: string; start: ReceiptWhen | null };
      seen: string;
      overlap: boolean;
    }
  | { state: "gone" }
  | { state: "missing" }
  | { state: "wider"; why: "guests" | "repeats" }
  | { state: "failed" }
  | { state: "refused" | "approve" }
  | { state: "unknown" };

/** Waits a moment before a second look: what Google just took may not show at once. */
export type Later = () => Promise<void>;

/** Messages of one change that can be undone. */
export const MAX_MAILS = 100;
/** The most that is read of one app's account at once: Google refused 28 of 59 changes asked right after 59 reads. */
export const MAX_READS = 20;

// ---------- which tools ----------

const sibling = (tool: string, family: "calendarEvents" | "gmailUsers", name: string) =>
  tool.replace(new RegExp(`${family}[A-Z][A-Za-z]*$`), `${family}${name}`);
const LABELS = new Set([
  "MessagesModify",
  "MessagesBatchModify",
  "MessagesTrash",
  "MessagesUntrash",
  "ThreadsModify",
  "ThreadsTrash",
  "ThreadsUntrash",
]);
const MADE = new Set(["Insert", "QuickAdd"]);
const CHANGED = new Set(["Patch", "Update"]);
/** What was there is read before these: one deleted says no more whether it was only a "maybe". */
const READ_FIRST = new Set([...CHANGED, "Delete"]);

/** The tools the way back of this call needs: those it reads with, and those it changes with. Null when it has none. */
export function toolsBack(call: SeenCall): { reads: string[]; writes: string[] } | null {
  const event = calendarTool(call.tool);
  const of = (name: string) => sibling(call.tool, "calendarEvents", name);
  if (event && MADE.has(event)) return { reads: [of("Get")], writes: [of("Delete")] };
  if (event && (CHANGED.has(event) || event === "Delete")) return { reads: [of("Get")], writes: [of("Patch")] };
  const mail = gmailTool(call.tool);
  if (!mail || !LABELS.has(mail)) return null;
  const gmail = (name: string) => sibling(call.tool, "gmailUsers", name);
  return {
    reads: [gmail("MessagesGet"), ...(mail.startsWith("Threads") ? [gmail("ThreadsGet")] : [])],
    writes: [gmail("MessagesModify")],
  };
}
/** Whether that needs something read before the change. */
export const needsBefore = (call: SeenCall) =>
  READ_FIRST.has(calendarTool(call.tool) ?? "") || LABELS.has(gmailTool(call.tool) ?? "");

/** What a call changes, to tell two of one message that change the same thing. */
export function touches(call: SeenCall): string[] {
  const { path, body } = inputOf(call.input);
  return [path.eventId, path.id, ...(Array.isArray(body.ids) ? body.ids : [])]
    .filter((one): one is string => typeof one === "string")
    .map((one) => `${call.app}\n${one}`);
}

// ---------- events ----------

/** The fields that can be put back as they were. */
const FIELDS = ["summary", "location", "start", "end", "colorId", "transparency", "visibility"] as const;
/** What changes with every change, whatever it was. */
const PASSING = new Set(["etag", "updated", "sequence"]);

const said = (value: unknown) => (typeof value === "string" ? value : "");
/** A start or an end as one moment, however its zone is written. */
const moment = (value: unknown) => {
  if (!object(value)) return null;
  if (typeof value.date === "string") return value.date;
  const at = Date.parse(said(value.dateTime));
  return Number.isFinite(at) ? new Date(at).toISOString() : null;
};
/** The zone it is kept in, which counts by itself: the same moment in another one shows, and repeats, at another hour. */
const zone = (value: unknown) => (object(value) ? said(value.timeZone) : "");
/** What a field that isn't there says. Google leaves these out, and its tools take no `null`: it is how one is emptied again. */
const EMPTY: Json = { summary: "", location: "", transparency: "opaque", visibility: "default" };
const plain = (field: string, value: unknown) => value ?? EMPTY[field] ?? null;
const sameField = (field: string, a: unknown, b: unknown) =>
  field === "start" || field === "end"
    ? moment(a) === moment(b) && zone(a) === zone(b)
    : callHash(plain(field, a)) === callHash(plain(field, b));
const printOf = (event: Json) =>
  callHash(Object.fromEntries(Object.entries(event).filter(([key]) => !PASSING.has(key))));
const hasGuests = (event: Json) =>
  event.attendeesOmitted === true ||
  (Array.isArray(event.attendees) && event.attendees.some((guest) => !object(guest) || guest.self !== true));
const repeats = (event: Json) => event.recurrence !== undefined || event.recurringEventId !== undefined;
/**
 * A field as it is sent to be put back over what the bot left, with only what was there: nothing can be sent to take a key away. So a
 * whole day doesn't become a time again, nor the other way round, nor does a colour that wasn't there: undefined for those.
 */
function sent(field: string, was: unknown, left: unknown): unknown {
  if (field !== "start" && field !== "end") return plain(field, was) ?? undefined;
  if (!object(was) || !object(left)) return undefined;
  const keys = ["date", "dateTime", "timeZone"].filter((key) => typeof was[key] === "string");
  const stays = Object.keys(left).some((key) => typeof left[key] === "string" && !keys.includes(key));
  return stays || !keys.length ? undefined : Object.fromEntries(keys.map((key) => [key, was[key]]));
}

// ---------- mail ----------

const isMail = (value: unknown): value is Json & { id: string; labelIds?: unknown } =>
  object(value) && typeof value.id === "string";
function mailOf(value: unknown): Mail | null {
  if (!isMail(value)) return null;
  const headers = object(value.payload) && Array.isArray(value.payload.headers) ? value.payload.headers : [];
  const header = (name: string) =>
    headers.find((one) => object(one) && said(one.name).toLowerCase() === name)?.value as unknown;
  const from = said(header("from"));
  return {
    id: value.id,
    ...(typeof value.historyId === "string" ? { version: value.historyId } : {}),
    ...(typeof value.threadId === "string" ? { thread: value.threadId } : {}),
    labels: Array.isArray(value.labelIds) ? value.labelIds.filter((one) => typeof one === "string") : [],
    subject: words(header("subject"), 120),
    from: words(/^\s*"?([^"<]+?)"?\s*</.exec(from)?.[1] ?? from.replace(/[<>]/g, ""), 80),
  };
}
const METADATA = { format: "metadata", metadataHeaders: ["From", "Subject"] };
const getMail = (tool: string, id: string): AppCall => ({
  tool: sibling(tool, "gmailUsers", "MessagesGet"),
  path: { userId: "me", id },
  query: METADATA,
});
/** The messages, null in the place of one that isn't in this account. Throws when one can't be told. */
const mailsOf = (answers: readonly Called[]) =>
  answers.map((one): Mail | null => {
    if (one.ok === false && one.gone) return null;
    const mail = one.ok ? mailOf(one.value) : null;
    if (!mail) throw new Error("an e-mail couldn't be read");
    return mail;
  });
async function readMails(tool: string, ids: readonly string[], run: Run) {
  const mails: (Mail | null)[] = [];
  for (let from = 0; from < ids.length; from += MAX_READS)
    mails.push(...mailsOf(await run(ids.slice(from, from + MAX_READS).map((id) => getMail(tool, id)))));
  return mails;
}

// ---------- before the change ----------

/** The call that says whose account an app is connected to, and where in its answer; null for a tool that says no such thing. */
export function whoseAccount(tool: string): { call: AppCall; of: (answer: Json) => unknown } | null {
  if (/(?:^|\.)gmailUsersGetProfile$/.test(tool))
    return { call: { tool, path: { userId: "me" } }, of: (answer) => answer.emailAddress };
  if (/(?:^|\.)calendarCalendarsGet$/.test(tool))
    return { call: { tool, path: { calendarId: "primary" } }, of: (answer) => answer.id };
  return null;
}

/** What is read of a thing before a call changes it, and what the answers make: null when it can't be had whole. */
export type Reads = { calls: AppCall[]; of: (answers: readonly Called[]) => Before | null };
export function readsBefore(call: SeenCall): Reads | null {
  const { path, body } = inputOf(call.input);
  if (READ_FIRST.has(calendarTool(call.tool) ?? "")) {
    if (typeof path.eventId !== "string") return null;
    const get = {
      tool: sibling(call.tool, "calendarEvents", "Get"),
      path: { calendarId: path.calendarId ?? "primary", eventId: path.eventId },
    };
    return { calls: [get], of: ([found]) => (found?.ok && object(found.value) ? { event: found.value } : null) };
  }
  const mail = gmailTool(call.tool);
  if (!mail || !LABELS.has(mail)) return null;
  if (mail.startsWith("Threads")) {
    const get = {
      tool: sibling(call.tool, "gmailUsers", "ThreadsGet"),
      path: { userId: "me", id: path.id },
      query: METADATA,
    };
    return {
      calls: [get],
      of([found]) {
        const messages =
          found?.ok && object(found.value) && Array.isArray(found.value.messages) ? found.value.messages : [];
        const mails = messages.flatMap((one) => mailOf(one) ?? []);
        return mails.length && mails.length === messages.length && mails.length <= MAX_MAILS ? { mails } : null;
      },
    };
  }
  const given = mail === "MessagesBatchModify" ? body.ids : [path.id];
  const ids = Array.isArray(given) ? [...new Set(given.filter((one) => typeof one === "string"))] : [];
  if (!ids.length || ids.length > MAX_MAILS) return null;
  // One that is gone for good is no reason to give up the others; one that can't be told is.
  return {
    calls: ids.map((id) => getMail(call.tool, id)),
    of: (answers) => ({ mails: mailsOf(answers).filter((one) => one !== null) }),
  };
}

// ---------- after it ----------

/** Labels Gmail lets nobody put or take. */
const FIXED = new Set(["SENT", "DRAFT", "CHAT"]);
/** Those it moves by itself for what goes to the trash or to spam, or comes from there. */
const BY_ITSELF = ["TRASH", "SPAM", "INBOX"];
const list = (value: unknown): string[] => (Array.isArray(value) ? value.filter((one) => typeof one === "string") : []);

const free = (value: unknown) => list(value).filter((label) => !FIXED.has(label));

/** The labels a call puts and takes. */
function labelsAsked(call: SeenCall): { add: string[]; remove: string[] } {
  const mail = gmailTool(call.tool) ?? "";
  if (mail.endsWith("Untrash")) return { add: [], remove: ["TRASH"] };
  if (mail.endsWith("Trash")) return { add: ["TRASH"], remove: [] };
  const { body } = inputOf(call.input);
  return { add: free(body.addLabelIds), remove: free(body.removeLabelIds) };
}

/** Whether a tool changes an event or an e-mail there was already. */
export const alters = (tool: string) =>
  /^(?:Patch|Update|Delete|Move)$/.test(calendarTool(tool) ?? "") || /(?:Modify|rash)$/.test(gmailTool(tool) ?? "");
/**
 * What a change is known to have left: when an event was last updated at least (`doubt`: and another change may have been made since),
 * or which labels an e-mail has and hasn't, null for one that may have been changed or not.
 */
export type Left = { updated: number; doubt?: true } | { labels: Record<string, boolean | null> };
/** What is kept in mind, by name. An event has one in all of the account's calendars, which go by more than one name. */
const eventKey = (id: unknown) => `event\n${said(id)}`;
const mailKey = (id: string) => `mail\n${id}`;
const threadKey = (id: string) => `thread\n${id}`;
const updatedAt = (event: Json) => Date.parse(said(event.updated));
/** What a change left, by what it changed. `sure`: it was made, and this was its answer. `was`: which e-mails were in a conversation. */
export function leftBy(call: SeenCall, sure: { answer: unknown } | null, was: Before | null): [string, Left][] {
  const { path, body } = inputOf(call.input);
  if (calendarTool(call.tool)) {
    const answer = sure?.answer;
    if (object(answer) && said(answer.id) && Number.isFinite(updatedAt(answer)))
      return [[eventKey(answer.id), { updated: updatedAt(answer) }]];
    // Also one that was made and says nothing of itself: a deletion, or an answer that didn't fit.
    return alters(call.tool) && said(path.eventId)
      ? [[eventKey(path.eventId), { updated: -Infinity, doubt: true }]]
      : [];
  }
  const mail = gmailTool(call.tool) ?? "";
  if (!LABELS.has(mail)) return [];
  const { add, remove } = labelsAsked(call);
  const trashed = add.some((label) => label === "TRASH" || label === "SPAM");
  const labels: Record<string, boolean | null> = Object.fromEntries([
    ...(trashed ? [["INBOX", false] as const] : []),
    ...remove.map((label) => [label, false] as const),
    ...add.map((label) => [label, true] as const),
  ]);
  if (!sure) for (const label of Object.keys(labels)) labels[label] = null;
  const own = said(path.id);
  const keys = [
    ...(own ? [mail.startsWith("Threads") ? threadKey(own) : mailKey(own)] : []),
    ...list(body.ids).map(mailKey),
    ...(was && "mails" in was ? was.mails.map(({ id }) => mailKey(id)) : []),
  ];
  return [...new Set(keys)].map((key): [string, Left] => [key, { labels }]);
}
type Known = (thing: string) => Left | undefined;
/** Whether an event is as it was before a change that is known; `maybe`: or that may have been made. */
export function isBehind(event: unknown, known: Known, maybe: boolean): boolean {
  if (!object(event)) return false;
  const left = known(eventKey(event.id));
  if (!left || !("updated" in left)) return false;
  return (maybe && left.doubt === true) || updatedAt(event) < left.updated;
}
/** Whether what was read before a call may be of before another change: undoing by it would undo that one too. */
export function wasBehind(was: Before, known: Known): boolean {
  if ("event" in was) return isBehind(was.event, known, true);
  return was.mails.some((mail) =>
    [mailKey(mail.id), ...(mail.thread ? [threadKey(mail.thread)] : [])].some((key) => {
      const left = known(key);
      return (
        left !== undefined &&
        "labels" in left &&
        Object.entries(left.labels).some(([label, on]) => mail.labels.includes(label) !== on)
      );
    }),
  );
}

/** Gmail's version of an e-mail as a number that only grows; null for what isn't one. */
const versionOf = (version: string | undefined) => (/^\d{1,30}$/.test(version ?? "") ? BigInt(version!) : null);
/** Whether `a` is an older version than `b`, as far as both say theirs. */
function older(a: string | undefined, b: string | undefined): boolean {
  const [one, other] = [versionOf(a), versionOf(b)];
  return one !== null && other !== null && one < other;
}

/** The way back of a change that was made, and what more is known of it; null when there is none. */
export async function wayBack(
  call: SeenCall,
  answer: unknown,
  before: Before | null,
  run: Run,
  has: (tool: string) => boolean,
  later: Later,
): Promise<{ back: Back; what?: ReceiptWhat } | null> {
  const { account, path, body } = inputOf(call.input);
  const event = calendarTool(call.tool);
  const value = object(answer) ? answer : null;
  if (event) {
    // An event is read as its account sees it: one with no calendar named was put in the account's own.
    const calendarId = typeof path.calendarId === "string" ? path.calendarId : null;
    // What was asked counts too: the answer may leave the guests out.
    if (!calendarId || hasGuests(body)) return null;
    const old = before && "event" in before ? before.event : null;
    const known = old !== null && old.status !== "cancelled" && !hasGuests(old) && !repeats(old);
    /** Its version before, which tells a read of then from one of now. */
    const version = old && typeof old.etag === "string" && { old: old.etag, updated: updatedAt(old) };
    if (version && !Number.isFinite(version.updated)) return null;
    if (event === "Delete") {
      if (typeof path.eventId !== "string" || !known || !version) return null;
      const tool = sibling(call.tool, "calendarEvents", "Get");
      const look = async () => {
        const [found] = await run([{ tool, path: { calendarId, eventId: path.eventId } }]);
        if (!found?.ok || !object(found.value)) return null;
        // One deleted before, and put back since.
        return updatedAt(found.value) < version.updated ? old : found.value;
      };
      let gone = await look();
      if (gone && gone.status !== "cancelled") {
        await later();
        gone = await look();
      }
      if (gone?.status !== "cancelled" || hasGuests(gone) || repeats(gone) || !gone.start) return null;
      if (object(gone.organizer) && gone.organizer.self !== true) return null;
      return {
        back: {
          kind: "event-gone",
          account,
          tool: call.tool,
          calendarId,
          eventId: path.eventId,
          ...version,
          etag: said(gone.etag),
          status: old.status === "tentative" ? "tentative" : "confirmed",
        },
        what: { kind: "event", did: "deleted", ...eventOf(gone) },
      };
    }
    if (!value || typeof value.id !== "string" || typeof value.etag !== "string" || hasGuests(value)) return null;
    const same = { account, tool: call.tool, calendarId, eventId: value.id, etag: value.etag, print: printOf(value) };
    if (MADE.has(event)) return repeats(value) || repeats(body) ? null : { back: { kind: "event-made", ...same } };
    if (!CHANGED.has(event) || !old || !known) return null;
    // Read before, or it says nothing of what was there.
    if (old.id !== value.id || !version || old.etag === value.etag) return null;
    // A patch changes only what it names: anything else that is different, somebody changed between the two.
    const its = (key: string) => event !== "Patch" || Object.hasOwn(body, key);
    const changed = [...new Set([...Object.keys(old), ...Object.keys(value)])].filter(
      (key) => !PASSING.has(key) && its(key) && !sameField(key, old[key], value[key]),
    );
    if (!changed.length || !changed.every((key) => (FIELDS as readonly string[]).includes(key))) return null;
    const was = Object.fromEntries(changed.map((key) => [key, sent(key, old[key], value[key])]));
    if (Object.values(was).includes(undefined)) return null;
    const left = Object.fromEntries(changed.map((key) => [key, plain(key, value[key])]));
    return {
      back: { kind: "event-changed", ...same, ...version, was, left },
      what: { kind: "event", did: "changed", ...eventOf(value), before: eventOf(old) },
    };
  }
  if (!before || !("mails" in before)) return null;
  const { add, remove } = labelsAsked(call);
  const shows = ({ labels }: Mail) =>
    add.every((label) => labels.includes(label)) && !remove.some((label) => labels.includes(label));
  // Only what was asked, and what Gmail moves with it: a label somebody else moved meanwhile isn't the bot's.
  const moves = [...add, ...remove].some((label) => label === "TRASH" || label === "SPAM") ? BY_ITSELF : [];
  const its = [...new Set([...add, ...remove, ...moves])];
  const changed = before.mails.filter((one) => !shows(one));
  if (!changed.length) return null;
  const now = new Map<string, Mail>();
  /** Looks at those that didn't show the change yet; whether all do now. */
  const look = async () => {
    const late = changed.filter(({ id }) => !now.has(id));
    const found = await readMails(
      call.tool,
      late.map(({ id }) => id),
      run,
    );
    for (const [index, { id, version }] of late.entries()) {
      const mail = found[index];
      if (mail && shows(mail) && !older(mail.version, version)) now.set(id, mail);
    }
    return now.size === changed.length;
  };
  if (!(await look())) {
    await later();
    // An undo of some of them would say nothing of the others.
    if (!(await look())) return null;
  }
  const mails = changed.map(({ labels, version, thread: _thread, ...one }): LabelMail => {
    const { labels: after, version: next } = now.get(one.id)!;
    return {
      ...one,
      // Only one that is seen to move says anything later.
      ...(older(version, next) ? { old: version! } : {}),
      added: its.filter((label) => after.includes(label) && !labels.includes(label)),
      removed: its.filter((label) => labels.includes(label) && !after.includes(label)),
    };
  });
  const sibs = sibling(call.tool, "gmailUsers", "MessagesBatchModify");
  const first = mails[0]!;
  return {
    back: { kind: "labels", account, tool: call.tool, batch: has(sibs), mails },
    what: {
      kind: "mail-marked",
      did: labelWords(first.added, first.removed),
      count: mails.length,
      from: [...new Set(mails.map((one) => one.from).filter(Boolean))].slice(0, 2),
    },
  };
}

// ---------- back ----------

type EventBack = Exclude<Back, { kind: "labels" }>;

/** What there is of an event: null when it isn't in this account, undefined when that can't be told. */
async function readEvent(back: EventBack, run: Run): Promise<Json | null | undefined> {
  const { tool, calendarId, eventId } = back;
  try {
    const [found] = await run([{ tool: sibling(tool, "calendarEvents", "Get"), path: { calendarId, eventId } }]);
    if (!found) return undefined;
    if (found.ok === false) return found.gone ? null : undefined;
    return object(found.value) ? found.value : undefined;
  } catch {
    return undefined;
  }
}
/** Only the app's own word for it: an event that isn't found may be in another account. */
const isOut = (event: Json) => event.status === "cancelled";

/** Whether an event is as this undo would leave it. */
function isBack(back: EventBack, event: Json): boolean {
  if (back.kind === "event-made") return isOut(event);
  if (isOut(event)) return false;
  return back.kind === "event-gone" || Object.entries(back.was).every(([key, was]) => sameField(key, event[key], was));
}

/**
 * What the app told of the changes: all taken, some surely not made (and for good, when `why`), or nothing sure. `etag`: the version
 * an event got by it.
 */
type Told = { all: "taken" | "refused" | "unsure"; why?: "input" | "approval"; etag?: string };
async function change(run: Run, calls: readonly AppCall[]): Promise<Told> {
  const told = await run(calls, { writes: true }).catch(() => null);
  if (!told) return { all: "unsure" };
  const not = told.flatMap((one) => (one.ok === true ? [] : [one]));
  const [first] = told;
  if (!not.length)
    return { all: "taken", ...(first?.ok && object(first.value) ? { etag: said(first.value.etag) } : {}) };
  const why = not.find((one) => one.why)?.why;
  return { all: not.every((one) => one.refused) ? "refused" : "unsure", ...(why ? { why } : {}) };
}
/** Whether it may have been done all the same, and only not show yet. */
const maybe = ({ all, why }: Told) => all !== "refused" && !why;
/** What is said when nothing went back: whether to try again is any use, or it isn't known. */
const notBack = ({ all, why }: Told): UndoEnd =>
  why === "input"
    ? { state: "refused" }
    : why === "approval"
      ? { state: "approve" }
      : { state: all === "refused" ? "failed" : "unknown" };

async function undoEvent(back: EventBack, run: Run, seen: string | null, later: Later): Promise<UndoEnd> {
  /** Versions that are surely of after the bot's change, whatever `updated` says: what it left, and what this undo makes. */
  const since = new Set(back.etag ? [back.etag] : []);
  /** Read as it was before the bot's change: it looks undone, and isn't. */
  const old = (event: Json) =>
    back.kind !== "event-made" &&
    !since.has(said(event.etag)) &&
    (event.etag === back.old || !(updatedAt(event) > back.updated));
  let event = await readEvent(back, run);
  if (event === undefined) return { state: "failed" }; // Nothing was sent yet
  if (event && (old(event) || isBack(back, event))) {
    await later();
    event = await readEvent(back, run);
    if (event === undefined || (event && old(event))) return { state: "unknown" };
  }
  if (event === null) return { state: "missing" };
  if (isBack(back, event)) return { state: "done" };
  if (back.kind !== "event-gone" && isOut(event)) return { state: "gone" };
  // Whoever was invited meanwhile would be told, and a series would go whole.
  if (hasGuests(event)) return { state: "wider", why: "guests" };
  if (repeats(event)) return { state: "wider", why: "repeats" };
  if (back.kind !== "event-gone" && event.etag !== back.etag && printOf(event) !== back.print && event.etag !== seen)
    return {
      state: "moved",
      movedAt: typeof event.updated === "string" ? words(event.updated, 40) : null,
      now: eventOf(event),
      seen: said(event.etag),
      // Of a changed event only the bot's own fields go back; what else was changed stays.
      overlap:
        back.kind === "event-made" ||
        Object.entries(back.left).some(([key, left]) => !sameField(key, event[key], left)),
    };
  const path = { calendarId: back.calendarId, eventId: back.eventId };
  const quiet = { sendUpdates: "none" };
  const told = await change(run, [
    back.kind === "event-made"
      ? { tool: sibling(back.tool, "calendarEvents", "Delete"), path, query: quiet }
      : {
          tool: sibling(back.tool, "calendarEvents", "Patch"),
          path,
          query: quiet,
          body: back.kind === "event-gone" ? { status: back.status } : back.was,
        },
  ]);
  if (told.etag) since.add(told.etag);
  // Whatever it answered, what counts is what there is now.
  let after = await readEvent(back, run);
  // It was there a moment ago, and the app took the deletion.
  const went = () =>
    after ? !old(after) && isBack(back, after) : after === null && back.kind === "event-made" && told.all === "taken";
  if (!went() && maybe(told)) {
    await later();
    after = await readEvent(back, run);
  }
  if (went()) return { state: "done" };
  // Not back yet isn't "nothing changed", unless the app surely said no.
  return after ? notBack(told) : { state: "unknown" };
}

type Standing = "left" | "back" | "old" | "changed" | "deleted" | "missing";
/**
 * Where a message stands: as the bot left it, back already, read as it was before the bot's change (at any time: then nothing else it says counts),
 * changed by somebody since, in the trash, or not in this account.
 */
function standing(mail: LabelMail, now: Mail | null): Standing {
  if (!now) return "missing";
  if (mail.old !== undefined && !older(mail.old, now.version)) return "old";
  if (now.labels.includes("TRASH") && !mail.added.includes("TRASH")) return "deleted";
  const asLeft = [
    ...mail.added.map((label) => now.labels.includes(label)),
    ...mail.removed.map((label) => !now.labels.includes(label)),
  ];
  if (asLeft.every(Boolean)) return "left";
  return asLeft.some(Boolean) ? "changed" : "back";
}

async function undoLabels(back: Extract<Back, { kind: "labels" }>, run: Run, later: Later): Promise<UndoEnd> {
  const { mails, tool } = back;
  const read = () =>
    readMails(
      tool,
      mails.map(({ id }) => id),
      run,
    ).catch(() => null);
  const where = (found: (Mail | null)[]) => mails.map((mail, index) => standing(mail, found[index]!));
  let now = await read();
  if (!now) return { state: "failed" };
  let first = where(now);
  // What looks undone already may be what was there before the bot's change.
  if (first.includes("back") || first.includes("old")) {
    await later();
    now = await read();
    if (!now) return { state: "unknown" };
    first = where(now);
    if (first.includes("old")) return { state: "unknown" };
  }
  /** Those that need the same labels go together. */
  const groups = new Map<string, { ids: string[]; body: Json }>();
  for (const [index, mail] of mails.entries()) {
    if (first[index] !== "left") continue;
    const body = { addLabelIds: mail.removed, removeLabelIds: mail.added };
    const key = callHash(body);
    groups.set(key, { body, ids: [...(groups.get(key)?.ids ?? []), mail.id] });
  }
  const changes = [...groups.values()].flatMap(({ ids, body }): AppCall[] =>
    back.batch && ids.length > 1
      ? [{ tool: sibling(tool, "gmailUsers", "MessagesBatchModify"), path: { userId: "me" }, body: { ids, ...body } }]
      : ids.map((id) => ({ tool: sibling(tool, "gmailUsers", "MessagesModify"), path: { userId: "me", id }, body })),
  );
  const told: Told = changes.length ? await change(run, changes) : { all: "taken" };
  let after = changes.length ? await read() : now;
  const stand = (found: (Mail | null)[]) =>
    where(found).map((one, index) => (first[index] === "changed" ? "changed" : one));
  if (changes.length && maybe(told) && (!after || stand(after).some((one) => one === "left" || one === "old"))) {
    await later();
    after = await read();
  }
  if (!after) return { state: "unknown" };
  const last = stand(after);
  if (last.includes("old")) return { state: "unknown" };
  const done = last.filter((one) => one === "back").length;
  if (done === mails.length) return { state: "done" };
  if (last.every((one) => one === "missing")) return { state: "missing" };
  // Still as the bot left them: only a no of the app's says they won't go back in a moment.
  if (last.includes("left") && maybe(told)) return { state: "unknown" };
  if (last.every((one) => one === "left")) return notBack(told);
  return {
    state: "partial",
    back: done,
    total: mails.length,
    left: mails.flatMap(({ subject, from }, index) =>
      last[index] === "back"
        ? []
        : [
            {
              subject,
              from,
              why: last[index] === "left" ? "failed" : (last[index] as "changed" | "deleted" | "missing"),
            },
          ],
    ),
    again: !told.why && (last.includes("left") || last.includes("missing")),
  };
}

/**
 * Undoes a change, or says why not. It may be asked again whatever the last time said: it reads first, and what is back already isn't
 * done twice. `seen`: the version of a moved thing the person was shown and chose to undo all the same.
 */
export const undoIt = (back: Back, run: Run, seen: string | null, later: Later): Promise<UndoEnd> =>
  back.kind === "labels" ? undoLabels(back, run, later) : undoEvent(back, run, seen, later);
