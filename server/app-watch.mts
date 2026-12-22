// What a connected e-mail or calendar has that is new, for the routines that start with it (routine-triggers.mts). Kinbot looks by
// itself, with no AI: it calls the app's own tools that only read, through Executor as the bot would (`executorProxy.request`), so the
// bot's place on Executor's list, its level for the app, a Never rule, Disconnect and Replace token all hold here too. An app is known
// by its tools, not its name: Gmail (`gmailUsersMessagesList` and `…Get`) and Google Calendar (`calendarEventsList`).
//
// - An e-mail Gmail says was sent from the account, or from another account connected here, never counts, so a routine that writes an
//   e-mail can't start itself with it. The same for an event made or changed from the account while the routine was running.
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
  /** Calendar: when each event starts, to tell a new time from any other change. */
  starts?: Record<string, string>;
};
/** While a routine of the same trigger ran: what the account itself did then is taken for the routine's. */
export type Busy = readonly { from: number; to: number }[];

export type AppWatchWhy = "no-app" | "signed-out" | "app-level" | "failed";
export class AppWatchError extends Error {
  why: AppWatchWhy;
  constructor(why: AppWatchWhy, message: string = why) {
    super(message);
    this.why = why;
  }
}

const TOOLS = {
  mail: { list: /(?:^|\.)gmailUsersMessagesList$/, get: /(?:^|\.)gmailUsersMessagesGet$/ },
  calendar: { list: /(?:^|\.)calendarEventsList$/ },
} as const;
const MIN = 60_000;
const DAY = 86_400_000;
/** Looked at again from this long before the last look: Gmail may list a message a little after its time. */
const OVERLAP_MS = 10 * MIN;
/** After a long time away (a sign-in that ran out, an older Kinbot), no more than this is caught up. */
const CATCH_UP_MS = 7 * DAY;
const SEEN_KEPT = 1_000;
const PAGES = 5;
/** Messages read in one look; the rest at the next, oldest first. */
const READ_AT_ONCE = 100;
const PREVIEW_READ = 25;
const EVENTS_AHEAD_MS = 90 * DAY;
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

