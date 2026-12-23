// (organizations stage 3, front 1) Who may talk alone with which bot, when a chat is closed, the admin's switches, and the 30 days a
// person's chats are kept once they lose their access.
import assert from "node:assert/strict";
import { test } from "node:test";
import { ORG_A, ORG_B, privateKit } from "./fake-private-chats.mts";
import { RETENTION_MS } from "./private-chats.mts";

const DAY = 24 * 3600_000;
const slugs = (list: { slug: string }[]) => list.map((bot) => bot.slug).toSorted();

test("a member may talk alone with the shareable bots of the rooms they are in; a visitor with none", async (t) => {
  const kit = await privateKit();
  t.after(kit.done);
  const home = async (person: string, org: string) => kit.chats.home(person, org, () => false);
  assert.deepEqual(slugs((await home("ana", ORG_A))!.bots), ["alpha"], "cdx is in her room but can't be shared");
  assert.deepEqual(slugs((await home("bia", ORG_A))!.bots), ["alpha2"]);
  assert.deepEqual(slugs((await home("carl", ORG_B))!.bots), ["bravo"]);
  assert.equal(await home("vis", ORG_A), null, "a visitor only reads rooms");
  assert.equal(await home("ana", ORG_B), null, "another organization is none of theirs");
  assert.equal(await home("nobody", ORG_A), null);
});

test("an admin may talk alone with any shareable bot of the organization, in the rooms or not", async (t) => {
  const kit = await privateKit();
  t.after(kit.done);
  assert.deepEqual(slugs((await kit.chats.home("adm", ORG_A, () => false))!.bots), ["alpha", "alpha2"]);
});

test("a chat is started only with a bot the person may talk to, and others are not found", async (t) => {
  const kit = await privateKit();
  t.after(kit.done);
  const ana = { personId: "ana", name: "Ana Beatriz" };
  await assert.rejects(kit.chats.create(ana, ORG_A, "alpha2", ""), { status: 404 }, "a bot of a room she isn't in");
  await assert.rejects(kit.chats.create(ana, ORG_A, "bravo", ""), { status: 404 }, "another organization's bot");
  await assert.rejects(kit.chats.create(ana, ORG_B, "bravo", ""), { status: 404 }, "an organization she isn't in");
  await assert.rejects(kit.chats.create(ana, ORG_A, "cdx", ""), { code: "not-shareable" });
  await assert.rejects(kit.chats.create({ personId: "vis", name: "Vera" }, ORG_A, "alpha", ""), { status: 404 });
  const chat = await kit.chats.create(ana, ORG_A, "alpha", "Faturas");
  assert.equal(chat.privateChat?.personId, "ana");
  assert.match(chat.id, /^dm_[a-f0-9]{10}$/);
  assert.equal(chat.members.length, 1);
  // The person's chats are in the chats' store, never in the rooms'.
  assert.deepEqual(await kit.roomStore.list(), []);
});

test("the admin turns private chats off for a bot or for a room: new chats stop, old ones close, others are unharmed", async (t) => {
  const kit = await privateKit();
  t.after(kit.done);
  const chat = await kit.chatFor("ana", ORG_A, "alpha");
  assert.equal(await kit.chats.closedReason(chat), null);
  await kit.rules.setBot("alpha", true, { personId: "adm", name: "Bruno" });
  const closed = await kit.chats.closedReason(chat);
  assert.deepEqual(
    closed && "off" in closed ? { why: closed.why, by: closed.off.by, scope: closed.off.scope } : closed,
    {
      why: "off",
      by: "Bruno",
      scope: "bot",
    },
  );
  assert.deepEqual(
    slugs((await kit.chats.home("ana", ORG_A, () => false))!.bots),
    [],
    "no new chat with a bot that is off",
  );
  await assert.rejects(kit.chats.create({ personId: "ana", name: "Ana" }, ORG_A, "alpha", ""), { status: 404 });
  assert.ok(kit.chats.mayRun(chat), "the engine refuses a message to it too");
  // Read-only, not gone: the old messages are still there for her.
  assert.ok(await kit.chats.get(chat.id));
  assert.equal(
    await kit.chats.closedReason(await kit.chatFor("bia", ORG_A, "alpha2")),
    null,
    "another bot is untouched",
  );
  await kit.rules.setBot("alpha", false, { personId: "adm", name: "Bruno" });
  assert.equal(await kit.chats.closedReason(chat), null);
  // By room: alpha is reached only through roomA1.
  await kit.rules.setRoom("roomA1", true, { personId: "adm", name: "Bruno" });
  const byRoom = await kit.chats.closedReason(chat);
  assert.equal(byRoom && "off" in byRoom ? byRoom.off.scope : null, "room");
  // An admin reaches the bot with no room, so the room's switch does not close it for them.
  const adminChat = await kit.chatFor("adm", ORG_A, "alpha2");
  assert.equal(await kit.chats.closedReason(adminChat), null);
  await kit.rules.setRoom("roomA1", false, { personId: "adm", name: "Bruno" });
  assert.equal(await kit.chats.closedReason(chat), null);
});

