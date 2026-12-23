// What a connected e-mail or calendar has that is new, for the routines that start with it (routine-triggers.mts). Kinbot looks by
// itself, with no AI: it calls the app's own tools that only read, through Executor as the bot would (`executorProxy.request`), so the
// bot's place on Executor's list, its level for the app, a Never rule, Disconnect and Replace token all hold here too. An app is known
// by its tools, not its name: Gmail (`gmailUsersMessagesList` and `…Get`) and Google Calendar (`calendarEventsList`).
//
// - An e-mail Gmail says was sent from the account, or from another account connected here, never counts, so a routine that writes an
//   e-mail can't start one with it. What a triggered run made elsewhere starts none either (`Busy`, of every such routine and not only
//   this one, or two would start each other for ever): an event the account made or changed while one ran, and an answer to an e-mail
//   it sent then, when a machine wrote it or it came while the run went on. Those are given back as `skipped`, to be shown.
// - An answer this file doesn't know is an error ("unrecognized"), never "nothing new"; so is an app whose tools have other names.
// - Gmail searches by itself, with the conditions in its own words (`mailQuery`): the last seven days in the editor and what comes
//   later are read the same way.
// - What was seen is remembered by id, and looked for from a little before the last look: a message that shows up late isn't lost.
import {
  wordsOf,
  type AppPreview,
  type AppSource,
  type AppTrigger,
  type WatchableAccount,
} from "../shared/routine-triggers.mts";
import type { ToolFacts } from "../shared/tool-access.mts";
import type { ExecutorApp } from "./executor-client.mts";
import { appValue, executorSession, scrubber, type SendFileDeps } from "./executor-send-file.mts";

type Json = Record<string, unknown>;
const object = (value: unknown): value is Json => value !== null && typeof value === "object" && !Array.isArray(value);
const list = (value: unknown): Json[] => (Array.isArray(value) ? value.filter(object) : []);
const word = (value: unknown, max: number) =>
  typeof value === "string"
    ? value
        .replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\s]+/gu, " ")
        .trim()
        .slice(0, max)
    : "";

/** Something that came. The words are a stranger's. */
export type AppItem = { id: string; title: string; from: string; at: number; starts?: string; text: string };
/** Where the last look left off. */
export type AppState = {
  /** Everything up to here was looked at. */
  cursor: number;
  /** The ids seen since a little before that, newest last. */
  seen: string[];
  /** E-mails found and not read yet, oldest first: more than one look reads. */
  waiting?: string[];
  /** Those of them that couldn't be read, and how often. */
  unread?: Record<string, number>;
  /** Calendar: when each event starts, to tell a new time from any other change. */
  starts?: Record<string, string>;
};
/** While a routine with a trigger ran, any of them: what the account itself did then is taken for the routine's. */
export type Busy = readonly { from: number; to: number }[];

export type AppWatchWhy = "no-app" | "signed-out" | "app-level" | "unrecognized" | "failed";
export class AppWatchError extends Error {
  why: AppWatchWhy;
  constructor(why: AppWatchWhy, message: string = why) {
    super(message);
    this.why = why;
  }
}

const TOOLS = {
  mail: {
    list: /(?:^|\.)gmailUsersMessagesList$/,
    get: /(?:^|\.)gmailUsersMessagesGet$/,
    /** Says the account's address, for one that goes by another name. */
    profile: /(?:^|\.)gmailUsersGetProfile$/,
  },
  calendar: { list: /(?:^|\.)calendarEventsList$/ },
} as const;
/** An app that is an e-mail or a calendar by its name: with tools of other names it is said to be there and not known. */
const LOOKS_LIKE = { mail: /mail|outlook/i, calendar: /calendar|agenda/i } as const;
const MIN = 60_000;
const DAY = 86_400_000;
/** Looked at again from this long before the last look: Gmail may list a message a little after its time. */
const OVERLAP_MS = 10 * MIN;
/** After a long time away (a sign-in that ran out, an older Kinbot), no more than this is caught up. */
const CATCH_UP_MS = 7 * DAY;
const SEEN_KEPT = 1_000;
/** Pages of a list: past them the look fails, and says so, rather than leave some out. */
const PAGES = 40;
/** Messages read in one look; the rest at the next, oldest first. */
const READ_AT_ONCE = 100;
/** An e-mail that can't be read (deleted meanwhile) is tried this often, and then let go. */
const UNREAD_TRIES = 12;
const PREVIEW_READ = 25;
const EVENTS_AHEAD_MS = 90 * DAY;
/** A run by hand before an event starts is handed the next one, looked for this far ahead. */
const NEXT_WITHIN_MS = 30 * DAY;
const SOURCES_MS = 60_000;

