// How late a real Gmail and Google Calendar show what they just took (docs/design/UNDO-RECEIPT.md): what Undo, in the receipt, relies
// on. It changes things in a real account, so it does nothing without `--go`, and only touches what is surely there for it: e-mails
// whose subject starts with "Teste Kinbot", and events it makes itself in a calendar whose name does. All is put back at the end.
//
// It goes through Executor as Undo does: the gateway's own proxy and session (`executor-proxy.mts`, `executor-send-file.mts`). What it
// prints is times, counts and fixed words: no name, address, subject, id or word of the app's.
import { fileURLToPath } from "node:url";
import { executorConfiguration } from "../server/executor-config.mts";
import { createExecutorProxy } from "../server/executor-proxy.mts";
import { executorSession, scrubber } from "../server/executor-send-file.mts";
import { isLimited, object, type Json } from "../server/receipt-calls.mts";

const NAME = "Teste Kinbot";
const USAGE = `Usage: node scripts/google-lag.mts [--go] [--seconds 20]
  [--mail-app SLUG --mail-account ID] [--calendar-app SLUG --calendar-account ID --calendar CALENDAR_ID]

Before: send yourself two e-mails with the subject "${NAME}", and make a calendar called "${NAME}".
Executor is the one in the environment, as for scripts/executor-check.mts (EXECUTOR_URL and EXECUTOR_TOKEN_FILE, or the
EXECUTOR_CLOUD_ ones with EXECUTOR_BACKEND=cloud). SLUG and ID are the app's name in Executor and the account's id there.
Without --go it only says what it would do. It takes some 4 minutes, and prints one line of JSON for each change.`;

type App = { app: string; account: string };
export type LagOptions = { mail?: App; calendar?: App & { id: string }; seconds: number; gapMs?: number };
type Request = Parameters<typeof executorSession>[0];
type Item = { ok: true; value: unknown } | { ok: false; limited: boolean };
type Call = { tool: string; path: Json; query?: Json; body?: Json };

/** Stops everything; its words are this file's own. */
class Stop extends Error {}
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const text = (value: unknown) => (typeof value === "string" ? value : "");
const list = (value: unknown) => (Array.isArray(value) ? value.filter((one) => typeof one === "string") : []);

/** One thing as a read shows it. `state`: whether it is as the change leaves it. */
type Shot = { state: boolean; versions: Record<string, string> };
/** Whether a version is lower than another: numbers and times are; an `etag` only is another one. */
const ORDER: Record<string, (a: string, b: string) => boolean> = {
  historyId: (a, b) => /^\d+$/.test(a) && /^\d+$/.test(b) && BigInt(a) < BigInt(b),
  updated: (a, b) => Date.parse(a) < Date.parse(b),
};

/** What the reads after one change say: when each thing first moved, and how often it went back. */
export function follow(before: Shot) {
  const first: Record<string, number | null> = { state: null };
  const back: Record<string, number> = { state: 0 };
  const latest = { ...before.versions };
  const past: Record<string, Set<string>> = {};
  for (const [name, value] of Object.entries(before.versions)) {
    first[name] = null;
    back[name] = 0;
    past[name] = new Set([value]);
  }
  let newStateOldVersion = 0;
  return {
    see(shot: Shot, ms: number) {
      if (shot.state) first.state ??= ms;
      else if (first.state !== null) back.state!++;
      let old = false;
      for (const [name, value] of Object.entries(shot.versions)) {
        if (value === before.versions[name]) old = true;
        if (value === latest[name]) continue;
        const lower = ORDER[name];
        if (lower ? lower(value, latest[name]!) : past[name]!.has(value)) {
          back[name]!++;
          continue;
        }
        past[name]!.add(value);
        latest[name] = value;
        first[name] ??= ms;
      }
      if (shot.state && old) newStateOldVersion++;
    },
    said: () => ({ firstSeenMs: first, wentBack: back, newStateOldVersion }),
  };
}

