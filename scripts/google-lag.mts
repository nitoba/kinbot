// How late a real Gmail and Google Calendar show what they just took (docs/design/UNDO-RECEIPT.md): what Undo, in the receipt, relies
// on. It changes things in a real account, so it does nothing without `--go`, and only touches what is surely there for it: e-mails
// the account sent to itself whose subject starts with "Teste Kinbot", and one event it makes itself in a calendar whose name does.
//
// All is put back at the end, also when something fails or it is told to stop, in a session of its own; what is read then says whether
// it was. It never asks for more than 30 things a minute: Google refused after some 60 quick ones.
//
// It goes through Executor as Undo does: the gateway's own proxy and session (`executor-proxy.mts`, `executor-send-file.mts`). What it
// prints is times, counts and fixed words: no name, address, subject, id or word of the app's.
import { randomBytes } from "node:crypto";
import { fileURLToPath } from "node:url";
import { executorConfiguration } from "../server/executor-config.mts";
import { createExecutorProxy } from "../server/executor-proxy.mts";
import { executorSession, scrubber } from "../server/executor-send-file.mts";
import { appStatus, isLimited, object, type Json } from "../server/receipt-calls.mts";

const NAME = "Teste Kinbot";
const USAGE = `Usage: node scripts/google-lag.mts [--go] [--seconds 20]
  [--mail-app SLUG --mail-account ID] [--calendar-app SLUG --calendar-account ID --calendar CALENDAR_ID]

Before: send two e-mails from the account to itself, with the subject "${NAME}", and make a calendar called "${NAME}".
Executor is the one in the environment, as for scripts/executor-check.mts (EXECUTOR_URL and EXECUTOR_TOKEN_FILE, or the
EXECUTOR_CLOUD_ ones with EXECUTOR_BACKEND=cloud). SLUG and ID are the app's name in Executor and the account's id there.
Without --go it only says what it would do. It takes some 10 minutes, and prints one line of JSON for each change.
Ctrl-C puts everything back first: wait for it.`;

type App = { app: string; account: string };
export type LagOptions = { mail?: App; calendar?: App & { id: string }; seconds: number };
/** `minute`: how long the limit of `MOST` counts; `calm`: how long an app that wants fewer requests is left alone. */
export type Pace = { gap: number; slow: number; minute: number; calm: number; check: number };
const PACE: Pace = { gap: 700, slow: 3_000, minute: 60_000, calm: 20_000, check: 3_000 };
/** Things asked for in a minute, whatever for. */
export const MOST = 30;
/** Reads after one change: the first ones close together. */
const READS = 12;
const QUICK = 8;
type Request = Parameters<typeof executorSession>[0];
type Item = { ok: true; value: unknown } | { ok: false; limited: boolean; gone: boolean };
type Call = { tool: string; path: Json; query?: Json; body?: Json };

/** Stops everything; its words are this file's own. */
class Stop extends Error {}
/** Waits; given up at once when it is told to stop. */
const pause = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((resolve) => {
    if (signal?.aborted) return resolve();
    const over = () => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", over);
      resolve();
    };
    const timer = setTimeout(over, ms);
    signal?.addEventListener("abort", over);
  });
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
/** The labels this moves, and the one Gmail moves with them. */
const MOVED = ["STARRED", "UNREAD", "TRASH", "INBOX"];
/** Something to give back: `name` says which without a word of the app's. */
type Owed = { name: string; app: App; put: Call; look: Call; isBack: (found: Item) => boolean };
/** The one address of a header, or "". */
function address(value: unknown): string {
  const found = /^(?:[^<>,]*<([^<>,\s]+@[^<>,\s]+)>|([^<>,\s]+@[^<>,\s]+))$/.exec(text(value).trim());
  return (found?.[1] ?? found?.[2] ?? "").toLowerCase();
}