/** A word as Gmail's search takes it: quoted, with nothing in it that means something there. */
const quoted = (text: string) =>
  `"${text
    .replace(/["\\{}()]/g, " ")
    .replace(/\s+/g, " ")
    .trim()}"`;
const anyOf = (prefix: string, words: string) => {
  const parts = wordsOf(words)
    .map(quoted)
    .filter((part) => part !== '""')
    .map((part) => prefix + part);
  return parts.length ? (parts.length === 1 ? parts[0]! : `{${parts.join(" ")}}`) : "";
};
/** Gmail's search for what a trigger waits for, after a moment. */
export function mailQuery(trigger: Pick<AppTrigger, "conditions">, after: number, own: readonly string[] = []): string {
  const said = trigger.conditions.map(({ field, words }) =>
    field === "attachment"
      ? "has:attachment"
      : field === "subject"
        ? anyOf("subject:", words)
        : field === "from"
          ? anyOf("from:", words)
          : anyOf("", words),
  );
  const mine = own
    .filter((address) => /^[^\s@"{}()]+@[^\s@"{}()]+$/.test(address))
    .map((address) => `-from:${address}`);
  return [`after:${Math.floor(after / 1000)}`, "-in:sent", "-in:drafts", "-from:me", ...mine, ...said]
    .filter(Boolean)
    .join(" ");
}

const iso = (at: number) => new Date(at).toISOString();
const plain = (text: string) => text.normalize("NFD").replace(/\p{M}/gu, "").toLocaleLowerCase();
const holds = (words: string, text: string) => {
  const wanted = wordsOf(words);
  return !wanted.length || wanted.some((one) => plain(text).includes(plain(one)));
};