const mailTool = (name: string) => `users.gmailUsers${name}`;
const mailPath = (id: string) => ({ userId: "me", id });
const turn = (label: string, on: boolean) => (on ? { addLabelIds: [label] } : { removeLabelIds: [label] });
const label = (name: string, on: boolean) => (value: Json) => ({
  state: list(value.labelIds).includes(name) === on,
  versions: { historyId: text(value.historyId) },
});
const saysWhat = (answer: unknown) => ({
  hasLabelIds: object(answer) && Array.isArray(answer.labelIds),
  hasHistoryId: object(answer) && text(answer.historyId) !== "",
});
const calendarTool = (name: string) => `calendars.calendar${name}`;
const day = (hour: number) => ({ dateTime: `2035-01-10T${hour}:00:00Z`, timeZone: "UTC" });
type Kept = { id: string; labels: string[] };

export async function googleLag(
  request: Request,
  { mail, calendar, seconds, gapMs = 700 }: LagOptions,
  say: (line: Json) => void,
): Promise<void> {
  const session = executorSession(request, "google-lag", { client: "kinbot-lag", callMs: 45_000 });
  const scrub = scrubber("", "");
  let limited = 0;
  /** Some calls in one message. Executor's question before a change is answered yes: `--go` is that yes. */
  async function send({ app, account }: App, calls: readonly Call[], write = false): Promise<Item[]> {
    const given = calls.map(({ tool, ...input }) => ({
      path: `tools[${JSON.stringify(app)}].api.${tool}`,
      input: { accountId: account, input },
    }));
    let answer = await session.tool("call", { calls: given }, scrub, { write });
    for (let left = calls.length + 2; typeof answer.requestId === "string" && left > 0; left--) {
      const accept = write && answer.status === "approval-required";
      const response = accept ? { action: "accept", content: {} } : { action: "decline" };
      answer = await session.tool("resume", { requestId: answer.requestId, response }, scrub, { write });
    }
    const execution = object(answer.execution) ? answer.execution : {};
    const values = Array.isArray(execution.value) ? execution.value : [];
    return calls.map((_, index): Item => {
      const item: unknown = values[index];
      if (object(item) && item.ok === true) return { ok: true, value: item.value };
      const tooMany = object(item) && object(item.error) && isLimited(item.error);
      if (tooMany) limited++;
      return { ok: false, limited: tooMany };
    });
  }
  async function must(app: App, calls: readonly Call[], write: boolean, what: string): Promise<unknown[]> {
    for (let tries = 0; ; tries++) {
      const all = await send(app, calls, write);
      if (all.every((one) => one.ok)) return all.map((one) => (one as { value: unknown }).value);
      // A change isn't asked for twice: it may have been made.
      if (write || tries === 3 || !all.some((one) => !one.ok && one.limited)) throw new Stop(`${what} didn't work`);
      await pause(15_000);
    }
  }

  /** Makes a change (or a few in a row), and reads the things it is about until the time is over. */
  async function measure(
    op: string,
    app: App,
    reads: readonly Call[],
    shotOf: (value: Json) => Shot,
    changes: readonly Call[],
    compare?: (answer: unknown, reads: Json[]) => Json,
  ) {
    const before = (await must(app, reads, false, `reading before ${op}`)).map((one) => shotOf(one as Json));
    const things = before.map(follow);
    const values: Json[] = [];
    let answer: unknown;
    const began = Date.now();
    for (const change of changes) [answer] = await must(app, [change], true, op);
    const done = Date.now();
    let failed = 0;
    limited = 0;
    while (Date.now() < done + seconds * 1000) {
      const all = await send(app, reads).catch(() => null);
      const ms = Date.now() - done;
      if (!all?.every((one) => one.ok)) {
        failed++;
        await pause(all?.some((one) => !one.ok && one.limited) ? 15_000 : gapMs);
        continue;
      }
      for (const [index, one] of all.entries()) {
        const value = (one as { value: Json }).value;
        if (!index) values.push(value);
        things[index]!.see(shotOf(value), ms);
      }
      await pause(gapMs);
    }
    say({
      op,
      changeMs: done - began,
      reads: values.length,
      readsFailed: failed,
      limited,
      things: things.map((one) => one.said()),
      ...(compare && values.length ? { answer: compare(answer, values) } : {}),
    });
  }

  async function mails(app: App) {
    const get = (id: string): Call => ({
      tool: mailTool("MessagesGet"),
      path: mailPath(id),
      query: { format: "metadata", metadataHeaders: ["Subject"] },
    });
    const [found] = await must(
      app,
      [{ tool: mailTool("MessagesList"), path: { userId: "me" }, query: { q: `subject:"${NAME}"` } }],
      false,
      "looking for the test e-mails",
    );
    const listed = object(found) && Array.isArray(found.messages) ? found.messages : [];
    const ids = listed.flatMap((one) => (object(one) && text(one.id) ? [text(one.id)] : [])).slice(0, 10);
    const all = ids.length ? await must(app, ids.map(get), false, "reading the test e-mails") : [];
    // The search finds it anywhere in a subject, also in an answer to one: only what starts with it is for this.
    const ours = (all as Json[]).filter((one) => {
      const headers = object(one.payload) && Array.isArray(one.payload.headers) ? one.payload.headers : [];
      const subject = headers.find((header) => object(header) && text(header.name).toLowerCase() === "subject");
      return text(subject?.value).startsWith(NAME);
    });
    if (ours.length < 2) throw new Stop(`there aren't two e-mails whose subject starts with "${NAME}"`);
    const [a, b] = ours.slice(0, 2).map((one) => ({ id: text(one.id), labels: list(one.labelIds) })) as [Kept, Kept];
    const modify = (body: Json): Call => ({ tool: mailTool("MessagesModify"), path: mailPath(a.id), body });
    const batch = (body: Json): Call => ({
      tool: mailTool("MessagesBatchModify"),
      path: { userId: "me" },
      body: { ids: [a.id, b.id], ...body },
    });
    const star = !a.labels.includes("STARRED");
    const unread = !a.labels.includes("UNREAD");
    try {
      await measure("modify", app, [get(a.id)], label("STARRED", star), [modify(turn("STARRED", star))], saysWhat);
      const twice = [modify(turn("STARRED", !star)), modify(turn("UNREAD", unread))];
      await measure("modify, twice in a row", app, [get(a.id)], label("UNREAD", unread), twice, saysWhat);
      const both = [get(a.id), get(b.id)];
      await measure("batchModify", app, both, label("UNREAD", !unread), [batch(turn("UNREAD", !unread))]);
      const trash = (name: string): Call => ({ tool: mailTool(name), path: mailPath(a.id) });
      await measure("trash", app, [get(a.id)], label("TRASH", true), [trash("MessagesTrash")], saysWhat);
      await measure("untrash", app, [get(a.id)], label("TRASH", false), [trash("MessagesUntrash")], saysWhat);
    } finally {
      // As they were, whatever a read says now: it may be late.
      const moved = ["STARRED", "UNREAD", "TRASH"];
      for (const { id, labels } of [a, b]) {
        const body = {
          addLabelIds: labels.filter((one) => one === "INBOX" || moved.includes(one)),
          removeLabelIds: moved.filter((one) => !labels.includes(one)),
        };
        await must(app, [{ ...modify(body), path: mailPath(id) }], true, "putting the test e-mails back");
      }
    }
  }

  async function events({ id: calendarId, ...app }: App & { id: string }) {
    const [there] = await must(
      app,
      [{ tool: calendarTool("CalendarsGet"), path: { calendarId } }],
      false,
      "reading the calendar",
    );
    if (calendarId === "primary" || !object(there) || !text(there.summary).startsWith(NAME))
      throw new Stop(`the calendar's name doesn't start with "${NAME}"`);
    const event = { summary: `${NAME} 0`, start: day(10), end: day(11) };
    const query = { sendUpdates: "none" };
    const [made] = await must(
      app,
      [{ tool: calendarTool("EventsInsert"), path: { calendarId }, query, body: event }],
      true,
      "making the test event",
    );
    const eventId = object(made) ? text(made.id) : "";
    if (!eventId) throw new Stop("the test event has no id: delete it by hand");
    const path = { calendarId, eventId };
    const get: Call = { tool: calendarTool("EventsGet"), path };
    const remove: Call = { tool: calendarTool("EventsDelete"), path, query };
    const patch = (number: number): Call => ({
      tool: calendarTool("EventsPatch"),
      path,
      query,
      body: { summary: `${NAME} ${number}` },
    });
    const shot = (state: (value: Json) => boolean) => (value: Json) => ({
      state: state(value),
      versions: { etag: text(value.etag), updated: text(value.updated) },
    });
    const called = (number: number) => shot((value) => value.summary === `${NAME} ${number}`);
    /** What the change answered beside what is read after it. */
    const compare = (answer: unknown, reads: Json[]) => {
      const said = object(answer) ? answer : {};
      const beside = (read: Json) => ({
        etag: text(said.etag) === text(read.etag) ? "same" : "another",
        updated:
          text(said.updated) === text(read.updated)
            ? "same"
            : Date.parse(text(said.updated)) < Date.parse(text(read.updated))
              ? "the read is later"
              : "the read is earlier",
      });
      return { nextRead: beside(reads[0]!), lastRead: beside(reads.at(-1)!) };
    };
    let gone = false;
    try {
      await measure("patch", app, [get], called(1), [patch(1)], compare);
      await measure("patch, twice in a row", app, [get], called(3), [patch(2), patch(3)], compare);
      await measure(
        "delete",
        app,
        [get],
        shot((value) => value.status === "cancelled"),
        [remove],
      );
      gone = true;
    } finally {
      if (!gone) await must(app, [remove], true, "deleting the test event");
    }
  }

  await session.open();
  try {
    if (mail) await mails(mail);
    if (calendar) await events(calendar);
    say({ end: "all was put back" });
  } finally {
    await session.close();
  }
}

