// Undo, in the receipt, against a made-up Google Calendar and Gmail behind the real proxy: what counts is what is in the app after it,
// and that nothing is ever said to be back that isn't, nor done twice.
import assert from "node:assert/strict";
import { promises as fs } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { createReceiptRoutes, lineView, type Onlooker } from "./receipt-routes.mts";
import { fails } from "./fake-google.mts";
import { createReceiptStore, type StoredLine } from "./receipt-store.mts";
import { UNDO_MS } from "./receipt-undo.mts";
import { REAL_PACE, setup } from "./receipts-testkit.mts";

const EVENT = {
  summary: "Academia",
  start: { dateTime: "2026-01-07T17:00:00-03:00", timeZone: "America/Sao_Paulo" },
  end: { dateTime: "2026-01-07T18:00:00-03:00", timeZone: "America/Sao_Paulo" },
};
const LATER = { start: { dateTime: "2026-01-07T18:30:00-03:00" }, end: { dateTime: "2026-01-07T19:30:00-03:00" } };
const at = (eventId: string) => ({ calendarId: "primary", eventId });
const calendar = (name: string) => `agenda.api.calendars.calendarEvents${name}`;
const gmail = (name: string) => `gmail.api.users.gmailUsers${name}`;
const BRUNO = { id: null, name: "Bruno" };
const ANA = { id: "ana", name: "Ana" };
const undoable = ([one]: StoredLine[]) => one?.back !== undefined;
type Kit = Awaited<ReturnType<typeof setup>>;
const writesOf = ({ executor }: Kit) => executor.calls.filter((one) => !/Get(Profile)?$/.test(one.path));
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const stateOf = (done: Awaited<ReturnType<Kit["undo"]["press"]>>) =>
  "refused" in done ? done.refused : done.line.undo!.state;

test("an event the bot made is taken out, and pressing again does nothing more", async (t) => {
  const kit = await setup(t);
  await kit.call(calendar("Insert"), { path: { calendarId: "primary" }, body: EVENT });
  const [line] = await kit.lines(undoable);
  const [id] = [...kit.executor.google.events.keys()];
  const both = await Promise.all([
    kit.undo.press("atlas", line!.id, BRUNO, null),
    kit.undo.press("atlas", line!.id, ANA, null),
  ]);
  assert.deepEqual(both.map(stateOf), ["done", "done"]);
  assert.equal(kit.executor.google.events.get(id!)!.status, "cancelled");
  assert.ok(
    both.every((one) => "line" in one && one.line.undo!.by.name === "Bruno"),
    "the second is told who did it",
  );
  assert.equal(stateOf(await kit.undo.press("atlas", line!.id, ANA, null)), "done");
  assert.equal(writesOf(kit).length, 2, "the bot's, and one way back");
  assert.equal((await kit.store.read("atlas")).lines.length, 1, "what Kinbot does isn't in the bot's receipt");
});

test("a changed event gets back only what changed, and the card says what it was", async (t) => {
  const kit = await setup(t);
  const { google } = kit.executor;
  google.addEvent("ev", { ...EVENT, description: "PRIVATE NOTES", location: "Rua A" });
  await kit.call(calendar("Patch"), { accountId: "acc", input: { path: at("ev"), body: LATER } });
  const [line] = await kit.lines(undoable);
  assert.deepEqual(line!.what, {
    kind: "event",
    did: "changed",
    title: "Academia",
    start: { at: LATER.start.dateTime, allDay: false },
    before: { title: "Academia", start: { at: EVENT.start.dateTime, allDay: false } },
  });
  assert.ok(!JSON.stringify(line).includes("PRIVATE"), "what the card doesn't show isn't kept");
  assert.equal(stateOf(await kit.undo.press("atlas", line!.id, BRUNO, null)), "done");
  assert.deepEqual(google.events.get("ev")!.start, EVENT.start);
  assert.deepEqual(google.events.get("ev")!.end, EVENT.end);
  assert.deepEqual(writesOf(kit).at(-1)!.input.accountId, "acc", "with the account the bot used");
});

test("a deleted event comes back, and its line says which it was", async (t) => {
  const kit = await setup(t);
  kit.executor.google.addEvent("ev", EVENT);
  await kit.call(calendar("Delete"), { path: at("ev") });
  const [line] = await kit.lines(undoable);
  assert.ok(line!.what.kind === "event" && line!.what.title === "Academia");
  assert.equal(stateOf(await kit.undo.press("atlas", line!.id, BRUNO, null)), "done");
  assert.equal(kit.executor.google.events.get("ev")!.status, "confirmed");
});

test("what Kinbot can't surely put back has no Undo", async (t) => {
  const kit = await setup(t);
  const { google } = kit.executor;
  const guests = { attendees: [{ email: "me@x.test", self: true }, { email: "ana@x.test" }] };
  google.addEvent("guests", { ...EVENT, ...guests });
  google.addEvent("deleted-guests", { ...EVENT, ...guests });
  google.addEvent("series", { ...EVENT, recurrence: ["RRULE:FREQ=WEEKLY"] });
  google.addEvent("notes", { ...EVENT, description: "old" });
  google.addEvent("twice", EVENT);
  google.addEvent("theirs", { ...EVENT, organizer: { email: "boss@x.test" } });
  await kit.call(calendar("Insert"), { path: { calendarId: "primary" }, body: { ...EVENT, ...guests } });
  await kit.call(calendar("Patch"), { path: at("guests"), body: LATER });
  await kit.call(calendar("Delete"), { path: at("deleted-guests") });
  await kit.call(calendar("Delete"), { path: at("theirs") });
  await kit.call(calendar("Patch"), { path: at("series"), body: LATER });
  // Its text would have to be kept: more than the card shows.
  await kit.call(calendar("Patch"), { path: at("notes"), body: { description: "new" } });
  // Two changes of one event in one message: what was read is before only one of them.
  const one = { path: `tools.${calendar("Patch")}`, input: { path: at("twice"), body: LATER } };
  await kit.tool("call", { calls: [one, one] });
  const all = await kit.settled();
  assert.equal(all.length, 8);
  await new Promise((resolve) => setTimeout(resolve, 200)); // what looks for a way back runs after the line is done
  const { lines } = await kit.store.read("atlas");
  assert.deepEqual([...new Set(lines.map((line) => line.way))], ["ask"]);
});

test("reading what was there never holds the call past its limit, and what comes late isn't used", async (t) => {
  const kit = await setup(t, { beforeMs: 150 });
  kit.executor.google.addEvent("ev", EVENT);
  let letGo!: () => void;
  const held = new Promise<void>((resolve) => (letGo = resolve));
  // Its answer is late, whatever it holds: with nothing to tell when it was read, it isn't what was there before.
  const old = structuredClone(kit.executor.google.events.get("ev"));
  kit.executor.state.on = async (message) => {
    if (kit.executor.state.client !== "kinbot-undo" || !message.params?.arguments) return null;
    await held;
    return { structuredContent: { status: "completed", execution: { ok: true, value: [{ ok: true, value: old }] } } };
  };
  const began = Date.now();
  await kit.call(calendar("Patch"), { path: at("ev"), body: LATER });
  assert.ok(Date.now() - began < 1_500, `${Date.now() - began} ms`);
  letGo();
  await new Promise((resolve) => setTimeout(resolve, 100));
  const [line] = await kit.settled();
  assert.equal(line!.outcome, "done");
  await new Promise((resolve) => setTimeout(resolve, 200));
  assert.equal((await kit.store.read("atlas")).lines[0]!.way, "ask");
});

test("a read that fails, or that the bot may not do by itself, changes nothing for the call", async (t) => {
  const kit = await setup(t);
  kit.executor.google.addEvent("ev", EVENT);
  kit.executor.state.on = () => (kit.executor.state.client === "kinbot-undo" ? 500 : null);
  await kit.call(calendar("Patch"), { path: at("ev"), body: LATER });
  kit.executor.state.on = null;
  kit.says.set("calendarEventsGet", "ask");
  await kit.call(calendar("Patch"), { path: at("ev"), body: { summary: "X" } });
  const all = await kit.settled();
  assert.deepEqual(
    all.map((one) => [one.outcome, one.way]),
    [
      ["done", "ask"],
      ["done", "ask"],
    ],
  );
  assert.equal(kit.executor.google.events.get("ev")!.summary, "X");
});

test("somebody changed it since: it says so and touches nothing, until the person says so knowing it", async (t) => {
  const kit = await setup(t);
  const { google } = kit.executor;
  google.addEvent("ev", EVENT);
  await kit.call(calendar("Patch"), { path: at("ev"), body: LATER });
  const [line] = await kit.lines(undoable);
  google.change("ev", { location: "Rua B" });
  const first = await kit.undo.press("atlas", line!.id, BRUNO, null);
  assert.ok("line" in first && first.line.undo!.state === "moved");
  const { undo } = first.line;
  assert.ok(undo?.state === "moved");
  assert.equal(undo.overlap, false, "the other change stays");
  assert.equal(writesOf(kit).length, 1);
  // Changed once more after that was shown: what the person agreed to is no longer what there is.
  google.change("ev", { start: EVENT.end });
  const second = await kit.undo.press("atlas", line!.id, BRUNO, undo.seen);
  assert.ok("line" in second && second.line.undo!.state === "moved" && second.line.undo!.overlap);
  assert.equal(writesOf(kit).length, 1);
  assert.ok("line" in second && second.line.undo?.state === "moved");
  assert.equal(stateOf(await kit.undo.press("atlas", line!.id, BRUNO, second.line.undo.seen)), "done");
  const now = google.events.get("ev")!;
  assert.deepEqual([now.start, now.location], [EVENT.start, "Rua B"]);
});