/** Whether everything was put back. Throws what stopped it, once that is done. */
export async function googleLag(
  request: Request,
  { mail, calendar, seconds }: LagOptions,
  say: (line: Json) => void,
  { signal, pace = PACE }: { signal?: AbortSignal; pace?: Pace } = {},
): Promise<boolean> {
  type Session = ReturnType<typeof executorSession>;
  const scrub = scrubber("", "");
  const newSession = async () => {
    const made = executorSession(request, "google-lag", { client: "kinbot-lag", callMs: 45_000 });
    await made.open();
    return made;
  };
  let limited = 0;
  /** When each thing of the last minute was asked for, and until when nothing is changed. */
  let asked: number[] = [];
  let calmUntil = 0;
  /** Waits until so many more fit in the minute. */
  async function room(count: number, stop?: AbortSignal) {
    for (;;) {
      const since = Date.now() - pace.minute;
      asked = asked.filter((at) => at > since);
      if (stop?.aborted || asked.length + count <= MOST) return;
      await pause(asked[asked.length + count - MOST - 1]! - since + 1, stop);
    }
  }
  /** Some calls in one message. Executor's question before a change is answered yes: `--go` is that yes. */
  async function send(
    session: Session,
    { app, account }: App,
    calls: readonly Call[],
    write: boolean,
    stop?: AbortSignal,
  ): Promise<Item[]> {
    if (write) await pause(calmUntil - Date.now(), stop);
    await room(calls.length, stop);
    if (stop?.aborted) throw new Stop("it was told to stop");
    asked.push(...calls.map(() => Date.now()));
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
      const error = object(item) && object(item.error) ? item.error : {};
      const tooMany = isLimited(error);
      if (tooMany) {
        limited++;
        calmUntil = Date.now() + pace.calm;
      }
      return { ok: false, limited: tooMany, gone: [404, 410].includes(appStatus(error) ?? 0) };
    });
  }
  const session = await newSession();
  async function must(app: App, calls: readonly Call[], write: boolean, what: string): Promise<unknown[]> {
    for (let tries = 0; ; tries++) {
      const all = await send(session, app, calls, write, signal);
      if (all.every((one) => one.ok)) return all.map((one) => (one as { value: unknown }).value);
      // A change isn't asked for twice: it may have been made.
      if (write || tries === 3 || !all.some((one) => !one.ok && one.limited)) throw new Stop(`${what} didn't work`);
      await pause(pace.calm, signal);
    }
  }

  /** What is to be given back, written down before it is changed. */
  const owed: Owed[] = [];
  /** Gives each back by itself, whatever became of the others, and reads whether it is; the names of those that aren't surely. */
  async function giveBack(): Promise<string[]> {
    const left: string[] = [];
    let own: Session | null = null;
    /** Again in a new session when one fails: doing the same once more changes nothing. */
    const ask = async (app: App, call: Call, write: boolean): Promise<Item | null> => {
      try {
        own ??= await newSession();
        return (await send(own, app, [call], write))[0]!;
      } catch {
        own = null;
        return null;
      }
    };
    for (const { name, app, put, look, isBack } of owed) {
      let done = false;
      for (let tries = 0; tries < 6 && !done; tries++) {
        if (tries) await pause(pace.check * tries);
        const found = await ask(app, put, true);
        done = found?.ok === true || (found !== null && !found.ok && found.gone);
      }
      // Twice in a row: one read may be of before all this.
      let seen = 0;
      for (let tries = done ? 0 : 8; tries < 8 && seen < 2; tries++) {
        await pause(tries ? pace.check : 0);
        const found = await ask(app, look, false);
        seen = found && isBack(found) ? seen + 1 : 0;
      }
      if (seen < 2) left.push(name);
    }
    await (own as Session | null)?.close();
    return left;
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
    // All of it fits in what is left of the minute, or it would stop in the middle.
    await room(reads.length * (READS + 1) + changes.length, signal);
    limited = 0;
    const before = (await must(app, reads, false, `reading before ${op}`)).map((one) => shotOf(one as Json));
    const things = before.map(follow);
    const values: Json[] = [];
    let answer: unknown;
    const began = Date.now();
    for (const change of changes) [answer] = await must(app, [change], true, op);
    const done = Date.now();
    let failed = 0;
    for (let count = 0; count < READS; count++) {
      if (Date.now() >= done + seconds * 1000) break;
      if (count) await pause(count < QUICK ? pace.gap : pace.slow, signal);
      const all = await send(session, app, reads, false, signal).catch(() => null);
      if (signal?.aborted) throw new Stop("it was told to stop");
      const ms = Date.now() - done;
      if (!all?.every((one) => one.ok)) {
        failed++;
        await pause(calmUntil - Date.now(), signal);
        continue;
      }
      for (const [index, one] of all.entries()) {
        const value = (one as { value: Json }).value;
        if (!index) values.push(value);
        things[index]!.see(shotOf(value), ms);
      }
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
      query: { format: "metadata", metadataHeaders: ["Subject", "From", "To"] },
    });
    const [profile] = await must(
      app,
      [{ tool: mailTool("GetProfile"), path: { userId: "me" } }],
      false,
      "asking whose account it is",
    );
    const me = object(profile) ? address(profile.emailAddress) : "";
    if (!me) throw new Stop("the account doesn't say whose it is");
    const [found] = await must(
      app,
      [
        {
          tool: mailTool("MessagesList"),
          path: { userId: "me" },
          query: { q: `subject:"${NAME}" from:me to:me` },
        },
      ],
      false,
      "looking for the test e-mails",
    );
    const listed = object(found) && Array.isArray(found.messages) ? found.messages : [];
    const ids = listed.flatMap((one) => (object(one) && text(one.id) ? [text(one.id)] : [])).slice(0, 10);
    const all = ids.length ? await must(app, ids.map(get), false, "reading the test e-mails") : [];
    // The search is only a help: what is changed starts with that name, and the account itself sent it to itself alone.
    const ours = (all as Json[]).filter((one) => {
      const headers = object(one.payload) && Array.isArray(one.payload.headers) ? one.payload.headers : [];
      const header = (name: string) => {
        const same = headers.filter((each) => object(each) && text(each.name).toLowerCase() === name);
        return same.length === 1 ? text(same[0].value) : "";
      };
      const labels = list(one.labelIds);
      return (
        header("subject").startsWith(NAME) &&
        address(header("from")) === me &&
        address(header("to")) === me &&
        labels.includes("SENT") &&
        !labels.includes("TRASH")
      );
    });
    if (ours.length < 2)
      throw new Stop(`there aren't two e-mails from the account to itself whose subject starts with "${NAME}"`);
    const [a, b] = ours.slice(0, 2).map((one) => ({ id: text(one.id), labels: list(one.labelIds) })) as [Kept, Kept];
    const modify = (body: Json): Call => ({ tool: mailTool("MessagesModify"), path: mailPath(a.id), body });
    const batch = (body: Json): Call => ({
      tool: mailTool("MessagesBatchModify"),
      path: { userId: "me" },
      body: { ids: [a.id, b.id], ...body },
    });
    const star = !a.labels.includes("STARRED");
    const unread = !a.labels.includes("UNREAD");
    for (const [index, { id, labels }] of [a, b].entries()) {
      const had = MOVED.filter((one) => labels.includes(one));
      const body = { addLabelIds: had, removeLabelIds: MOVED.filter((one) => !had.includes(one)) };
      owed.push({
        name: `e-mail ${index + 1}, counting from the newest`,
        app,
        put: { ...modify(body), path: mailPath(id) },
        look: get(id),
        isBack: (now) =>
          now.ok &&
          object(now.value) &&
          MOVED.every((one) => list((now.value as Json).labelIds).includes(one) === had.includes(one)),
      });
    }
    await measure("modify", app, [get(a.id)], label("STARRED", star), [modify(turn("STARRED", star))], saysWhat);
    const twice = [modify(turn("STARRED", !star)), modify(turn("UNREAD", unread))];
    await measure("modify, twice in a row", app, [get(a.id)], label("UNREAD", unread), twice, saysWhat);
    const both = [get(a.id), get(b.id)];
    await measure("batchModify", app, both, label("UNREAD", !unread), [batch(turn("UNREAD", !unread))]);
    const trash = (name: string): Call => ({ tool: mailTool(name), path: mailPath(a.id) });
    await measure("trash", app, [get(a.id)], label("TRASH", true), [trash("MessagesTrash")], saysWhat);
    await measure("untrash", app, [get(a.id)], label("TRASH", false), [trash("MessagesUntrash")], saysWhat);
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
    // An id of its own (letters to v and digits, as Google wants): it is known also when the answer is lost.
    const eventId = `kinbotlag${randomBytes(12).toString("hex")}`;
    const event = { id: eventId, summary: `${NAME} 0`, start: day(10), end: day(11) };
    const query = { sendUpdates: "none" };
    const path = { calendarId, eventId };
    const get: Call = { tool: calendarTool("EventsGet"), path };
    const remove: Call = { tool: calendarTool("EventsDelete"), path, query };
    owed.push({
      name: "the test event",
      app,
      put: remove,
      look: get,
      isBack: (found) => (found.ok ? object(found.value) && found.value.status === "cancelled" : found.gone),
    });
    await must(
      app,
      [{ tool: calendarTool("EventsInsert"), path: { calendarId }, query, body: event }],
      true,
      "making the test event",
    );
    const change = (body: Json): Call => ({ tool: calendarTool("EventsPatch"), path, query, body });
    const patch = (number: number) => change({ summary: `${NAME} ${number}` });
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
    await measure("patch", app, [get], called(1), [patch(1)], compare);
    await measure("patch, twice in a row", app, [get], called(3), [patch(2), patch(3)], compare);
    // Whether `updated` moves with this too.
    const colour = shot((value) => value.colorId === "5");
    await measure("patch, only the colour", app, [get], colour, [change({ colorId: "5" })], compare);
    const cancelled = shot((value) => value.status === "cancelled");
    await measure("delete", app, [get], cancelled, [remove]);
  }

  let stopped: unknown;
  try {
    if (mail) await mails(mail);
    if (calendar) await events(calendar);
  } catch (error) {
    stopped = error;
  }
  void session.close().catch(() => {});
  const left = await giveBack();
  if (owed.length) say(left.length ? { end: "not surely back", left } : { end: "all is back" });
  if (stopped) throw stopped;
  return !left.length;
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
        options.mail && `two e-mails from the account to itself whose subject starts with "${NAME}"`,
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
  const stop = new AbortController();
  // The terminal may be gone too: what is printed then goes nowhere, and is no reason not to put things back.
  for (const out of [process.stdout, process.stderr]) out.on("error", () => {});
  for (const name of ["SIGINT", "SIGTERM", "SIGHUP"] as const)
    process.on(name, () => {
      if (!stop.signal.aborted) console.error("Stopping. The test things are put back first: wait.");
      stop.abort();
    });
  const back = await googleLag(
    (slug, init) => proxy.request(slug, { ...init, asBot: false, gated: false }),
    options,
    (line) => console.log(JSON.stringify(line)),
    { signal: stop.signal },
  );
  if (!back) process.exitCode = 1;
}

if (process.argv[1] === fileURLToPath(import.meta.url))
  main().then(
    () => process.exit(),
    (error) => {
      // Any other error may have the app's words in it, or whose account it is.
      console.error(`Stopped: ${error instanceof Stop ? error.message : "Executor didn't answer, or refused"}.`);
      process.exit(1);
    },
  );