const header = (message: Json, name: string) => {
  const payload = object(message.payload) ? message.payload : {};
  const found = list(payload.headers).find((one) => String(one.name).toLowerCase() === name);
  return found?.value;
};
const ENTITY: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', "#39": "'" };
function mailItem(message: Json): AppItem | null {
  const at = Number(message.internalDate);
  if (typeof message.id !== "string" || !Number.isFinite(at)) return null;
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
const isMine = (event: Json) =>
  (object(event.creator) && event.creator.self === true) || (object(event.organizer) && event.organizer.self === true);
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
  type Found = WatchableAccount & { tools: { list: string; get?: string } };
  const known = new Map<string, { at: number; found: Promise<Found[]> }>();

  async function find(slug: string): Promise<Found[]> {
    const from = executor(slug);
    if (!from) return [];
    const out: Found[] = [];
    for (const app of await from.apps()) {
      const names = (await from.tools(app.id).catch(() => [])).map((tool) => tool.name);
      for (const source of ["mail", "calendar"] as const) {
        const listed = names.find((name) => TOOLS[source].list.test(name));
        const get = source === "mail" ? names.find((name) => TOOLS.mail.get.test(name)) : undefined;
        if (!listed || (source === "mail" && !get)) continue;
        const allowed = await Promise.all([listed, get].map((name) => (name ? mayRead(slug, app.slug, name) : "yes")));
        const accounts = app.requirements.flatMap((one) => one.accounts.filter((account) => account.linked));
        const base = { source, app: app.slug, appName: app.name, tools: { list: listed, ...(get ? { get } : {}) } };
        const level = allowed.includes("no") ? "app-level" : "ok";
        for (const account of accounts)
          out.push({
            ...base,
            account: account.id,
            accountName: account.name,
            state: account.signIn === "saved" ? level : "signed-out",
          });
        if (!accounts.length)
          out.push({
            ...base,
            account: null,
            accountName: app.name,
            state: app.status === "ready" ? level : "signed-out",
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
    // Not from what was read a minute ago: a level taken away holds at once.
    for (const tool of Object.values(mine.tools)) {
      const may = await mayRead(slug, trigger.app, tool);
      if (may !== "yes") throw new AppWatchError(may === "no" ? "app-level" : "failed", "the bot's level for the app");
    }
    const session = executorSession(request, slug, { client: "kinbot-routines", callMs: 45_000 });
    const scrub = scrubber("", "");
    await session.open();
    const call = async (tool: string, input: Json): Promise<Json> => {
      const calls = {
        path: `tools[${JSON.stringify(trigger.app)}].${tool}`,
        input: { ...(trigger.account ? { accountId: trigger.account } : {}), input },
      };
      const result = await session.tool("call", { calls }, scrub, { write: false });
      const value = appValue(result);
      const execution = object(result.execution) ? result.execution : {};
      const inner = object(execution.value) ? execution.value : {};
      if (result.status !== "completed" || execution.ok === false || inner.ok === false || !value)
        throw new AppWatchError("failed", `the app answered ${String(result.status ?? "nothing")}`);
      return value;
    };
    const own = all.filter((one) => one.source === "mail").map((one) => one.accountName);
    return { mine, own, call, close: () => void session.close() };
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
        query: { q: mailQuery(trigger, after, own), maxResults: 100, ...(pageToken ? { pageToken } : {}) },
      });
      ids.push(...list(answer.messages).flatMap(({ id }) => (typeof id === "string" ? [id] : [])));
      pageToken = typeof answer.nextPageToken === "string" ? answer.nextPageToken : undefined;
      if (!pageToken) break;
    }
    return { ids, more: Boolean(pageToken) };
  }
  const readMail = ({ mine, call }: Opened, id: string) =>
    call(mine.tools.get!, {
      path: { userId: "me", id },
      query: { format: "metadata", metadataHeaders: ["From", "Subject"] },
    });
  async function readAll(opened: Opened, ids: readonly string[]) {
    const out: Json[] = [];
    for (let at = 0; at < ids.length; at += 4)
      out.push(...(await Promise.all(ids.slice(at, at + 4).map((id) => readMail(opened, id)))));
    return out;
  }
  async function events({ mine, call }: Opened, query: Json) {
    const out: Json[] = [];
    let pageToken: string | undefined;
    for (let page = 0; page < PAGES; page++) {
      const answer = await call(mine.tools.list, {
        path: { calendarId: "primary" },
        query: { maxResults: 250, showDeleted: false, ...query, ...(pageToken ? { pageToken } : {}) },
      });
      out.push(...list(answer.items));
      pageToken = typeof answer.nextPageToken === "string" ? answer.nextPageToken : undefined;
      if (!pageToken) break;
    }
    return out;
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

  /** What came since the last look, and how it stands after it. `next`: when to look again, when that is before the usual. */
  async function look(
    slug: string,
    trigger: AppTrigger,
    state: AppState,
    { armedAt, busy }: { armedAt: number; busy: Busy },
  ): Promise<{ items: AppItem[]; state: AppState; next?: number }> {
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
        const { ids } = await mailIds(opened, trigger, cursor - OVERLAP_MS);
        const fresh = ids.filter((id) => !seen.has(id)).toReversed(); // Gmail lists the newest first
        const reading = fresh.slice(0, READ_AT_ONCE);
        const items = (await readAll(opened, reading)).flatMap((message) => mailItem(message) ?? []);
        const rest = fresh.length > reading.length;
        return {
          items: items.filter((item) => item.at >= armedAt),
          // With more to read, the next look starts where this one did.
          state: after(reading, rest ? { cursor } : {}),
          ...(rest ? { next: at + MIN } : {}),
        };
      }
      if (trigger.when === "starting") {
        const lead = trigger.lead! * MIN;
        const ahead = await events(opened, {
          timeMin: iso(at),
          timeMax: iso(at + lead + 6 * MIN),
          singleEvents: true,
          orderBy: "startTime",
        });
        const items: AppItem[] = [];
        let next: number | undefined;
        for (const event of ahead) {
          const starts = Date.parse(startOf(event));
          const key = `${String(event.id)}@${startOf(event)}`;
          // One of the whole day starts at no hour.
          if (!object(event.start) || !event.start.dateTime || seen.has(key) || starts <= at) continue;
          if (starts - lead > at) next = Math.min(next ?? Infinity, starts - lead);
          else if (starts - lead >= armedAt) {
            const item = eventItem(event, trigger, at);
            if (item) items.push({ ...item, id: key });
          }
        }
        return { items, state: after(items.map((item) => item.id)), ...(next ? { next } : {}) };
      }
      const changed = await events(opened, {
        updatedMin: iso(cursor - OVERLAP_MS),
        singleEvents: false,
        orderBy: "updated",
      });
      const items: AppItem[] = [];
      const keys: string[] = [];
      const starts = { ...state.starts };
      for (const event of changed) {
        const id = String(event.id);
        const key = `${id}@${startOf(event)}`;
        const updated = Date.parse(String(event.updated));
        const isNew = Date.parse(String(event.created)) >= armedAt && !(id in starts);
        const moved = id in starts && starts[id] !== startOf(event);
        starts[id] = startOf(event);
        if (seen.has(key) || (!isNew && !moved)) continue;
        keys.push(key);
        if (isMine(event) && busy.some((run) => updated >= run.from && updated <= run.to)) continue;
        const item = eventItem(event, trigger, updated);
        if (item) items.push(item);
      }
      return { items, state: after(keys, { starts: startsOf([], at, starts) }) };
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
        items = (await readAll(opened, found.ids.slice(0, PREVIEW_READ))).flatMap((message) => mailItem(message) ?? []);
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

  return {
    async accounts(slug: string): Promise<WatchableAccount[]> {
      return (await sources(slug)).map(({ tools: _tools, ...one }) => one);
    },
    begin,
    look,
    preview,
    forget: () => known.clear(),
  };
}
export type AppWatch = ReturnType<typeof createAppWatch>;

/** What came, as the routine is handed it: at most 20, short, each with the id the bot finds it by. */
export function itemsText(source: AppSource, items: readonly AppItem[], account: string | null): string {
  const shown = items.slice(0, 20).map((item, index) => {
    const lines =
      source === "mail"
        ? [
            `From: ${item.from}`,
            `Subject: ${item.title}`,
            `When: ${new Date(item.at).toISOString()}`,
            `Begins: ${item.text}`,
          ]
        : [`Title: ${item.title}`, `Starts: ${item.starts ?? ""}`, `Organizer: ${item.from}`, `Where: ${item.text}`];
    return [
      `${index + 1}.`,
      ...lines.filter((line) => !line.endsWith(": ")).map((line) => `   ${line}`),
      `   Id: ${item.id}`,
    ].join("\n");
  });
  const rest = items.length - shown.length;
  return [
    `${items.length} new ${source === "mail" ? "e-mail(s)" : "event(s)"}${account ? ` in account ${account}` : ""}:`,
    ...shown,
    ...(rest > 0 ? [`And ${rest} more.`] : []),
  ].join("\n");
}