test("two changes of the same event are undone from the last to the first", async (t) => {
  const kit = await setup(t);
  kit.executor.google.addEvent("ev", EVENT);
  await kit.call(calendar("Patch"), { path: at("ev"), body: LATER });
  await kit.call(calendar("Patch"), { path: at("ev"), body: { summary: "Pilates" } });
  const [first, second] = await kit.lines((all) => all.length === 2 && all.every((one) => one.back));
  assert.equal(stateOf(await kit.undo.press("atlas", first!.id, BRUNO, null)), "moved");
  assert.equal(stateOf(await kit.undo.press("atlas", second!.id, BRUNO, null)), "done");
  assert.equal(
    stateOf(await kit.undo.press("atlas", first!.id, BRUNO, null)),
    "done",
    "it is as the first change left it again",
  );
  const now = kit.executor.google.events.get("ev")!;
  assert.deepEqual([now.summary, now.start], ["Academia", EVENT.start]);
});

test("a secret Kinbot knows is kept nowhere: an event that had one has no Undo, and an e-mail's is masked", async (t) => {
  const kit = await setup(t, { mask: (text) => text.replaceAll("hunter2", "••••") });
  kit.executor.google.addEvent("ev", { ...EVENT, summary: "Door code hunter2" });
  kit.executor.google.addMail("a", ["INBOX", "UNREAD"], { subject: "Your password is hunter2" });
  await kit.call(calendar("Patch"), { path: at("ev"), body: { summary: "Door code" } });
  await kit.call(gmail("MessagesModify"), { path: { userId: "me", id: "a" }, body: READ });
  await kit.lines((all) => all.length === 2 && all[1]!.back !== undefined);
  const file = await fs.readFile(path.join(kit.dir, "receipts", "atlas.json"), "utf8");
  assert.ok(!file.includes("hunter2"));
  assert.equal((await kit.store.read("atlas")).lines[0]!.way, "ask");
});

const READ = { removeLabelIds: ["UNREAD"] };
test("e-mails marked as read: only the ones that weren't go back, and what can't is told one by one", async (t) => {
  const kit = await setup(t);
  const { google } = kit.executor;
  for (const id of ["a", "b", "c", "d"]) google.addMail(id, ["INBOX", "UNREAD"]);
  google.addMail("already", ["INBOX"]);
  await kit.call(gmail("MessagesBatchModify"), {
    path: { userId: "me" },
    body: { ids: ["a", "b", "c", "d", "already"], ...READ },
  });
  const [line] = await kit.lines(undoable);
  assert.deepEqual(line!.what, { kind: "mail-marked", did: "read", count: 4, from: ["Shop a", "Shop b"] });
  google.mails.delete("b");
  google.mails.get("c")!.labelIds = ["TRASH"];
  const done = await kit.undo.press("atlas", line!.id, BRUNO, null);
  assert.ok("line" in done && done.line.undo?.state === "partial");
  const { back, total, left, again } = done.line.undo;
  assert.deepEqual([back, total, again], [2, 4, true]);
  assert.deepEqual(left, [
    // Not found says nothing of what became of it; the one in the trash was surely thrown away.
    { subject: "Subject b", from: "Shop b", why: "missing" },
    { subject: "Subject c", from: "Shop c", why: "deleted" },
  ]);
  assert.deepEqual(google.mails.get("a")!.labelIds, ["INBOX", "UNREAD"]);
  assert.deepEqual(google.mails.get("already")!.labelIds, ["INBOX"], "it was read before the bot came");
  assert.deepEqual(google.mails.get("c")!.labelIds, ["TRASH"]);
  assert.equal(stateOf(await kit.undo.press("atlas", line!.id, BRUNO, null)), "partial");
  assert.equal(writesOf(kit).length, 2);
});

test("an e-mail in the trash goes back to the inbox, and a conversation archived does whole", async (t) => {
  const kit = await setup(t);
  const { google } = kit.executor;
  google.addMail("one", ["INBOX", "IMPORTANT"]);
  google.addMail("t1", ["INBOX"], { threadId: "talk" });
  google.addMail("t2", ["INBOX", "UNREAD"], { threadId: "talk" });
  await kit.call(gmail("MessagesTrash"), { path: { userId: "me", id: "one" } });
  await kit.call(gmail("ThreadsModify"), { path: { userId: "me", id: "talk" }, body: { removeLabelIds: ["INBOX"] } });
  const all = await kit.lines((lines) => lines.length === 2 && lines.every((one) => one.back));
  for (const { id } of all) assert.equal(stateOf(await kit.undo.press("atlas", id, BRUNO, null)), "done");
  assert.deepEqual(google.mails.get("one")!.labelIds.toSorted(), ["IMPORTANT", "INBOX"]);
  // Sent to the trash by its label, Gmail takes it out of the inbox by itself.
  const body = { addLabelIds: ["TRASH"] };
  await kit.call(gmail("MessagesModify"), { path: { userId: "me", id: "one" }, body });
  const third = (await kit.lines((lines) => lines[2]?.back !== undefined))[2]!;
  assert.deepEqual(google.mails.get("one")!.labelIds.toSorted(), ["IMPORTANT", "TRASH"]);
  assert.equal(stateOf(await kit.undo.press("atlas", third.id, BRUNO, null)), "done");
  assert.deepEqual(google.mails.get("one")!.labelIds.toSorted(), ["IMPORTANT", "INBOX"]);
  assert.deepEqual(google.mails.get("t2")!.labelIds.toSorted(), ["INBOX", "UNREAD"]);
});

test("an answer that doesn't come isn't a no: nothing sent is a failure, something sent and unseen isn't known, and neither is repeated", async (t) => {
  const kit = await setup(t);
  const { google, ...executor } = kit.executor;
  google.addEvent("ev", EVENT);
  await kit.call(calendar("Delete"), { path: at("ev") });
  const [line] = await kit.lines(undoable);
  const own = (message: any) => kit.executor.state.client === "kinbot-undo" && message.params?.arguments?.calls;
  executor.state.on = (message) => (own(message) ? 503 : null);
  assert.equal(stateOf(await kit.undo.press("atlas", line!.id, BRUNO, null)), "unreachable");
  // The change arrives and is done, but its answer is lost, and so is every look after it.
  let wrote = false;
  executor.state.on = (message) => {
    const calls = own(message);
    if (!calls) return null;
    if (wrote) return "cut";
    if (![calls].flat()[0].path.endsWith("Patch")) return null;
    wrote = true;
    google.change("ev", { status: "confirmed" });
    return "cut";
  };
  assert.equal(stateOf(await kit.undo.press("atlas", line!.id, BRUNO, null)), "unknown");
  executor.state.on = null;
  const before = executor.calls.filter((one) => one.path.endsWith("Patch")).length;
  assert.equal(stateOf(await kit.undo.press("atlas", line!.id, BRUNO, null)), "done", "it looks first");
  assert.equal(executor.calls.filter((one) => one.path.endsWith("Patch")).length, before, "and doesn't do it twice");
});

test("Kinbot stopping in the middle of an undo leaves it unknown, and does nothing by itself", async (t) => {
  const kit = await setup(t);
  await kit.call(calendar("Insert"), { path: { calendarId: "primary" }, body: EVENT });
  const [line] = await kit.lines(undoable);
  // Once the app has it, that it was being undone is on the disk, and not only in memory.
  await new Promise<void>((sent) => {
    kit.executor.state.on = (message: any) => {
      if (kit.executor.state.client !== "kinbot-undo" || !/Delete/.test(JSON.stringify(message.params))) return null;
      sent();
      return "hang";
    };
    void kit.undo.press("atlas", line!.id, BRUNO, null).catch(() => {});
  });
  const again = await createReceiptStore({ dir: path.join(kit.dir, "receipts") }).read("atlas");
  assert.equal(again.lines[0]!.undo!.state, "unknown");
  assert.ok(again.lines[0]!.back, "and it can still be pressed");
});

test("nothing is sent when the press can't be written down first", async (t) => {
  const kit = await setup(t);
  await kit.call(calendar("Insert"), { path: { calendarId: "primary" }, body: EVENT });
  const [line] = await kit.lines(undoable);
  await kit.settled();
  const before = writesOf(kit).length;
  // A write still ending may make the folder again while it is taken away: until a file stands in its place.
  const inTheWay = () =>
    fs
      .rm(path.join(kit.dir, "receipts"), { recursive: true, force: true })
      .then(() => fs.writeFile(path.join(kit.dir, "receipts"), "in the way"))
      .then(
        () => true,
        () => false,
      );
  let tries = 0;
  while (!(await inTheWay())) assert.ok(++tries < 50, "the folder can't be taken away");
  await assert.rejects(kit.undo.press("atlas", line!.id, BRUNO, null));
  assert.equal(writesOf(kit).length, before);
  assert.equal((await kit.store.read("atlas")).lines[0]!.undo, undefined, "nor does it look as if it were going on");
});