const ADDRESS = /[^\s<>"@]+@[^\s<>"@]+/;
const addressIn = (text: unknown) => ADDRESS.exec(String(text ?? ""))?.[0].toLowerCase() ?? null;
const unknownAnswer = () => new AppWatchError("unrecognized", "an answer Kinbot doesn't know");
const header = (message: Json, name: string) => {
  const payload = object(message.payload) ? message.payload : {};
  const found = list(payload.headers).find((one) => String(one.name).toLowerCase() === name);
  return found?.value;
};
const ENTITY: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', "#39": "'" };
function mailItem(message: Json): AppItem | null {
  const at = Number(message.internalDate);
  if (typeof message.id !== "string" || !message.internalDate || !Number.isFinite(at)) throw unknownAnswer();
  const labels = Array.isArray(message.labelIds) ? message.labelIds : [];
  if (["SENT", "DRAFT", "SPAM", "TRASH"].some((label) => labels.includes(label))) return null;
  return {
    id: message.id,
    title: word(header(message, "subject"), 200),
    from: word(header(message, "from"), 160),
    at,
    text: word(message.snippet, 600)
      .replace(/&(amp|lt|gt|quot|#39);/g, (_, name: string) => ENTITY[name]!)
      .slice(0, 300),
  };
}

const startOf = (event: Json): string => {
  const start = object(event.start) ? event.start : {};
  return typeof start.dateTime === "string" ? start.dateTime : typeof start.date === "string" ? start.date : "";
};
/** Whether the account, or another connected here, made the event. */
const isMine = (event: Json, own: ReadonlySet<string>) =>
  [event.creator, event.organizer].some(
    (who) => object(who) && (who.self === true || own.has(addressIn(who.email) ?? "")),
  );
/** Somebody invited the account and it hasn't answered: new to it, however old the event is. */
const isInvitation = (event: Json) =>
  list(event.attendees).some((guest) => guest.self === true && guest.responseStatus === "needsAction");
function eventItem(event: Json, trigger: AppTrigger, at: number): AppItem | null {
  const starts = startOf(event);
  if (typeof event.id !== "string" || !starts || event.status === "cancelled") return null;
  const guests = list(event.attendees);
  if (guests.some((guest) => guest.self === true && guest.responseStatus === "declined")) return null;
  const title = word(event.summary, 200);
  const organizer = object(event.organizer) ? event.organizer : {};
  const people = [organizer, ...guests].map((one) => `${word(one.displayName, 100)} ${word(one.email, 160)}`).join(" ");
  for (const { field, words } of trigger.conditions) if (!holds(words, field === "title" ? title : people)) return null;
  return {
    id: event.id,
    title,
    from: word(organizer.displayName, 100) || word(organizer.email, 160),
    at,
    starts,
    text: word(event.location, 200),
  };
}

/** When each event starts, with those known before. */
const startsOf = (found: readonly Json[], at: number, before: Record<string, string> = {}) =>
  Object.fromEntries(
    Object.entries({ ...before, ...Object.fromEntries(found.map((event) => [String(event.id), startOf(event)])) })
      // What is over is forgotten.
      .filter(([, starts]) => !(Date.parse(starts) < at - DAY))
      .slice(-2_000),
  );

export type AppWatchDeps = {
  /** The bot's Executor, or null when it has none. */
  executor: (slug: string) => {
    key: string;
    apps: () => Promise<ExecutorApp[]>;
    tools: (id: string) => Promise<ToolFacts[]>;
  } | null;
  /** Whether the bot may use a tool of an app by itself (its level, a Never rule); "unknown": it can't be told just now. */
  mayRead: (slug: string, app: string, tool: string) => Promise<"yes" | "no" | "unknown">;
  request: SendFileDeps["request"];
  now?: () => number;
};

export function createAppWatch({ executor, mayRead, request, now = Date.now }: AppWatchDeps) {
  type Found = WatchableAccount & { tools: { list: string; get?: string; profile?: string } };
  const known = new Map<string, { at: number; found: Promise<Found[]> }>();

  async function find(slug: string): Promise<Found[]> {
    const from = executor(slug);
    if (!from) return [];
    const out: Found[] = [];
    for (const app of await from.apps()) {
      const names = await from.tools(app.id).then(
        (tools) => tools.map((tool) => tool.name),
        () => null,
      );
      const accounts = app.requirements.flatMap((one) => one.accounts.filter((account) => account.linked));
      for (const source of ["mail", "calendar"] as const) {
        const named = (pattern: RegExp) => names?.find((name) => pattern.test(name));
        const listed = named(TOOLS[source].list);
        const get = source === "mail" ? named(TOOLS.mail.get) : undefined;
        const profile = source === "mail" ? named(TOOLS.mail.profile) : undefined;
        const usable = listed && (source !== "mail" || get);
        const like = LOOKS_LIKE[source].test(`${app.slug} ${app.name}`);
        if (!usable && !(like && (accounts.length || app.status === "ready"))) continue;
        const tools = { list: listed ?? "", ...(get ? { get } : {}), ...(profile ? { profile } : {}) };
        const base = { source, app: app.slug, appName: app.name, tools };
        const allowed = usable
          ? await Promise.all([listed, get].map((name) => (name ? mayRead(slug, app.slug, name) : "yes")))
          : [];
        const state = !names ? "unlisted" : !usable ? "unsupported" : allowed.includes("no") ? "app-level" : "ok";
        for (const account of accounts)
          out.push({
            ...base,
            account: account.id,
            accountName: account.name,
            state: account.signIn === "saved" ? state : "signed-out",
          });
        if (!accounts.length)
          out.push({
            ...base,
            account: null,
            accountName: app.name,
            state: app.status === "ready" ? state : "signed-out",
          });
      }
    }
    return out;
  }
  /** What there is to watch for a bot. The apps are asked again at most once a minute; the bot's level always. */
  async function sources(slug: string, fresh = false): Promise<Found[]> {
    const key = `${slug}\n${executor(slug)?.key ?? ""}`;
    const had = known.get(key);
    if (!fresh && had && now() - had.at < SOURCES_MS) return had.found;
    const found = find(slug);
    known.set(key, { at: now(), found });
    found.catch(() => known.get(key)?.found === found && known.delete(key));
    return found;
  }

  /** The account of a trigger, ready to be read; throws saying why it can't be. */
  async function open(slug: string, trigger: AppTrigger) {
    const all = await sources(slug).catch((error: Error) => {
      throw new AppWatchError("failed", error.message);
    });
    const mine = all.find(
      (one) => one.source === trigger.source && one.app === trigger.app && one.account === trigger.account,
    );
    if (!mine) throw new AppWatchError(executor(slug) ? "signed-out" : "no-app");
    if (mine.state === "signed-out") throw new AppWatchError("signed-out");
    if (mine.state === "unlisted") throw new AppWatchError("failed", "the app's tools couldn't be listed");
    if (mine.state === "unsupported") throw new AppWatchError("unrecognized", "the app's tools have other names");
    // Not from what was read a minute ago: a level taken away holds at once.
    for (const tool of Object.values(mine.tools)) {
      const may = await mayRead(slug, trigger.app, tool);
      if (may !== "yes") throw new AppWatchError(may === "no" ? "app-level" : "failed", "the bot's level for the app");
    }
    const session = executorSession(request, slug, { client: "kinbot-routines", callMs: 45_000 });
    const scrub = scrubber("", "");
    await session.open();
    const callAs = async (
      { app, account }: Pick<Found, "app" | "account">,
      tool: string,
      input: Json,
    ): Promise<Json> => {
      const calls = {
        path: `tools[${JSON.stringify(app)}].${tool}`,
        input: { ...(account ? { accountId: account } : {}), input },
      };
      const result = await session.tool("call", { calls }, scrub, { write: false });
      const value = appValue(result);
      const execution = object(result.execution) ? result.execution : {};
      const inner = object(execution.value) ? execution.value : {};
      if (result.status !== "completed" || execution.ok === false || inner.ok === false)
        throw new AppWatchError("failed", `the app answered ${String(result.status ?? "nothing")}`);
      if (!value) throw unknownAnswer();
      return value;
    };
    const call = (tool: string, input: Json) => callAs(mine, tool, input);
    const own = new Set<string>();
    for (const one of all) {
      const address = addressIn(one.accountName) ?? (await addressOf(slug, one, callAs));
      if (address) own.add(address);
    }
    return { mine, own, call, close: () => void session.close() };
  }
  const addresses = new Map<string, string>();
  /** The address of an account that goes by another name, asked of the app once. One that can't be told is left out. */
  async function addressOf(
    slug: string,
    one: Found,
    callAs: (one: Found, tool: string, input: Json) => Promise<Json>,
  ): Promise<string | null> {
    if (!one.tools.profile || one.state !== "ok") return null;
    const key = `${slug}\n${one.app}\n${one.account}`;
    if (!addresses.has(key) && (await mayRead(slug, one.app, one.tools.profile)) === "yes") {
      const said = await callAs(one, one.tools.profile, { path: { userId: "me" } }).catch(() => null);
      const address = addressIn(said?.emailAddress);
      if (address) addresses.set(key, address);
    }
    return addresses.get(key) ?? null;
  }
  type Opened = Awaited<ReturnType<typeof open>>;
  async function within<T>(slug: string, trigger: AppTrigger, work: (opened: Opened) => Promise<T>): Promise<T> {
    let opened: Opened | undefined;
    try {
      opened = await open(slug, trigger);
      return await work(opened);
    } catch (error) {
      throw error instanceof AppWatchError ? error : new AppWatchError("failed", (error as Error).message);
    } finally {
      opened?.close();
    }
  }

  async function mailIds({ mine, own, call }: Opened, trigger: AppTrigger, after: number, pages = PAGES) {
    const ids: string[] = [];
    let pageToken: string | undefined;
    for (let page = 0; page < pages; page++) {
      const answer = await call(mine.tools.list, {
        path: { userId: "me" },
        query: { q: mailQuery(trigger, after, [...own]), maxResults: 500, ...(pageToken ? { pageToken } : {}) },
      });
      // With none, Gmail leaves the list out and says how many there are.
      if (!Array.isArray(answer.messages) && typeof answer.resultSizeEstimate !== "number") throw unknownAnswer();
      for (const message of (answer.messages as unknown[] | undefined) ?? []) {
        if (!object(message) || typeof message.id !== "string") throw unknownAnswer();
        ids.push(message.id);
      }
      pageToken = typeof answer.nextPageToken === "string" ? answer.nextPageToken : undefined;
      if (!pageToken) break;
    }
    return { ids, more: Boolean(pageToken) };
  }
  const readMail = ({ mine, call }: Opened, id: string) =>
    call(mine.tools.get!, {
      path: { userId: "me", id },
      query: { format: "metadata", metadataHeaders: ["From", "Subject", "In-Reply-To", "Auto-Submitted"] },
    });
  /** The messages, and the ids of those that couldn't be read. When none could, the app is away: that is thrown. */
  async function readAll(opened: Opened, ids: readonly string[]) {
    const read: Json[] = [];
    const missed: string[] = [];
    let first: unknown;
    for (let at = 0; at < ids.length; at += 4)
      await Promise.all(
        ids.slice(at, at + 4).map((id) =>
          readMail(opened, id).then(
            (message) => read.push(message),
            (error: unknown) => {
              first ??= error;
              missed.push(id);
            },
          ),
        ),
      );
    if (missed.length && missed.length === ids.length && ids.length > 1) throw first;
    return { read, missed };
  }

  /**
   * Whether an e-mail answers one the account sent while a triggered routine ran: a machine's answer to it, or any that came before the
   * run was over. A person who answers later is a person writing.
   */
  async function answersRun({ mine, call }: Opened, message: Json, at: number, busy: Busy): Promise<boolean> {
    const to = /<([^<>\s"]+)>/.exec(String(header(message, "in-reply-to") ?? ""))?.[1];
    if (!to || !busy.length) return false;
    const found = await call(mine.tools.list, { path: { userId: "me" }, query: { q: `in:sent rfc822msgid:${to}` } });
    const [sent] = list(found.messages);
    if (typeof sent?.id !== "string") return false;
    const original = await call(mine.tools.get!, {
      path: { userId: "me", id: sent.id },
      query: { format: "metadata", metadataHeaders: ["Subject"] },
    });
    const written = Number(original.internalDate);
    const run = busy.find((one) => written >= one.from && written <= one.to);
    const machine = /^auto-/i.test(String(header(message, "auto-submitted") ?? ""));
    return !!run && (machine || at <= run.to);
  }
  async function events({ mine, call }: Opened, query: Json) {
    const out: Json[] = [];
    let pageToken: string | undefined;
    for (let page = 0; page < PAGES; page++) {
      const answer = await call(mine.tools.list, {
        path: { calendarId: "primary" },
        query: { maxResults: 250, showDeleted: false, ...query, ...(pageToken ? { pageToken } : {}) },
      });
      if (!Array.isArray(answer.items)) throw unknownAnswer();
      out.push(...list(answer.items));
      pageToken = typeof answer.nextPageToken === "string" ? answer.nextPageToken : undefined;
      if (!pageToken) return out;
    }
    throw new AppWatchError("failed", "there is more than can be read at once");
  }
  /** How it stands when the routine is turned on: nothing before now counts. */
  async function begin(slug: string, trigger: AppTrigger): Promise<AppState> {
    const at = now();
    if (trigger.source === "mail" || trigger.when === "starting") return { cursor: at, seen: [] };
    const ahead = await within(slug, trigger, (opened) =>
      events(opened, { timeMin: iso(at), timeMax: iso(at + EVENTS_AHEAD_MS), singleEvents: false }),
    );
    return { cursor: at, seen: [], starts: startsOf(ahead, at) };
  }

  /**
   * What came since the last look, and how it stands after it. `next`: when to look again, when that is before the usual. `lost`: how
   * many e-mails were tried for the last time and couldn't be read.
   */
  async function look(
    slug: string,
    trigger: AppTrigger,
    state: AppState,
    { armedAt, busy }: { armedAt: number; busy: Busy },
  ): Promise<{ items: AppItem[]; skipped: AppItem[]; lost?: number; state: AppState; next?: number }> {
    const at = now();
    // A clock put back must not leave a time ahead as the last look.
    const cursor = Math.max(Math.min(state.cursor, at), at - CATCH_UP_MS);
    const seen = new Set(state.seen);
    const after = (ids: readonly string[], more: Partial<AppState> = {}): AppState => ({
      ...state,
      cursor: at,
      seen: [...new Set([...state.seen, ...ids])].slice(-SEEN_KEPT),
      ...more,
    });
    return within(slug, trigger, async (opened) => {
      if (trigger.source === "mail") {
        const { ids, more } = await mailIds(opened, trigger, cursor - OVERLAP_MS);
        if (more) throw new AppWatchError("failed", "there is more than can be read at once");
        const fresh = ids.filter((id) => !seen.has(id)).toReversed(); // Gmail lists the newest first
        const waiting = [...(state.waiting ?? []), ...fresh];
        const { read, missed } = await readAll(opened, waiting.slice(0, READ_AT_ONCE));
        const unread: Record<string, number> = {};
        for (const id of missed) unread[id] = (state.unread?.[id] ?? 0) + 1;
        const again = missed.filter((id) => unread[id]! < UNREAD_TRIES);
        const items: AppItem[] = [];
        const skipped: AppItem[] = [];
        for (const message of read) {
          const item = mailItem(message);
          if (!item || item.at < armedAt || opened.own.has(addressIn(item.from) ?? "")) continue;
          ((await answersRun(opened, message, item.at, busy)) ? skipped : items).push(item);
        }
        const rest = waiting.slice(READ_AT_ONCE);
        // Read a few at a time, they come in any order.
        const byTime = (some: AppItem[]) => some.toSorted((a, b) => a.at - b.at);
        return {
          items: byTime(items),
          skipped: byTime(skipped),
          ...(missed.length > again.length ? { lost: missed.length - again.length } : {}),
          state: {
            cursor: at,
            // All of this list is kept: the next one asks from a little before now.
            seen: [...new Set([...state.seen, ...fresh])].slice(-(SEEN_KEPT + ids.length)),
            ...(rest.length || again.length ? { waiting: [...rest, ...again] } : {}),
            ...(again.length ? { unread } : {}),
          },
          ...(rest.length ? { next: at + MIN } : {}),
        };
      }
      /** An event the account itself made or changed while a triggered routine ran: taken for the routine's. */
      const madeInRun = (event: Json, when: number) =>
        isMine(event, opened.own) && busy.some((run) => when >= run.from && when <= run.to);
      if (trigger.when === "starting") {
        const lead = trigger.lead! * MIN;
        const ahead = await events(opened, {
          timeMin: iso(at),
          timeMax: iso(at + lead + 6 * MIN),
          singleEvents: true,
          orderBy: "startTime",
        });
        const items: AppItem[] = [];
        const skipped: AppItem[] = [];
        let next: number | undefined;
        for (const event of ahead) {
          const starts = Date.parse(startOf(event));
          const key = `${String(event.id)}@${startOf(event)}`;
          // One of the whole day starts at no hour.
          if (!object(event.start) || !event.start.dateTime || seen.has(key) || starts <= at) continue;
          if (starts - lead > at) next = Math.min(next ?? Infinity, starts - lead);
          else if (starts - lead >= armedAt) {
            const item = eventItem(event, trigger, at);
            if (item)
              (madeInRun(event, Date.parse(String(event.created))) ? skipped : items).push({ ...item, id: key });
          }
        }
        return {
          items,
          skipped,
          state: after([...items, ...skipped].map((item) => item.id)),
          ...(next ? { next } : {}),
        };
      }
      const changed = await events(opened, {
        updatedMin: iso(cursor - OVERLAP_MS),
        singleEvents: false,
        orderBy: "updated",
      });
      const items: AppItem[] = [];
      const skipped: AppItem[] = [];
      const keys: string[] = [];
      const starts = { ...state.starts };
      for (const event of changed) {
        const id = String(event.id);
        const key = `${id}@${startOf(event)}`;
        const updated = Date.parse(String(event.updated));
        const isNew = !(id in starts) && (Date.parse(String(event.created)) >= armedAt || isInvitation(event));
        const moved = id in starts && starts[id] !== startOf(event);
        starts[id] = startOf(event);
        if (seen.has(key) || (!isNew && !moved)) continue;
        keys.push(key);
        const item = eventItem(event, trigger, updated);
        if (!item) continue;
        (madeInRun(event, updated) ? skipped : items).push(item);
      }
      return { items, skipped, state: after(keys, { starts: startsOf([], at, starts) }) };
    });
  }

  /** What the trigger would have started in the last seven days. With `all`, what came whatever the conditions say. */
  async function preview(slug: string, trigger: AppTrigger, { all = false, show = 3 } = {}): Promise<AppPreview> {
    const at = now();
    const wanted = all ? { ...trigger, conditions: [] } : trigger;
    return within(slug, wanted, async (opened) => {
      let items: AppItem[];
      let more = false;
      if (trigger.source === "mail") {
        const found = await mailIds(opened, wanted, at - 7 * DAY, 1);
        more = found.more || found.ids.length > PREVIEW_READ;
        items = (await readAll(opened, found.ids.slice(0, PREVIEW_READ))).read.flatMap((one) => mailItem(one) ?? []);
      } else if (trigger.when === "starting") {
        const lead = trigger.lead! * MIN;
        const past = await events(opened, { timeMin: iso(at - 7 * DAY), timeMax: iso(at), singleEvents: true });
        items = past
          .filter((event) => object(event.start) && event.start.dateTime && Date.parse(startOf(event)) - lead <= at)
          .flatMap((event) => eventItem(event, wanted, Date.parse(startOf(event)) - lead) ?? []);
      } else {
        const changed = await events(opened, {
          updatedMin: iso(at - 7 * DAY),
          singleEvents: false,
          orderBy: "updated",
        });
        items = changed
          .filter((event) => Date.parse(String(event.created)) >= at - 7 * DAY)
          .flatMap((event) => eventItem(event, wanted, Date.parse(String(event.created))) ?? []);
      }
      const sorted = items.filter((item) => Number.isFinite(item.at)).toSorted((a, b) => b.at - a.at);
      // Those of one look are one run.
      const runs = new Set(sorted.map((item) => Math.floor(item.at / (5 * MIN)))).size;
      return { runs, more, items: sorted.slice(0, show).map(({ title, at: when }) => ({ title, at: iso(when) })) };
    });
  }

  /** What came last, newest first, for a run somebody asks for by hand. */
  async function newest(slug: string, trigger: AppTrigger, count: number): Promise<AppItem[]> {
    const since = now() - 7 * DAY;
    return within(slug, trigger, async (opened) => {
      if (trigger.when === "starting") {
        const at = now();
        const ahead = await events(opened, {
          timeMin: iso(at),
          timeMax: iso(at + NEXT_WITHIN_MS),
          singleEvents: true,
          orderBy: "startTime",
        });
        return ahead
          .filter((event) => object(event.start) && event.start.dateTime && Date.parse(startOf(event)) > at)
          .flatMap((event) => eventItem(event, trigger, at) ?? [])
          .slice(0, count)
          .toReversed();
      }
      if (trigger.source === "mail") {
        const { ids } = await mailIds(opened, trigger, since, 1);
        const { read } = await readAll(opened, ids.slice(0, Math.min(count, READ_AT_ONCE)));
        return read.flatMap((message) => mailItem(message) ?? []).toSorted((a, b) => b.at - a.at);
      }
      const changed = await events(opened, { updatedMin: iso(since), singleEvents: false, orderBy: "updated" });
      return changed
        .flatMap((event) => eventItem(event, trigger, Date.parse(String(event.updated))) ?? [])
        .toSorted((a, b) => b.at - a.at)
        .slice(0, count);
    });
  }

  return {
    async accounts(slug: string): Promise<WatchableAccount[]> {
      return (await sources(slug)).map(({ tools: _tools, ...one }) => one);
    },
    begin,
    look,
    preview,
    newest,
    /** The apps are asked again at the next look: one was connected, or taken away. */
    forget: () => known.clear(),
  };
}
export type AppWatch = ReturnType<typeof createAppWatch>;

/** What came, as the routine is handed it: 20 written out, the rest a line each, all with the id the bot finds them by. */
export function itemsText(source: AppSource, items: readonly AppItem[], account: string | null): string {
  const shown = items.slice(0, 20).map((item, index) => {
    const lines =
      source === "mail"
        ? [`From: ${item.from}`, `Subject: ${item.title}`, `When: ${iso(item.at)}`, `Begins: ${item.text}`]
        : [`Title: ${item.title}`, `Starts: ${item.starts ?? ""}`, `Organizer: ${item.from}`, `Where: ${item.text}`];
    const said = [...lines.filter((line) => !line.endsWith(": ")), `Id: ${item.id}`];
    return [`${index + 1}.`, ...said.map((line) => `   ${line}`)].join("\n");
  });
  const rest = items.slice(20).map((item, index) => `${index + 21}. ${item.title.slice(0, 80)} · Id: ${item.id}`);
  const what = source === "mail" ? "e-mail(s)" : "event(s)";
  return [`${items.length} new ${what}${account ? ` in account ${account}` : ""}:`, ...shown, ...rest].join("\n");
}