test("a chat with a bot that can no longer be shared, or whose room the person left, is closed with its reason", async (t) => {
  const kit = await privateKit();
  t.after(kit.done);
  const chat = await kit.chatFor("ana", ORG_A, "alpha");
  kit.blocked.add("alpha");
  assert.deepEqual(await kit.chats.closedReason(chat), { why: "not-shareable" });
  kit.blocked.delete("alpha");
  kit.held.ana![ORG_A]!.rooms = ["roomA2"];
  assert.deepEqual(await kit.chats.closedReason(chat), { why: "no-room" });
  kit.held.ana![ORG_A]!.role = "visitor";
  assert.deepEqual(await kit.chats.closedReason(chat), { why: "no-access" });
});

test("the 30 days: a person who loses access keeps their chats for 30 days, then they are deleted; back in time, they are restored", async (t) => {
  let clock = Date.parse("2026-12-01T10:00:00Z");
  const kit = await privateKit({ nowMs: () => clock });
  t.after(kit.done);
  const kept = await kit.chatFor("ana", ORG_A, "alpha");
  const other = await kit.chatFor("bia", ORG_A, "alpha2");
  const removed: string[] = [];
  const sweep = () => kit.chats.sweep(async (chat) => void removed.push(chat.id));

  assert.deepEqual(await sweep(), { marked: 0, deleted: 0 }, "everyone has access: nothing marked");
  const gone = kit.held.ana![ORG_A]!;
  delete kit.held.ana![ORG_A];
  assert.deepEqual(await sweep(), { marked: 1, deleted: 0 }, "removed: the 30 days start, nothing is deleted");
  clock += 29 * DAY;
  assert.deepEqual(await sweep(), { marked: 1, deleted: 0 });
  assert.ok(await kit.chats.get(kept.id), "kept at day 29");
  // Invited again before the 30 days: the chats are as they were.
  kit.held.ana![ORG_A] = gone;
  assert.deepEqual(await sweep(), { marked: 0, deleted: 0 });
  assert.ok(await kit.chats.get(kept.id), "restored");
  // Removed again: it is a new 30 days, not what was left of the first.
  delete kit.held.ana![ORG_A];
  await sweep();
  clock += 29 * DAY;
  await sweep();
  assert.ok(await kit.chats.get(kept.id));
  clock += 2 * DAY;
  const last = await sweep();
  assert.equal(last.deleted, 1);
  assert.equal(await kit.chats.get(kept.id), null, "deleted after 30 days");
  assert.deepEqual(removed, [kept.id], "its thread went too");
  assert.ok(await kit.chats.get(other.id), "nobody else's chat is touched");
  assert.equal(RETENTION_MS, 30 * DAY);
});