test("a day by the server's clock, then the line stays without its button", async (t) => {
  let clock = Date.now();
  const kit = await setup(t, { now: () => clock });
  await kit.call(calendar("Insert"), { path: { calendarId: "primary" }, body: EVENT });
  const [line] = await kit.lines(undoable);
  const owner: Onlooker = { owner: true, ...BRUNO, sees: () => true, may: () => true };
  const view = () => lineView({ slug: "atlas", name: "Atlas" }, line!, owner, clock)!;
  assert.deepEqual([view().way, view().late], ["undo", false]);
  clock += UNDO_MS;
  assert.equal(view().late, true);
  assert.equal(stateOf(await kit.undo.press("atlas", line!.id, BRUNO, null)), "late");
  assert.equal(writesOf(kit).length, 1);
});

test("an app signed out, a level taken away and an Executor that doesn't answer are told apart, and nothing is sent", async (t) => {
  const kit = await setup(t);
  await kit.call(calendar("Insert"), { path: { calendarId: "primary" }, body: EVENT });
  const [line] = await kit.lines(undoable);
  for (const [say, refused] of [
    ["signed-out", "signed-out"],
    ["no", "app-level"],
    ["unknown", "unreachable"],
  ] as const) {
    kit.says.set("agenda", say);
    assert.equal(stateOf(await kit.undo.press("atlas", line!.id, BRUNO, null)), refused);
  }
  assert.equal(writesOf(kit).length, 1);
  // Deleting asks a person first at this bot's level: the press is that yes.
  kit.says.clear();
  kit.says.set("calendarEventsDelete", "ask");
  assert.equal(stateOf(await kit.undo.press("atlas", line!.id, BRUNO, null)), "done");
});

test("Executor's own question before the change is answered by the press, once", async (t) => {
  const kit = await setup(t);
  await kit.call(calendar("Insert"), { path: { calendarId: "primary" }, body: EVENT });
  const [line] = await kit.lines(undoable);
  const id = [...kit.executor.google.events.keys()][0]!;
  const answers: unknown[] = [];
  kit.executor.state.on = (message: any) => {
    if (message.params?.name === "resume") answers.push(message.params.arguments.response);
    return null;
  };
  kit.executor.state.asks = (asked) => (asked.endsWith("Delete") ? ["approval"] : []);
  assert.equal(stateOf(await kit.undo.press("atlas", line!.id, BRUNO, null)), "done");
  assert.equal(kit.executor.google.events.get(id)!.status, "cancelled");
  assert.deepEqual(answers, [{ action: "accept", content: {} }]);
});

test("one yes for each thing that goes back; what Executor asks past that is turned down, and Undo isn't offered again", async (t) => {
  const kit = await setup(t);
  const { google, state, waiting } = kit.executor;
  for (const id of ["a", "b", "c"]) google.addMail(id, ["INBOX", "UNREAD"]);
  kit.says.set("gmailUsersMessagesBatchModify", "no");
  for (const id of ["a", "b"]) google.mails.get(id)!.threadId = "talk";
  await kit.call(gmail("ThreadsModify"), { path: { userId: "me", id: "talk" }, body: READ });
  await kit.call(gmail("MessagesModify"), { path: { userId: "me", id: "c" }, body: READ });
  await kit.call(calendar("Insert"), { path: { calendarId: "primary" }, body: EVENT });
  const all = await kit.lines((lines) => lines.length === 3 && lines.every((one) => one.back));
  state.asks = (asked) => (asked.endsWith("Modify") ? ["approval"] : []);
  assert.equal(stateOf(await kit.undo.press("atlas", all[0]!.id, BRUNO, null)), "done", "two e-mails, two yeses");
  for (const [steps, line] of [
    [["approval", "input"], all[1]!],
    [["approval", "approval"], all[2]!],
  ] as const) {
    state.asks = (asked) => (/Modify$|Delete$/.test(asked) ? [...steps] : []);
    const done = await kit.undo.press("atlas", line.id, BRUNO, null);
    assert.ok("line" in done);
    assert.deepEqual([done.line.undo!.state, done.line.way, done.line.back], ["approve", "ask", undefined]);
    assert.equal(waiting.size, 0, "no question is left open");
  }
  assert.ok(!google.mails.get("c")!.labelIds.includes("UNREAD"));
  // A question before a read is turned down too, and the call goes on.
  google.addEvent("ev", EVENT);
  state.asks = (asked) => (asked.endsWith("Get") ? ["approval"] : []);
  const reads = () => kit.executor.calls.filter((one) => one.path.endsWith("EventsGet")).length;
  const read = reads();
  await kit.call(calendar("Patch"), { path: at("ev"), body: LATER });
  assert.deepEqual([waiting.size, reads()], [0, read], "nobody said yes to it");
  assert.deepEqual(google.events.get("ev")!.start.dateTime, LATER.start.dateTime);
});

test("a time that changed goes back as it was, and an empty field is emptied again", async (t) => {
  const kit = await setup(t);
  const { google } = kit.executor;
  const added = { location: "Rua B", transparency: "transparent", visibility: "private" };
  for (const [id, body] of Object.entries({ time: LATER, added, both: { ...LATER, ...added, summary: "Pilates" } })) {
    google.addEvent(id, EVENT);
    const before = structuredClone(google.events.get(id)!);
    await kit.call(calendar("Patch"), { path: at(id), body });
    const line = (await kit.lines((all) => all.at(-1)?.back !== undefined && all.at(-1)!.undo === undefined)).at(-1)!;
    assert.equal(stateOf(await kit.undo.press("atlas", line.id, BRUNO, null)), "done", id);
    const { etag: _e, updated: _u, ...now } = google.events.get(id)!;
    const { etag: _was, updated: _then, ...old } = before;
    assert.deepEqual(now, old);
  }
  google.addEvent("untitled", { ...EVENT, summary: "" });
  await kit.call(calendar("Patch"), { path: at("untitled"), body: { summary: "Yoga" } });
  const line = (await kit.lines((all) => all.length === 4 && all[3]!.back !== undefined))[3]!;
  assert.equal(stateOf(await kit.undo.press("atlas", line.id, BRUNO, null)), "done");
  assert.equal(google.events.get("untitled")!.summary, undefined);
});

test("a time zone that changed by itself is a change: it goes back, and isn't said to be back until it is", async (t) => {
  const kit = await setup(t);
  const { google, state } = kit.executor;
  // The same moments, kept in another zone.
  const zoned = {
    start: { ...EVENT.start, timeZone: "America/Manaus" },
    end: { ...EVENT.end, timeZone: "America/Manaus" },
  };
  google.addEvent("ev", EVENT);
  await kit.call(calendar("Patch"), { path: at("ev"), body: zoned });
  const [line] = await kit.lines(undoable);
  // The app says yes to the way back and leaves the zone as it was.
  state.on = (message: any) =>
    state.client === "kinbot-undo" && /EventsPatch"/.test(JSON.stringify(message.params ?? {}))
      ? completed([{ ok: true, value: google.events.get("ev") }])
      : null;
  assert.equal(stateOf(await kit.undo.press("atlas", line!.id, BRUNO, null)), "unknown");
  state.on = null;
  assert.equal(stateOf(await kit.undo.press("atlas", line!.id, BRUNO, null)), "done");
  const { start, end } = google.events.get("ev")!;
  assert.deepEqual({ start, end }, { start: EVENT.start, end: EVENT.end });
});

test("what the app's tool has no way to take away has no Undo: a whole day, a colour that wasn't there", async (t) => {
  const kit = await setup(t);
  const { google } = kit.executor;
  const day = { start: { date: "2026-01-07" }, end: { date: "2026-01-08" } };
  google.addEvent("to-day", EVENT);
  google.addEvent("to-time", { summary: "Feira", ...day });
  google.addEvent("coloured", EVENT);
  google.addEvent("recoloured", { ...EVENT, colorId: "3" });
  google.addEvent("moved-day", { summary: "Feira", ...day });
  await kit.call(calendar("Update"), { path: at("to-day"), body: { summary: "Academia", ...day } });
  await kit.call(calendar("Update"), { path: at("to-time"), body: { summary: "Feira", ...LATER } });
  await kit.call(calendar("Patch"), { path: at("coloured"), body: { colorId: "5" } });
  await kit.call(calendar("Patch"), { path: at("recoloured"), body: { colorId: "5" } });
  const body = { start: { date: "2026-01-09" }, end: { date: "2026-01-10" } };
  await kit.call(calendar("Patch"), { path: at("moved-day"), body });
  const all = await kit.lines((lines) => lines.length === 5 && lines[4]!.back !== undefined);
  assert.deepEqual(
    all.map((one) => [one.outcome, one.way]),
    [
      ["done", "ask"],
      ["done", "ask"],
      ["done", "ask"],
      ["done", "undo"],
      ["done", "undo"],
    ],
  );
  for (const line of all.slice(3)) assert.equal(stateOf(await kit.undo.press("atlas", line.id, BRUNO, null)), "done");
  assert.equal(google.events.get("recoloured")!.colorId, "3");
  assert.deepEqual(google.events.get("moved-day")!.start, day.start);
});

