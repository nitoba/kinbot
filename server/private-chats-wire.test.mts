// (organizations stage 3, front 1) The shape of the gateway's wiring that keeps a private chat private. Source-reading tests, like
// gate-wire.test.mts: they fail when a line that must stay as it is changes.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const gateway = readFileSync(path.join(here, "gateway.mts"), "utf8");

test("the private chats are served before the rooms' routes, and the rooms' own list never holds one", () => {
  assert.ok(gateway.indexOf("dmRoutes.handle(req, res, url)") > 0);
  assert.ok(
    gateway.indexOf("dmRoutes.handle(req, res, url)") < gateway.indexOf("roomFilesRoutes.handle(req, res, url)"),
  );
  // The stores are two: a room is never found in the chats' file, nor a chat in the rooms'.
  assert.match(gateway, /file: path\.join\(appDir, "private-chats\.json"\)/);
  assert.match(gateway, /rooms: privateChats\.store,\s+rpc: roomRpc/);
});

test("what lists, searches, counts or tells people of rooms never reads the private chats", () => {
  // These read the rooms' list alone: the people's live channel, their requests and Home, their room events, the claims the gate finds
  // a thread's organization by (a claimed chat would open to the admins' `chat.manage`), and the organizations' own placing.
  for (const needle of [
    "const roomLive = createRoomLive({\n  rooms: () => rooms.list(),",
    "roomRequests = createRoomRequests({\n  rooms: () => rooms.list(),",
    "personRoomEvents(scope, () => rooms.list())",
    "    rooms: await rooms.list(),\n    botOrg: (slug) => store.botOrganization(slug),",
    "const [bots, roomList] = await Promise.all([listBots(), rooms.list()]);",
  ])
    assert.ok(gateway.includes(needle), needle);
  // And the chats are in the places that need to know a thread is a bot's own: nothing else calls `threadRooms`.
  const uses = [...gateway.matchAll(/threadRooms\(\)/g)].length;
  // The ninth: the work a person started that outlives their turn (late-work.mts). The tenth: what a bot may read for a person (guest-reads.mts), which has to know a private chat to keep it from everyone else.
  // The eleventh: where a call that waits for a person may come from (call-origin.mts), so one a private chat may have asked is shown
  // only to who approves everywhere.
  // The twelfth: whether other people talk with a bot, for the warning before its limits are taken off (hears-from.mts). It gives the
  // server's owner a yes or a no, never whose chat it is or a word of it, and nothing to anyone else.
  // The thirteenth: which threads a room or a chat still has, so the cleanup of deleted ones never touches them (left-cleanup.mts). It
  // takes their ids alone.
  // The fourteenth: a bot's memory in two parts (own-memory.mts), which gives the owner's part to no room and no private chat.
  // The fifteenth: the same memory at its split, which has to know from when on a room or a chat still has its messages. It takes the times alone.
  // The sixteenth: which conversations an offer to learn a skill came from (skill-offer-evidence.mts), so one that touches a private
  // chat is refused and nothing of it is told. The seventeenth: the bot's own chats told to a bot that can't list them, so a private
  // chat is left out of them.
  // The eighteenth: whether a conversation is a room's or a chat's, so an answer its AI plan stopped goes on inside that turn, as its
  // person's, and never by itself (reserve.mts). It gives a yes or a no.
  // The nineteenth: whose a conversation is, for a bot that is paused (bot-pause-owner.mts): nothing of it starts in a private chat
  // either. Of a message that waits there it keeps the chat's id alone, never a word, nor whose it is.
  assert.equal(uses, 19, "a new place that reads the chats' threads is a decision: say why in this test");
});

test("the private chats' requests reach the admins only as needs, and a chat is the gate's alone to open", () => {
  assert.match(gateway, /extraNeeds: \(viewer\) => privateRequests\?\.privateNeeds\(viewer\)/);
  assert.match(gateway, /dmChat: \(id\) => \{/);
  assert.match(gateway, /approvalsToAdmins: true/);
  assert.doesNotMatch(gateway, /privateChats\.list\(\)[^\n]*threadClaimsOf/);
});

test("security: the sweeper runs once the organizations were placed and every hour after, never before", () => {
  assert.match(gateway, /setInterval\(sweepPrivateChats, 60 \* 60_000\)/);
  // Not at the start: until the first placing went through the organizations' store is null and every chat reads as orphaned.
  assert.doesNotMatch(gateway, /\nsweepPrivateChats\(\);/);
  assert.match(gateway, /organizationsLink\.place\(\)\.then\(\(placed\) => \{\n  if \(placed\) sweepPrivateChats\(\);/);
  // And each tick is skipped by the sweep itself while the organizations or the people don't answer.
  assert.match(gateway, /ready: \(\) => organizationsLink\.store\(\) !== null,/);
  assert.match(gateway, /ready: \(\) => Boolean\(peopleWire\),/);
  assert.match(gateway, /privateEngine\.recover\(\)/);
});

test("the team's spend limits hold a private chat: its message, its running turn, its bot's new work, and its spend counts", () => {
  // The route refuses past a limit, and the chats' engine checks again when the turn starts and while it runs (`live`).
  assert.match(gateway, /const dmRoutes = createDmRoutes\(\{[\s\S]*?\n  spend: teamSpend,[^\n]*\n[\s\S]*?\n\}\);/);
  assert.match(
    gateway,
    /const privateEngine = createRoomEngine\(\{[\s\S]*?\n  spend: teamSpend,[^\n]*\n[\s\S]*?\n\}\);/,
  );
  // A delegation from a chat is held by the guard, which reads the chats too.
  assert.match(gateway, /createGuestToolGuard\(\(\) => threadRooms\(\), teamSpend\)/);
  // And the ledger learns whose a chat's turns were from the chats' own source.
  assert.match(gateway, /privateChatAttributions\(\(await privateChatsRef\.current\?\.list\(\)\) \?\? \[\]\)/);
  assert.doesNotMatch(gateway, /spend-gate-link|loadSpendGate/);
});

test("a private chat's routines leave it before it is deleted, and never for the owner's chat", () => {
  const body = /async function deletePrivateChat\(chat: Room\) \{([\s\S]*?)\n\}/.exec(gateway)![1]!;
  const move = body.indexOf("await roomRoutines.moveOut(threads, { personal: chat.privateChat!.personId });");
  assert.ok(move > 0 && move < body.indexOf('"thread.delete"'), body);
});
