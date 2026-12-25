// (organizations stage 2, review) Every room response a person is served, read whole: no key that names a T3 thing (a thread, a
// run, a message, a request) and no value that is one of T3's ids, anywhere in it — the list's discussions included.
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { createRoomDiscussions } from "./room-discussions.mts";
import { personRoom, personSummary, type RosterFace } from "./room-person-view.mts";
import { personTurn } from "./room-replies.mts";
import { createRoomRoutes, type PersonPresenter } from "./rooms-routes.mts";
import { createRooms } from "./rooms.mts";
import type { RoomEngine } from "./room-turn.mts";
import { realT3 } from "../scripts/t3-methods.mts";

const T3_KEYS =
  /^(threadId|threadIds|runId|replyRunId|chainRunIds|childThreadIds|messageId|replyItemId|itemId|requestId|projectId|mainThreadId)$/;
const T3_IDS = ["T3THREAD-", "T3RUN-", "T3MSG-", "T3ITEM-", "project-alpha", "main-alpha"];

/** Every key and every string of a JSON value, however deep. */
function scan(value: unknown, where = "$", found: string[] = []): string[] {
  if (typeof value === "string") {
    for (const id of T3_IDS) if (value.includes(id)) found.push(`${where} holds ${id}`);
  } else if (Array.isArray(value)) value.forEach((item, at) => scan(item, `${where}[${at}]`, found));
  else if (value && typeof value === "object")
    for (const [key, item] of Object.entries(value)) {
      if (T3_KEYS.test(key)) found.push(`${where}.${key}`);
      scan(item, `${where}.${key}`, found);
    }
  return found;
}

const bots = [
  {
    slug: "alpha",
    name: "Alpha",
    label: "A",
    color: "teal",
    shape: "sphere",
    avatarImage: null,
    projectId: "project-alpha",
    mainThreadId: "main-alpha",
  },
  {
    slug: "beta",
    name: "Beta",
    label: "B",
    color: "violet",
    shape: "blob",
    avatarImage: null,
    projectId: "project-beta",
    mainThreadId: "main-beta",
  },
];
const rpc = {
  async call(): Promise<any> {
    return { thread: { runtimeMode: "auto", modelSelection: "model-1" } };
  },
  async dispatch() {
    return { ok: true };
  },
};
realT3(rpc);
const engine = {
  isBusy: () => false,
  send: async () => ({ turn: null, queued: false }),
  stop: async () => true,
  recover: async () => [],
} as unknown as RoomEngine;

test("no room response a person is served names a Conversation, run, message or request, the list's discussions included", async (t) => {
  const dir = await mkdtemp(path.join(tmpdir(), "room-person-ids-"));
  t.after(() => rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 25 }));
  const rooms = createRooms({ file: path.join(dir, "rooms.json") });
  const discussions = createRoomDiscussions({ rooms, root: dir, file: path.join(dir, "room-discussions.json") });
  const channel = await rooms.create({
    name: "infra",
    members: [
      { slug: "alpha", name: "Alpha" },
      { slug: "beta", name: "Beta" },
    ],
  });
  for (const slug of ["alpha", "beta"]) await rooms.setMember(channel.id, slug, { threadId: `T3THREAD-${slug}` });
  await rooms.appendTurn(channel.id, {
    id: "t1",
    at: "2026-01-01T00:00:00.000Z",
    text: "x",
    mentions: [],
    replyTo: null,
    status: "done",
    runs: [
      {
        slug: "alpha",
        status: "replied",
        runId: "T3RUN-1",
        messageId: "T3MSG-1",
        replyRunId: "T3RUN-2",
        replyItemId: "T3ITEM-1",
      } as never,
    ],
  });
  const { room: child } = await discussions.open({
    parentRoomId: channel.id,
    title: "Upgrade",
    members: [{ slug: "alpha", name: "Alpha" }],
    opener: { kind: "bot", slug: "alpha" },
    anchor: { turnId: "t1", slug: "alpha" },
  });
  await rooms.setMember(child.id, "alpha", { threadId: "T3THREAD-discussion" });

  const person: PersonPresenter = {
    room: async (room, roster) => personRoom(room, roster as unknown as ReadonlyMap<string, RosterFace>, null),
    summary: personSummary,
    turn: (room, turn) => personTurn(room, turn),
    claim: async () => ({ attachments: [], release: async () => {} }),
  };
  const routes = createRoomRoutes({
    rooms,
    engine,
    rpc,
    discussions,
    bots: async () => bots,
    launch: async () => ({ runtimeMode: "auto" }),
    send: (res: any, status: number, body: unknown) => Object.assign(res, { status, body }),
    readBody: async () => null,
    requireJson: () => {},
    checkOrigin: () => true,
    log: () => {},
  } as never);
  const get = async (p: string, as: PersonPresenter | null) => {
    const res: any = {};
    await routes.handle({ method: "GET", headers: {} } as never, res, new URL(`http://x${p}`), { person: as });
    assert.equal(res.status, 200, p);
    return res.body;
  };

  // The owner's own list holds the discussion's member thread: the scan finds what it is there to find.
  const owners = await get("/api/rooms", null);
  assert.ok(scan(owners).some((line) => line.includes("discussions[0].members[0].threadId")));

  for (const p of ["/api/rooms", `/api/rooms/${channel.id}`, `/api/rooms/${child.id}`]) {
    const body = await get(p, person);
    assert.deepEqual(scan(body), [], `${p} names nothing of T3`);
  }
  const list = await get("/api/rooms", person);
  assert.deepEqual(list.rooms[0].discussions[0].members, [{ slug: "alpha" }]);
});