test("an undo Executor's schema refuses changes nothing, and its button goes away", async (t) => {
  const kit = await setup(t);
  const { google, state } = kit.executor;
  google.addEvent("ev", EVENT);
  google.addMail("a", ["INBOX", "UNREAD"]);
  await kit.call(calendar("Patch"), { path: at("ev"), body: LATER });
  await kit.call(gmail("MessagesModify"), { path: { userId: "me", id: "a" }, body: READ });
  const both = await kit.lines((all) => all.length === 2 && all.every((one) => one.back));
  state.on = (message: any) =>
    state.client === "kinbot-undo" && /EventsPatch"|Modify"/.test(JSON.stringify(message.params ?? {}))
      ? completed([fails.input(["input.body.start.date: Expected string"])])
      : null;
  for (const { id } of both) {
    const done = await kit.undo.press("atlas", id, BRUNO, null);
    assert.ok("line" in done);
    assert.deepEqual([done.line.undo!.state, done.line.way], ["refused", "ask"]);
    assert.equal(stateOf(await kit.undo.press("atlas", id, BRUNO, null)), "cant");
  }
});

test("only the number the app itself answered says a thing is gone, never Executor's own nor the app's words", async (t) => {
  const kit = await setup(t);
  const { google, state } = kit.executor;
  await kit.call(calendar("Insert"), { path: { calendarId: "primary" }, body: EVENT });
  const [line] = await kit.lines(undoable);
  const one = "GET /calendars/{calendarId}/events/{eventId}";
  const answers = async (item: object) => {
    state.on = (message: any) => (/EventsGet"/.test(JSON.stringify(message.params ?? {})) ? completed([item]) : null);
    return stateOf(await kit.undo.press("atlas", line!.id, BRUNO, null));
  };
  const quoting = `${one} responded with HTTP 404 (application/json)`;
  assert.equal(await answers(fails.app(one, 400, quoting)), "failed");
  assert.equal(await answers(fails.app(one, 403, quoting)), "failed");
  assert.equal(await answers(fails.app(one, 500)), "failed");
  assert.equal(await answers(fails.thrown(`The app's API call failed: ${quoting}`)), "failed");
  const notFound = { code: "ToolNotFound", status: 404, message: "Not Found" };
  assert.equal(
    await answers({ ok: false, error: { kind: "ToolFailure", message: "x", response: notFound } }),
    "failed",
  );
  // An app's own error, with a name of its own and that sentence for its words.
  const own = { code: "Gone", status: 404, message: `The app's API call failed: ${quoting}` };
  assert.equal(await answers({ ok: false, error: { kind: "ToolFailure", message: "x", response: own } }), "failed");
  assert.equal(await answers(fails.app(one, 404)), "missing");
  assert.equal(await answers(fails.app(one, 410, "Resource has been deleted")), "missing");
  state.on = null;
  assert.equal(stateOf(await kit.undo.press("atlas", line!.id, BRUNO, null)), "done");
  assert.equal([...google.events.values()][0]!.status, "cancelled");
});

test("an e-mail gone for good before the bot's change doesn't keep the others from going back", async (t) => {
  const kit = await setup(t);
  const { google } = kit.executor;
  for (const id of ["a", "b"]) google.addMail(id, ["INBOX", "UNREAD"]);
  const body = { ids: ["a", "gone", "b"], ...READ };
  await kit.call(gmail("MessagesBatchModify"), { path: { userId: "me" }, body });
  const [line] = await kit.lines(undoable);
  assert.ok(line!.what.kind === "mail-marked" && line!.what.count === 2);
  assert.equal(stateOf(await kit.undo.press("atlas", line!.id, BRUNO, null)), "done");
  assert.ok(["a", "b"].every((id) => google.mails.get(id)!.labelIds.includes("UNREAD")));
});

test("many changes in one message are read together, and one with no place free doesn't end the session the others use", async (t) => {
  const kit = await setup(t);
  const { google, state } = kit.executor;
  const some = ids(20);
  for (const id of some) google.addEvent(id, EVENT);
  let opened = 0;
  let asked = 0;
  state.on = (message: any) => {
    if (message.method === "tools/call" && state.client === "kinbot-undo") asked++;
    return null;
  };
  const initialize = () => kit.executor.sessions();
  kit.undo.warm("atlas", calendar("Patch"));
  await pause(100);
  opened = initialize();
  await kit.tool("call", { calls: some.map(patch) });
  assert.ok(asked <= 4, `${asked} messages: three with every read, and perhaps the first look after`);
  const all = await kit.lines((lines) => lines.length === 20 && lines.every((one) => one.back));
  // Executor has no place, then the gateway has none.
  state.room = 0;
  assert.equal(stateOf(await kit.undo.press("atlas", all[0]!.id, BRUNO, null)), "unreachable");
  // No place for the change itself: it surely wasn't made.
  state.on = (message: any) => {
    state.room = /EventsPatch"/.test(JSON.stringify(message.params ?? {})) ? 0 : 64;
    return null;
  };
  assert.equal(stateOf(await kit.undo.press("atlas", all[0]!.id, BRUNO, null)), "failed");
  state.room = 64;
  state.on = (message: any) =>
    state.client === "kinbot-undo" && message.method === "tools/call" ? pause(200).then(() => null) : null;
  const many = await Promise.all(all.slice(0, 12).map(({ id }) => kit.undo.press("atlas", id, BRUNO, null)));
  assert.ok(many.map(stateOf).includes("unreachable"), "more than its places at once");
  state.on = null;
  for (const { id } of all.slice(0, 12)) assert.equal(stateOf(await kit.undo.press("atlas", id, BRUNO, null)), "done");
  assert.equal(kit.executor.sessions(), opened, "the same session all along");
});

const completed = (value: unknown) => ({
  structuredContent: { status: "completed", execution: { ok: true, value, toolCalls: [] } },
});

test("only who may approve there presses, a line nobody may touch isn't there, and the values are never the page's to choose", async (t) => {
  const kit = await setup(t, { origin: async () => [{ threadId: "t", rooms: ["sales"], privateChat: false }] });
  await kit.call(calendar("Insert"), { path: { calendarId: "primary" }, body: EVENT });
  const [line] = await kit.lines((all) => undoable(all) && Boolean(all[0]!.from?.length));
  const logged: string[] = [];
  const ask = async (who: Onlooker, what: string, body: unknown = {}, id = line!.id) => {
    let said: any;
    const routes = createReceiptRoutes({
      store: kit.store,
      undo: kit.undo,
      onlooker: async () => who,
      botName: async () => "Atlas",
      send: (_res, status, answer) => void (said = { status, body: answer }),
      readBody: async () => body,
      requireJson: () => {},
      checkOrigin: () => true,
      undone: (_req, slug, one) => void logged.push(`${slug} ${one.tool}`),
    });
    const handled = await routes.handle(
      { method: "POST" } as never,
      {} as never,
      new URL(`http://x/api/receipts/${id}/${what}`),
    );
    return handled ? said : null;
  };
  const reader: Onlooker = { owner: false, ...ANA, sees: () => true, may: () => false };
  assert.equal((await ask(reader, "undo")).status, 404);
  assert.equal((await ask(reader, "asked")).status, 404);
  assert.equal(await ask(reader, "undo", {}, "rcp_nope"), null);
  assert.equal(writesOf(kit).length, 1);
  const approver: Onlooker = { ...reader, may: () => true };
  const done = await ask(approver, "undo", { eventId: "another", back: { kind: "event-gone" } });
  assert.deepEqual([done.status, done.body.line.undo.state, done.body.line.undo.mine], [200, "done", true]);
  assert.ok(!("back" in done.body.line), "what is kept to undo it stays in the gateway");
  const owner: Onlooker = { owner: true, ...BRUNO, sees: () => true, may: () => true };
  const after = await ask(owner, "undo");
  assert.deepEqual([after.body.line.undo.by, after.body.line.undo.mine], ["Ana", false]);
  assert.deepEqual(logged, ["atlas api.calendars.calendarEventsInsert"], "logged once, by who did it");
});

test("an app connected to another account has nothing undone, and is never told it was", async (t) => {
  const kit = await setup(t);
  const { google } = kit.executor;
  google.addMail("a", ["INBOX", "UNREAD"]);
  await kit.call(calendar("Insert"), { path: { calendarId: "primary" }, body: EVENT });
  await kit.call(gmail("MessagesModify"), { path: { userId: "me", id: "a" }, body: READ });
  const both = await kit.lines((all) => all.length === 2 && all.every((one) => one.back));
  assert.ok(
    both.every((one) => one.back!.mark && !JSON.stringify(one).includes("me@x.test")),
    "whose it is, never written",
  );
  const { events, mails } = google;
  const kept = [new Map(events), new Map(mails)] as const;
  google.state.account = "other@x.test";
  events.clear();
  mails.clear();
  for (const { id } of both) assert.equal(stateOf(await kit.undo.press("atlas", id, BRUNO, null)), "other-account");
  // It can't say whose it is: nothing is tried either.
  kit.executor.state.on = (message: any) =>
    /CalendarsGet|GetProfile/.test(JSON.stringify(message.params ?? {})) ? 500 : null;
  assert.equal(stateOf(await kit.undo.press("atlas", both[0]!.id, BRUNO, null)), "unreachable");
  kit.executor.state.on = null;
  // The bot's level keeps Kinbot from looking: that is said, not "it didn't answer".
  for (const say of ["no", "ask"] as const) {
    kit.says.set("calendarCalendarsGet", say);
    assert.equal(stateOf(await kit.undo.press("atlas", both[0]!.id, BRUNO, null)), "account-level");
  }
  kit.says.set("calendarCalendarsGet", "signed-out");
  assert.equal(stateOf(await kit.undo.press("atlas", both[0]!.id, BRUNO, null)), "signed-out");
  kit.says.clear();
  // An app that says no account: not found is only that, with another try once it is back.
  for (const { id } of both)
    await kit.store.change("atlas", id, (line) => {
      delete line.back!.mark;
      return line;
    });
  for (const { id } of both) assert.equal(stateOf(await kit.undo.press("atlas", id, BRUNO, null)), "missing");
  assert.equal(writesOf(kit).length, 2, "the bot's own");
  for (const [id, one] of kept[0]) events.set(id, one);
  for (const [id, one] of kept[1]) mails.set(id, one);
  for (const { id } of both) assert.equal(stateOf(await kit.undo.press("atlas", id, BRUNO, null)), "done");
});

const patch = (id: string) => ({ path: `tools.${calendar("Patch")}`, input: { path: at(id), body: LATER } });

test("what Kinbot reads takes none of the bot's places, is given up at its limit, and is skipped with none free", async (t) => {
  const kit = await setup(t, { beforeMs: 1_500, maxOpenPerBot: 2 });
  for (const id of ["a", "b", "c", "d", "e"]) kit.executor.google.addEvent(id, EVENT);
  kit.undo.warm("atlas", calendar("Patch"));
  await pause(100);
  kit.executor.state.on = (message: any) =>
    kit.executor.state.client === "kinbot-undo" && message.method === "tools/call" ? "hang" : null;
  const going = kit.tool("call", { calls: ["a", "b", "c", "d", "e"].map(patch) });
  const open = Date.now() + 1_200;
  while (kit.proxy.inFlight() < 4 && Date.now() < open) await pause(10);
  await pause(50);
  assert.equal(kit.proxy.inFlight(), 4, "the call and three reads of all five");
  assert.equal(
    (await kit.call("agenda.api.calendars.calendarEventsList")).status,
    200,
    "the bot's second place is free",
  );
  assert.equal((await going).status, 200);
  await kit.settled();
  const until = Date.now() + 1_000;
  while (kit.proxy.inFlight() > 0 && Date.now() < until) await pause(10);
  assert.equal(kit.proxy.inFlight(), 0, "nothing goes on being read");
});

test("a change with no answer that isn't back yet isn't 'nothing changed'; only a sure no is", async (t) => {
  const kit = await setup(t);
  kit.executor.google.addMail("a", ["INBOX", "UNREAD"]);
  await kit.call(calendar("Insert"), { path: { calendarId: "primary" }, body: EVENT });
  await kit.call(gmail("MessagesModify"), { path: { userId: "me", id: "a" }, body: READ });
  const both = await kit.lines((all) => all.length === 2 && all.every((one) => one.back));
  const failing = (status: number) => (message: any) =>
    kit.executor.state.client === "kinbot-undo" && /Delete"|Modify"/.test(JSON.stringify(message.params ?? {}))
      ? completed([fails.app("POST /some/{id}", status, "No")])
      : null;
  const ends = async () => {
    const said: string[] = [];
    for (const { id } of both) said.push(stateOf(await kit.undo.press("atlas", id, BRUNO, null)));
    return said;
  };
  kit.executor.state.on = failing(503);
  assert.deepEqual(await ends(), ["unknown", "unknown"]);
  kit.executor.state.on = (message: any) => (failing(500)(message) ? "cut" : null);
  assert.deepEqual(await ends(), ["unknown", "unknown"]);
  // Executor says of these only that the service refused, and that something may have changed.
  for (const status of [401, 403, 429]) {
    kit.executor.state.on = failing(status);
    assert.deepEqual(await ends(), ["unknown", "unknown"], String(status));
  }
  kit.executor.state.on = failing(400);
  assert.deepEqual(await ends(), ["failed", "failed"]);
});

test("guests are looked for in what was asked, in what was left out, and again when it is undone", async (t) => {
  const kit = await setup(t);
  const { google } = kit.executor;
  const attendees = [{ email: "ana@x.test" }];
  google.state.omit = true;
  await kit.call(calendar("Insert"), { path: { calendarId: "primary" }, body: { ...EVENT, attendees } });
  google.state.omit = false;
  await kit.call(calendar("Insert"), { path: { calendarId: "primary" }, body: { ...EVENT, attendeesOmitted: true } });
  await kit.call(calendar("Insert"), {
    path: { calendarId: "primary" },
    body: { ...EVENT, recurrence: ["RRULE:FREQ=DAILY"] },
  });
  await kit.call(calendar("Insert"), { path: { calendarId: "primary" }, body: EVENT });
  const all = await kit.lines((lines) => lines[3]?.back !== undefined);
  assert.deepEqual(
    all.map((one) => one.way),
    ["ask", "ask", "ask", "undo"],
  );
  const id = [...google.events.keys()].at(-1)!;
  for (const [more, why] of [
    [{ attendees }, "guests"],
    [{ attendees: undefined, recurrence: ["RRULE:FREQ=DAILY"] }, "repeats"],
  ] as const) {
    google.change(id, more);
    const seen = google.events.get(id)!.etag;
    const done = await kit.undo.press("atlas", all[3]!.id, BRUNO, seen);
    assert.ok("line" in done && done.line.undo?.state === "wider");
    assert.equal(done.line.undo.why, why);
  }
  assert.equal(google.events.get(id)!.status, "confirmed");
});

test("a change somebody made between the read and the bot's is left alone, and a maybe comes back a maybe", async (t) => {
  const kit = await setup(t);
  const { google } = kit.executor;
  google.addEvent("ev", { ...EVENT, location: "Rua A" });
  google.addEvent("maybe", { ...EVENT, status: "tentative" });
  let read = false;
  kit.executor.state.on = (message: any) => {
    const asked = JSON.stringify(message.params ?? {});
    if (kit.executor.state.client === "kinbot-undo") read ||= asked.includes("EventsGet");
    else if (read && asked.includes("EventsPatch")) google.change("ev", { location: "Rua B" });
    return null;
  };
  await kit.call(calendar("Patch"), { path: at("ev"), body: LATER });
  kit.executor.state.on = null;
  await kit.call(calendar("Delete"), { path: at("maybe") });
  const both = await kit.lines((all) => all.length === 2 && all.every((one) => one.back));
  for (const { id } of both) assert.equal(stateOf(await kit.undo.press("atlas", id, BRUNO, null)), "done");
  const ev = google.events.get("ev")!;
  assert.deepEqual([ev.start, ev.location], [EVENT.start, "Rua B"]);
  assert.equal(google.events.get("maybe")!.status, "tentative");
});

const ids = (count: number) => Array.from({ length: count }, (_, index) => `e${index}`);
const undoables = (lines: readonly StoredLine[]) => lines.filter((one) => one.way === "undo").length;

test("at the pace of the real ones, ten events and three e-mails keep their Undo, also when the first call is the change", async (t) => {
  const kit = await setup(t, { beforeMs: null });
  const { google, state } = kit.executor;
  state.pace = REAL_PACE;
  state.openMs = 600;
  for (const id of ids(10)) google.addEvent(id, EVENT);
  for (const id of ["a", "b", "c"]) google.addMail(id, ["INBOX", "UNREAD"]);
  await kit.tool("call", { calls: ids(10).map(patch) });
  await kit.lines((all) => all.length === 10 && undoables(all) === 10);
  await kit.call(gmail("MessagesBatchModify"), { path: { userId: "me" }, body: { ids: ["a", "b", "c"], ...READ } });
  await kit.lines((all) => all.length === 11 && undoables(all) === 11);
});

test("the way back is opened while the bot only looks for what the app has", async (t) => {
  const kit = await setup(t);
  await kit.tool("describe", { path: "tools.notas.notes.get" });
  await pause(50);
  assert.equal(kit.executor.sessions(), 0, "not for an app it knows nothing of");
  await kit.tool("describe", { path: `tools.${calendar("Patch")}` });
  await pause(50);
  assert.equal(kit.executor.sessions(), 1);
});

test("one thing slow to read keeps only those read with it from having an Undo, and the call goes on at the limit", async (t) => {
  const kit = await setup(t, { beforeMs: 300 });
  const { google, state } = kit.executor;
  for (const id of ids(6)) google.addEvent(id, EVENT);
  kit.undo.warm("atlas", calendar("Patch"));
  await pause(50);
  state.on = (message: any) =>
    state.client === "kinbot-undo" && /EventsGet.*"e0"/.test(JSON.stringify(message.params ?? {})) ? "hang" : null;
  const began = Date.now();
  await kit.tool("call", { calls: ids(6).map(patch) });
  assert.ok(Date.now() - began < 1_500);
  const all = await kit.lines((lines) => undoables(lines) === 4);
  assert.equal(all.find((one) => one.part?.index === 0)!.way, "ask");
});

test("calls that go at once wait for a place to read in, and all have their Undo", async (t) => {
  const kit = await setup(t);
  for (const id of ids(8)) kit.executor.google.addEvent(id, EVENT);
  kit.executor.state.pace = (paths) => (paths[0]!.endsWith("Get") ? 60 : 0);
  await Promise.all(ids(8).map((id) => kit.call(calendar("Patch"), { path: at(id), body: LATER })));
  await kit.lines((all) => undoables(all) === 8);
});

test("no more than twenty things of an account are read ahead at once; the rest may be asked for", async (t) => {
  const kit = await setup(t);
  const { google, calls } = kit.executor;
  for (const id of ids(59)) google.addEvent(id, EVENT);
  // The real one took about ninety: 59 reads and 59 changes were too many.
  google.state.quota = 90;
  await kit.tool("call", { calls: ids(59).map(patch) });
  assert.equal(calls.filter((one) => one.path.endsWith("EventsGet")).length, 20);
  const all = await kit.lines((lines) => undoables(lines) === 20);
  assert.deepEqual([...new Set(all.map((one) => one.outcome))], ["done"], "none refused for what Kinbot read");
  // The same over several calls at once.
  kit.executor.state.pace = (paths) => (paths[0]!.endsWith("Get") ? 100 : 0);
  google.state.quota = Infinity;
  calls.length = 0;
  await Promise.all(
    [0, 15, 30].map((from) =>
      kit.tool("call", {
        calls: ids(59)
          .slice(from, from + 15)
          .map(patch),
      }),
    ),
  );
  assert.equal(calls.filter((one) => one.path.endsWith("EventsGet")).length, 20);
});

test("an app that wants fewer requests isn't read ahead for some seconds, and whose account it is stays unsaid", async (t) => {
  const kit = await setup(t, { quietMs: 400 });
  const { google, state, calls } = kit.executor;
  google.addEvent("ev", EVENT);
  google.addMail("a", ["INBOX", "UNREAD"]);
  const reads = () => calls.filter((one) => one.path.endsWith("EventsGet")).length;
  // Told to the bot, of its own call.
  state.on = () => completed([fails.limited("me@x.test")]);
  await kit.tool("call", { calls: [{ ...patch("other"), path: `tools.${calendar("Insert")}` }] });
  state.on = null;
  await kit.lines(([one]) => one?.outcome === "error");
  await kit.call(calendar("Patch"), { path: at("ev"), body: LATER });
  assert.equal(reads(), 0);
  await kit.call(gmail("MessagesModify"), { path: { userId: "me", id: "a" }, body: READ });
  await kit.lines((all) => all[2]?.back !== undefined);
  await pause(400);
  await kit.call(calendar("Patch"), { path: at("ev"), body: { summary: "X" } });
  const all = await kit.lines((lines) => lines[3]?.back !== undefined);
  assert.equal(all[1]!.way, "ask");
  // Told to Kinbot, of its read.
  state.on = (message: any) =>
    state.client === "kinbot-undo" && /EventsGet/.test(JSON.stringify(message.params ?? {}))
      ? completed([fails.limited("me@x.test")])
      : null;
  await kit.call(calendar("Patch"), { path: at("ev"), body: { summary: "Y" } });
  state.on = null;
  const before = reads();
  await kit.call(calendar("Patch"), { path: at("ev"), body: { summary: "Z" } });
  assert.equal(reads(), before);
  // Nor when the whole answer is an error with those words.
  await pause(400);
  state.on = () =>
    state.client === "kinbot-undo"
      ? { isError: true, content: [{ type: "text", text: "limiting requests for account “me@x.test”" }] }
      : null;
  assert.equal(stateOf(await kit.undo.press("atlas", all[3]!.id, BRUNO, null)), "unreachable");
  // Also in the look after a change, which fails for nobody but the log.
  let looks = 0;
  state.on = () =>
    state.client === "kinbot-undo" && looks++
      ? { isError: true, content: [{ type: "text", text: "limiting requests for account “me@x.test”" }] }
      : null;
  await kit.call(calendar("Delete"), { path: at("ev") });
  const until = Date.now() + 5_000;
  while (!kit.logged.some((text) => text.includes("Executor didn't answer")) && Date.now() < until) await pause(10);
  assert.ok(looks > 1, "it looked after the change");
  state.on = null;
  await kit.settled();
  const kept = await fs.readFile(path.join(kit.dir, "receipts", "atlas.json"), "utf8");
  assert.ok(![kept, ...kit.logged].some((text) => text.includes("me@x.test")), kit.logged.join("\n"));
});

test("a change the app shows only a moment later is looked for twice, before saying it isn't known", async (t) => {
  const kit = await setup(t);
  const { google } = kit.executor;
  google.addEvent("moved", EVENT);
  google.addEvent("gone", EVENT);
  google.state.slow = 1;
  await kit.call(calendar("Patch"), { path: at("moved"), body: LATER });
  await kit.lines(([one]) => one?.back !== undefined);
  await kit.call(calendar("Delete"), { path: at("gone") });
  const both = await kit.lines((all) => all.length === 2 && all.every((one) => one.back));
  for (const { id } of both) assert.equal(stateOf(await kit.undo.press("atlas", id, BRUNO, null)), "done");
  google.state.slow = 9;
  await kit.call(calendar("Insert"), { path: { calendarId: "primary" }, body: EVENT });
  const third = (await kit.lines((all) => all[2]?.back !== undefined))[2]!;
  assert.equal(stateOf(await kit.undo.press("atlas", third.id, BRUNO, null)), "unknown");
});

test("a thing read as it was before the bot's change isn't said to be back: it is looked at again, then undone or not known", async (t) => {
  const kit = await setup(t);
  const { google } = kit.executor;
  for (const id of ["shown", "hidden"]) google.addEvent(id, EVENT);
  const old = structuredClone(google.events.get("shown")!);
  const never = structuredClone(google.events.get("hidden")!);
  for (const id of ["a", "b", "c"]) google.addMail(id, ["INBOX", "UNREAD"]);
  const unread = ["a", "b", "c"].map((id) => google.view(id));
  await kit.call(calendar("Delete"), { path: at("shown") });
  await kit.call(calendar("Delete"), { path: at("hidden") });
  await kit.call(gmail("MessagesBatchModify"), { path: { userId: "me" }, body: { ids: ["a", "b", "c"], ...READ } });
  const all = await kit.lines((lines) => lines.length === 3 && lines.every((one) => one.back));
  const press = async (index: number) => stateOf(await kit.undo.press("atlas", all[index]!.id, BRUNO, null));
  google.stale("shown", old);
  assert.equal(await press(0), "done");
  assert.equal(google.events.get("shown")!.status, "confirmed");
  google.stale("hidden", never, 9);
  assert.equal(await press(1), "unknown");
  assert.equal(google.events.get("hidden")!.status, "cancelled");
  google.stale("c", unread[2]!, 9);
  assert.equal(await press(2), "unknown");
  assert.equal(writesOf(kit).length, 4, "the bot's three, and the event put back");
  for (const one of unread) google.stale(one.id, one);
  assert.equal(await press(2), "done");
  for (const { id } of unread) assert.ok(google.mails.get(id)!.labelIds.includes("UNREAD"), id);
  // Nor is what is read after it: here the deletion didn't take, and what is read is of before the bot's.
  google.stale("hidden", never, 0);
  kit.executor.state.on = (message: any) => {
    if (!/EventsPatch"/.test(JSON.stringify(message.params ?? {}))) return null;
    google.stale("hidden", never, 9);
    return completed([{ ok: true, value: null }]);
  };
  assert.equal(await press(1), "unknown");
});

test("what a person put back is said to be back, after a second look and with nothing sent", async (t) => {
  const kit = await setup(t);
  const { google } = kit.executor;
  google.addMail("a", ["INBOX", "UNREAD"]);
  await kit.call(gmail("MessagesModify"), { path: { userId: "me", id: "a" }, body: READ });
  const [line] = await kit.lines(undoable);
  google.relabel("a", { addLabelIds: ["UNREAD"] });
  assert.equal(stateOf(await kit.undo.press("atlas", line!.id, BRUNO, null)), "done");
  assert.equal(writesOf(kit).length, 1);
});

test("an Undo of several e-mails is for all that changed: one that doesn't show it is looked at again, or there is none", async (t) => {
  const kit = await setup(t);
  const { google } = kit.executor;
  const some = ["a", "b", "c", "x", "y"];
  for (const id of some) google.addMail(id, ["INBOX", "UNREAD"]);
  google.state.slow = (id) => ({ c: 1, y: 9 })[id] ?? 0;
  const mark = (which: string[]) =>
    kit.call(gmail("MessagesBatchModify"), { path: { userId: "me" }, body: { ids: which, ...READ } });
  await mark(["a", "b", "c"]);
  await kit.lines(undoable);
  await mark(["x", "y"]);
  await kit.settled();
  await pause(200);
  const { lines } = await kit.store.read("atlas");
  assert.ok(lines[0]!.what.kind === "mail-marked" && lines[0]!.what.count === 3);
  assert.deepEqual([lines[1]!.way, lines[1]!.back], ["ask", undefined]);
  assert.equal(stateOf(await kit.undo.press("atlas", lines[0]!.id, BRUNO, null)), "done");
  assert.ok(["a", "b", "c"].every((id) => google.mails.get(id)!.labelIds.includes("UNREAD")));
});

test("a star somebody put before Kinbot looked at what the trash changed stays when it is undone", async (t) => {
  const kit = await setup(t);
  const { google, state } = kit.executor;
  google.addMail("a", ["INBOX", "IMPORTANT"]);
  google.addMail("b", ["INBOX", "IMPORTANT"]);
  let seen = 0;
  state.on = (message: any) => {
    // The first is what was there before; at the second, the person was there already.
    if (state.client === "kinbot-undo" && /MessagesGet"/.test(JSON.stringify(message.params ?? {})) && ++seen % 2 === 0)
      google.relabel(seen === 2 ? "a" : "b", { addLabelIds: ["STARRED"], removeLabelIds: ["IMPORTANT"] });
    return null;
  };
  await kit.call(gmail("MessagesTrash"), { path: { userId: "me", id: "a" } });
  await kit.lines(undoable);
  await kit.call(gmail("MessagesModify"), { path: { userId: "me", id: "b" }, body: { addLabelIds: ["SPAM"] } });
  const all = await kit.lines((lines) => lines.length === 2 && lines.every((one) => one.back));
  state.on = null;
  for (const { id } of all) assert.equal(stateOf(await kit.undo.press("atlas", id, BRUNO, null)), "done");
  assert.deepEqual(google.mails.get("a")!.labelIds.toSorted(), ["INBOX", "STARRED"]);
  assert.ok(google.mails.get("b")!.labelIds.includes("STARRED"));
  assert.ok(!google.mails.get("b")!.labelIds.includes("IMPORTANT"));
});

test("a session that stopped answering is replaced after two limits, and the changes after it have their Undo", async (t) => {
  const kit = await setup(t, { beforeMs: 200 });
  const { google, state } = kit.executor;
  for (const id of ids(3)) google.addEvent(id, EVENT);
  kit.undo.warm("atlas", calendar("Patch"));
  await pause(100);
  state.on = (message: any) => (state.session === "s1" && message.method === "tools/call" ? "hang" : null);
  for (const id of ids(3)) await kit.tool("call", { calls: patch(id) });
  await kit.lines((lines) => undoables(lines) === 1 && lines[2]?.back !== undefined);
  assert.ok(ids(3).every((id) => google.events.get(id)!.start.dateTime === LATER.start.dateTime));
  assert.equal(writesOf(kit).length, 3, "each of the bot's went once");
});

test("a read that Executor refuses doesn't cut the others that go in the same session", async (t) => {
  const kit = await setup(t);
  const { google, state } = kit.executor;
  for (const id of ids(6)) google.addEvent(id, EVENT);
  kit.undo.warm("atlas", calendar("Patch"));
  await pause(100);
  state.pace = (paths) => (paths[0]!.endsWith("EventsGet") ? 300 : 0);
  // Once the others are on their way.
  state.on = (message: any) =>
    state.client === "kinbot-undo" && /EventsGet.*"e0"/.test(JSON.stringify(message.params ?? {}))
      ? pause(100).then(() => 500)
      : null;
  await kit.tool("call", { calls: ids(6).map(patch) });
  await kit.lines((lines) => undoables(lines) === 4);
});

test("too many requests at one Executor say nothing of another, also with an account of the same name", async (t) => {
  for (const [executorOf, way] of [
    [(slug: string) => `https://${slug}.test|org`, "undo"],
    [() => "https://one.test|org", "ask"],
  ] as const) {
    const kit = await setup(t, { old: ["atlas", "nilo"], quietMs: 60_000, executorOf });
    kit.executor.google.addEvent("ev", EVENT);
    kit.executor.state.on = () => completed([fails.limited("me@x.test")]);
    await kit.call(calendar("Insert"), { path: { calendarId: "primary" }, body: EVENT });
    kit.executor.state.on = null;
    await kit.lines(([one]) => one?.outcome === "error");
    await kit.call(calendar("Patch"), { path: at("ev"), body: LATER }, "nilo");
    if (way === "undo") await kit.lines(undoable, "nilo");
    else assert.equal(kit.executor.calls.filter((one) => one.path.endsWith("EventsGet")).length, 0);
  }
});

test("a change right after another, read as before the first, has no Undo: it would take back both", async (t) => {
  const kit = await setup(t);
  const { google } = kit.executor;
  google.addEvent("ev", EVENT);
  google.addMail("a", ["INBOX", "UNREAD"]);
  google.state.slow = 1;
  await kit.call(calendar("Patch"), { path: at("ev"), body: { summary: "First" } });
  await kit.call(calendar("Patch"), { path: at("ev"), body: { summary: "Second" } });
  await kit.call(gmail("MessagesModify"), { path: { userId: "me", id: "a" }, body: { removeLabelIds: ["INBOX"] } });
  google.state.slow = 0;
  await kit.lines((lines) => lines[2]?.back !== undefined);
  google.stale("a", { ...google.view("a"), labelIds: ["INBOX", "UNREAD"] });
  await kit.call(gmail("MessagesTrash"), { path: { userId: "me", id: "a" } });
  await kit.settled();
  await pause(200);
  const { lines } = await kit.store.read("atlas");
  assert.deepEqual(
    lines.slice(0, 4).map((one) => one.way),
    ["undo", "ask", "undo", "ask"],
  );
  // The first isn't undone over the second either, while Google still shows what the first left.
  google.stale("ev", {
    ...google.events.get("ev")!,
    etag: lines[0]!.back!.kind === "event-changed" ? (lines[0]!.back as any).etag : "",
    summary: "First",
    updated: new Date(1_800_000_000_000).toISOString(),
  });
  assert.equal(stateOf(await kit.undo.press("atlas", lines[0]!.id, BRUNO, null)), "moved");
  assert.equal(google.events.get("ev")!.summary, "Second");
});

test("no more than twenty e-mails of an account are read at once after a change or for an Undo, whoever's bot it is", async (t) => {
  const kit = await setup(t, { old: ["atlas", "nilo"] });
  const { google, state, reading } = kit.executor;
  state.pace = (paths) => (paths[0]!.endsWith("Get") ? 40 : 0);
  const talks = ["atlas", "nilo"];
  for (const talk of talks)
    for (const id of ids(60)) google.addMail(`${talk}-${id}`, ["INBOX", "UNREAD"], { threadId: talk });
  await Promise.all(
    talks.map((id) => kit.call(gmail("ThreadsModify"), { path: { userId: "me", id }, body: READ }, id)),
  );
  const lines = await Promise.all(talks.map((bot) => kit.lines(undoable, bot)));
  assert.ok(lines.every(([one]) => one!.what.kind === "mail-marked" && one!.what.count === 60));
  assert.equal(stateOf(await kit.undo.press("atlas", lines[0]![0]!.id, BRUNO, null)), "done");
  assert.ok(reading.most <= 20, `${reading.most} at once`);
});

test("what is read from any version before the bot's change isn't back, however old it is", async (t) => {
  const kit = await setup(t);
  const { google } = kit.executor;
  google.addEvent("ev", EVENT);
  google.addMail("a", ["INBOX", "UNREAD"]);
  google.mails.get("a")!.historyId = "9";
  const first = [structuredClone(google.events.get("ev")!), google.view("a")] as const;
  // Somebody changed both before the bot did.
  google.change("ev", { location: "Rua A" });
  google.relabel("a", { addLabelIds: ["STARRED"] });
  google.mails.get("a")!.historyId = "10";
  await kit.call(calendar("Delete"), { path: at("ev") });
  await kit.call(gmail("MessagesModify"), { path: { userId: "me", id: "a" }, body: READ });
  const all = await kit.lines((lines) => lines.length === 2 && lines.every((one) => one.back));
  const press = async (index: number) => stateOf(await kit.undo.press("atlas", all[index]!.id, BRUNO, null));
  assert.ok(all[1]!.back!.kind === "labels" && all[1]!.back!.mails[0]!.old === "10");
  google.stale("ev", first[0], 9);
  google.stale("a", first[1], 9);
  assert.deepEqual([await press(0), await press(1)], ["unknown", "unknown"]);
  assert.equal(writesOf(kit).length, 2);
  google.stale("a", { ...google.view("a"), labelIds: ["INBOX", "UNREAD"], historyId: "none" }, 9);
  assert.equal(await press(1), "unknown", "a version that isn't a number says nothing");
  google.stale("ev", first[0]);
  google.stale("a", first[1]);
  assert.deepEqual([await press(0), await press(1)], ["done", "done"]);
  assert.equal(google.events.get("ev")!.status, "confirmed");
  assert.ok(google.mails.get("a")!.labelIds.includes("UNREAD"));
});

test("a Gmail whose version doesn't move with the labels still has its Undo said", async (t) => {
  const kit = await setup(t);
  const { google } = kit.executor;
  google.state.still = true;
  google.addMail("a", ["INBOX", "UNREAD"]);
  await kit.call(gmail("MessagesModify"), { path: { userId: "me", id: "a" }, body: READ });
  const [line] = await kit.lines(undoable);
  assert.equal(stateOf(await kit.undo.press("atlas", line!.id, BRUNO, null)), "done");
  assert.ok(google.mails.get("a")!.labelIds.includes("UNREAD"));
});

test("a look after a change that shows an older version of the e-mail doesn't count as the change", async (t) => {
  const kit = await setup(t);
  const { google, state } = kit.executor;
  google.addMail("a", ["INBOX", "UNREAD"]);
  google.mails.get("a")!.historyId = "10";
  let reads = 0;
  state.on = (message: any) => {
    if (/MessagesGet"/.test(JSON.stringify(message.params ?? {})) && ++reads === 2)
      google.stale("a", { ...google.view("a"), labelIds: ["INBOX"], historyId: "9" }, 9);
    return null;
  };
  await kit.call(gmail("MessagesModify"), { path: { userId: "me", id: "a" }, body: READ });
  await kit.settled();
  await pause(200);
  assert.equal(reads, 3);
  assert.equal((await kit.store.read("atlas")).lines[0]!.way, "ask");
});

test("a conversation and its first e-mail have the same name, and what is known of one isn't of the other", async (t) => {
  const kit = await setup(t);
  const { google } = kit.executor;
  for (const id of ["x", "y"]) google.addMail(id, ["INBOX", "UNREAD"], { threadId: "x" });
  await kit.call(gmail("MessagesModify"), { path: { userId: "me", id: "x" }, body: READ });
  const archive = { path: { userId: "me", id: "x" }, body: { removeLabelIds: ["INBOX"] } };
  await kit.call(gmail("ThreadsModify"), archive);
  await kit.lines((lines) => undoables(lines) === 2);
});

/** A change of "ev" by `first`, then one of the bot's that is read ahead as it was before both: which way back the last one has. */
async function wayAfter(kit: Kit, first: () => Promise<unknown>, calendarId = "primary") {
  const { google } = kit.executor;
  google.addEvent("ev", EVENT);
  const was = structuredClone(google.events.get("ev")!);
  await first();
  kit.executor.state.on = null;
  kit.executor.state.asks = null;
  google.stale("ev", was);
  await kit.call(calendar("Patch"), { path: { calendarId, eventId: "ev" }, body: { summary: "Last" } });
  await kit.settled();
  await pause(150);
  return (await kit.store.read("atlas")).lines.findLast((one) => one.what.kind === "event")!.way;
}
const FIRST = { path: at("ev"), body: { summary: "First" } };

test("one calendar by two names is one calendar", async (t) => {
  const kit = await setup(t);
  assert.equal(await wayAfter(kit, () => kit.call(calendar("Patch"), FIRST), "me@x.test"), "ask");
});

const botsOwn = (kit: Kit, message: any) =>
  kit.executor.state.client !== "kinbot-undo" && message.method === "tools/call";
const change = (kit: Kit) => kit.executor.google.change("ev", { summary: "First" });
const program = (name: string) => async (kit: Kit) => {
  kit.executor.state.on = (message) => {
    if (!botsOwn(kit, message)) return null;
    change(kit);
    const execution = { ok: true, value: null, toolCalls: [{ name, ok: true }] };
    return { structuredContent: { status: "completed", execution } };
  };
  await kit.tool("execute", { code: "x" });
};
test("a change with no line of its own, or that may have been made, counts too: approved, failed, unanswered, paused, a program's", async (t) => {
  const ends = (answer: (kit: Kit) => unknown) => async (kit: Kit) => {
    kit.executor.state.on = (message) => (botsOwn(kit, message) ? answer(kit) : null);
    await kit.call(calendar("Patch"), FIRST).catch(() => {});
  };
  const cases: Record<string, [string, (kit: Kit) => Promise<unknown>]> = {
    approved: [
      "ask",
      async (kit) => {
        await kit.access.set("atlas", "agenda", { level: "write" });
        const yes = async () => {
          for (;;) {
            const [waits] = (await kit.approvals.recent()).filter((one) => one.state === "pending");
            if (waits) return kit.approvals.decide(waits.id, "approve", "Bruno");
            await pause(5);
          }
        };
        await Promise.all([kit.call(calendar("Patch"), FIRST), yes()]);
        assert.equal((await kit.store.read("atlas")).lines.length, 0, "no line of it");
        await kit.access.setNoLimits("atlas", true, "Bruno");
      },
    ],
    failed: ["ask", ends((kit) => (change(kit), completed([fails.app("PATCH /x", 500)])))],
    unanswered: ["ask", ends((kit) => (change(kit), "cut"))],
    refused: ["undo", ends(() => completed([fails.app("PATCH /x", 400)]))],
    paused: [
      "ask",
      async (kit) => {
        kit.executor.state.asks = () => ["approval"];
        const { answer } = await kit.call(calendar("Patch"), FIRST);
        const { requestId } = answer.result.structuredContent;
        await kit.tool("resume", { requestId, response: { action: "accept", content: {} } });
      },
    ],
    "a program that writes": ["ask", program(`tools.${calendar("Patch")}`)],
    "a program that can't be told": ["ask", program("?")],
    "a program in another app": ["undo", program("tools.planilhas.api.values.sheetsSpreadsheetsValuesUpdate")],
  };
  for (const [name, [way, first]] of Object.entries(cases))
    await t.test(name, async (inner) => {
      const kit = await setup(inner, name === "approved" ? { old: [] } : {});
      // Nobody changed it where the way back stays: what is read is what there is.
      if (way === "undo") kit.executor.google.stale = () => {};
      assert.equal(await wayAfter(kit, () => first(kit)), way);
    });
});

test("after a change that may have been made, an Undo looks twice and is still done", async (t) => {
  const kit = await setup(t);
  const { google, state } = kit.executor;
  google.addEvent("ev", EVENT);
  await kit.call(calendar("Patch"), { path: at("ev"), body: LATER });
  const [line] = await kit.lines(undoable);
  state.on = (message: any) =>
    /EventsPatch"/.test(JSON.stringify(message.params ?? {})) ? completed([fails.app("PATCH /x", 503)]) : null;
  await kit.call(calendar("Patch"), FIRST);
  state.on = null;
  assert.equal(stateOf(await kit.undo.press("atlas", line!.id, BRUNO, null)), "done");
  assert.deepEqual(google.events.get("ev")!.start, EVENT.start);
});

test("a call that waited in Executor counts for what it changed, and for nothing else of the app", async (t) => {
  const kit = await setup(t);
  kit.executor.google.addEvent("other", EVENT);
  await wayAfter(kit, async () => {
    kit.executor.state.asks = () => ["approval"];
    const { answer } = await kit.call(calendar("Patch"), FIRST);
    const { requestId } = answer.result.structuredContent;
    await kit.tool("resume", { requestId, response: { action: "accept", content: {} } });
  });
  await kit.call(calendar("Patch"), { path: at("other"), body: LATER });
  await kit.lines((lines) => lines.at(-1)?.back !== undefined);
});

test("a calendar whose `updated` doesn't move with a change still has its Undo said: the version the bot left tells", async (t) => {
  const kit = await setup(t);
  const { google } = kit.executor;
  google.state.still = true;
  for (const id of ["coloured", "gone"]) google.addEvent(id, { ...EVENT, colorId: "3" });
  await kit.call(calendar("Patch"), { path: at("coloured"), body: { colorId: "5" } });
  await kit.call(calendar("Delete"), { path: at("gone") });
  const all = await kit.lines((lines) => undoables(lines) === 2);
  for (const { id } of all) assert.equal(stateOf(await kit.undo.press("atlas", id, BRUNO, null)), "done");
  assert.equal(google.events.get("coloured")!.colorId, "3");
  assert.equal(google.events.get("gone")!.status, "confirmed");
});

test("a deletion and an answer too large count too, for what is read next", async (t) => {
  const cases: Record<string, (kit: Kit) => Promise<unknown>> = {
    deleted: async (kit) => {
      await kit.call(calendar("Delete"), { path: at("ev") });
      kit.executor.google.change("ev", { status: "confirmed" });
    },
    "too large": async (kit) => {
      kit.executor.state.on = (message) =>
        botsOwn(kit, message) ? (change(kit), completed([fails.tooLarge()])) : null;
      await kit.call(calendar("Patch"), FIRST);
    },
  };
  for (const [name, first] of Object.entries(cases))
    await t.test(name, async (inner) => {
      const kit = await setup(inner);
      assert.equal(await wayAfter(kit, () => first(kit)), "ask");
    });
});

test("an Undo whose answer is lost counts too: what the bot had left may be what is read next", async (t) => {
  const kit = await setup(t);
  const { google, state } = kit.executor;
  google.addEvent("ev", EVENT);
  await kit.call(calendar("Patch"), FIRST);
  const [line] = await kit.lines(undoable);
  const left = structuredClone(google.events.get("ev")!);
  state.on = (message: any) => {
    if (state.client !== "kinbot-undo" || !/EventsPatch"/.test(JSON.stringify(message.params ?? {}))) return null;
    google.change("ev", { summary: EVENT.summary });
    return "cut";
  };
  assert.equal(stateOf(await kit.undo.press("atlas", line!.id, BRUNO, null)), "done");
  state.on = null;
  google.stale("ev", left);
  await kit.call(calendar("Patch"), { path: at("ev"), body: { summary: "Last" } });
  await kit.settled();
  await pause(150);
  assert.equal((await kit.store.read("atlas")).lines[1]!.way, "ask");
});
