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
  assert.equal(uses, 8, "a new place that reads the chats' threads is a decision: say why in this test");
});

test("the private chats' requests reach the admins only as needs, and a chat is the gate's alone to open", () => {
  assert.match(gateway, /extraNeeds: \(viewer\) => privateRequests\?\.privateNeeds\(viewer\)/);
  assert.match(gateway, /dmChat: \(id\) => \{/);
  assert.match(gateway, /approvalsToAdmins: true/);
  assert.doesNotMatch(gateway, /privateChats\.list\(\)[^\n]*threadClaimsOf/);
});

test("the sweeper runs at the start and every hour, and a private chat's engine recovers its turns", () => {
  assert.match(gateway, /setInterval\(sweepPrivateChats, 60 \* 60_000\)/);
  assert.match(gateway, /\nsweepPrivateChats\(\);/);
  assert.match(gateway, /privateEngine\.recover\(\)/);
});