test("a deleted organization's private chats get the same 30 days, never deleted on one look", async (t) => {
  let clock = Date.parse("2026-12-01T10:00:00Z");
  const kit = await privateKit({ nowMs: () => clock });
  t.after(kit.done);
  const chat = await kit.chatFor("carl", ORG_B, "bravo");
  const mine = await kit.chatFor("ana", ORG_A, "alpha");
  kit.gone.add(ORG_B);
  const removed: string[] = [];
  const sweep = () => kit.chats.sweep(async (one) => void removed.push(one.id));
  assert.deepEqual(await sweep(), { marked: 1, deleted: 0 }, "marked, not deleted");
  assert.ok(await kit.chats.get(chat.id));
  clock += 31 * DAY;
  assert.deepEqual(await sweep(), { marked: 0, deleted: 1 });
  assert.equal(await kit.chats.get(chat.id), null);
  assert.ok(await kit.chats.get(mine.id));
  assert.deepEqual(removed, [chat.id]);
});

test("a chat whose conversation can't be deleted yet stays whole, for its person's delete and for the sweep, which tries again", async (t) => {
  let clock = Date.parse("2026-12-01T10:00:00Z");
  const kit = await privateKit({ nowMs: () => clock });
  t.after(kit.done);
  const chat = await kit.chatFor("ana", ORG_A, "alpha");
  let away = true;
  const drop = async () => {
    if (away) throw new Error("a routine couldn't be moved out");
  };
  await assert.rejects(kit.chats.remove(chat.id, drop), /moved out/);
  assert.ok(await kit.chats.get(chat.id));
  delete kit.held.ana![ORG_A];
  await kit.chats.sweep(drop);
  clock += 31 * DAY;
  assert.deepEqual(await kit.chats.sweep(drop), { marked: 1, deleted: 0 });
  assert.ok(await kit.chats.get(chat.id));
  away = false;
  assert.deepEqual(await kit.chats.sweep(drop), { marked: 0, deleted: 1 });
});

test("security: a sweep while the organizations or the people don't answer touches nothing (a restart deleted every chat)", async (t) => {
  let clock = Date.parse("2026-12-01T10:00:00Z");
  const kit = await privateKit({ nowMs: () => clock });
  t.after(kit.done);
  const chat = await kit.chatFor("ana", ORG_A, "alpha");
  const removed: string[] = [];
  const sweep = () => kit.chats.sweep(async (one) => void removed.push(one.id));
  // The gateway's start: the organizations' store is null until the first placing went through.
  kit.down.orgs = true;
  assert.deepEqual(await sweep(), { marked: 0, deleted: 0, skipped: true });
  // A server with no people store: every membership reads as none.
  kit.down.orgs = false;
  kit.down.people = true;
  assert.deepEqual(await sweep(), { marked: 0, deleted: 0, skipped: true });
  kit.down.people = false;
  // A mark made while everything answered is not advanced by an outage either: an outage past the 30 days still deletes nothing.
  delete kit.held.ana![ORG_A];
  assert.deepEqual(await sweep(), { marked: 1, deleted: 0 });
  clock += 31 * DAY;
  kit.down.orgs = true;
  assert.deepEqual(await sweep(), { marked: 0, deleted: 0, skipped: true });
  assert.ok(await kit.chats.get(chat.id));
  assert.deepEqual(removed, []);
});

test("security: a person demoted to Visitor starts the 30 days like one removed", async (t) => {
  let clock = Date.parse("2026-12-01T10:00:00Z");
  const kit = await privateKit({ nowMs: () => clock });
  t.after(kit.done);
  const chat = await kit.chatFor("ana", ORG_A, "alpha");
  kit.held.ana![ORG_A] = { role: "visitor", rooms: ["roomA1"] };
  const sweep = () => kit.chats.sweep(async () => {});
  assert.deepEqual(await sweep(), { marked: 1, deleted: 0 });
  clock += 31 * DAY;
  assert.deepEqual(await sweep(), { marked: 0, deleted: 1 });
  assert.equal(await kit.chats.get(chat.id), null);
});

test("a person has a bounded number of chats", async (t) => {
  const kit = await privateKit();
  t.after(kit.done);
  const ana = { personId: "ana", name: "Ana" };
  for (let i = 0; i < 100; i += 1) await kit.chats.create(ana, ORG_A, "alpha", `c${i}`);
  await assert.rejects(kit.chats.create(ana, ORG_A, "alpha", "one more"), { code: "too-many-chats", status: 429 });
});