export function lagOptions(args: readonly string[]): (LagOptions & { go: boolean }) | null {
  const given = new Map<string, string>();
  const names = ["seconds", "mail-app", "mail-account", "calendar-app", "calendar-account", "calendar"];
  let go = false;
  for (let index = 0; index < args.length; index++) {
    const name = args[index]!.replace(/^--/, "");
    if (args[index] === "--go") go = true;
    else if (names.includes(name) && args[index]!.startsWith("--") && args[index + 1]) given.set(name, args[++index]!);
    else return null;
  }
  const seconds = Number(given.get("seconds") ?? 20);
  const app = (name: string) => {
    const [slug, account] = [given.get(`${name}-app`), given.get(`${name}-account`)];
    return slug && account ? { app: slug, account } : undefined;
  };
  const [mail, calendar, id] = [app("mail"), app("calendar"), given.get("calendar")];
  if (!(seconds >= 1 && seconds <= 120) || (!mail && !calendar) || !calendar !== !id) return null;
  return { go, seconds, ...(mail ? { mail } : {}), ...(calendar && id ? { calendar: { ...calendar, id } } : {}) };
}

async function main() {
  const options = lagOptions(process.argv.slice(2));
  if (!options) return console.log(USAGE);
  if (!options.go)
    return console.log(
      `Nothing was done. With --go it changes, and puts back, ${[
        options.mail && `two e-mails whose subject starts with "${NAME}"`,
        options.calendar && `an event it makes in the calendar given, if its name starts with "${NAME}"`,
      ]
        .filter(Boolean)
        .join(" and ")}.`,
    );
  const { profile } = executorConfiguration();
  const proxy = createExecutorProxy({
    resolveAuth: async () => null,
    profile: () => profile,
    allowed: () => true,
    approval: async () => undefined,
  });
  await googleLag(
    (slug, init) => proxy.request(slug, { ...init, asBot: false, gated: false }),
    options,
    (line) => console.log(JSON.stringify(line)),
  );
}

if (process.argv[1] === fileURLToPath(import.meta.url))
  main().catch((error) => {
    // Any other error may have the app's words in it, or whose account it is.
    console.error(
      error instanceof Stop
        ? `Stopped: ${error.message}. Look for "${NAME}" in the account before running it again.`
        : `Stopped: Executor didn't answer, or refused. Look for "${NAME}" in the account before running it again.`,
    );
    process.exitCode = 1;
  });
