// (organizations stage 2.7) A room's files for a person: uploads checked and kept per room, the bots' copy made in T3, and a file served
// only by the room's own key, only if the room has it. Never T3's store at large, a bot's workspace or another chat's attachments.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import http from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { Readable } from "node:stream";
import { test, type TestContext } from "node:test";
import {
  classifyUpload,
  createRoomFiles,
  FileRefusal,
  PERSON_FILE_MAX_BYTES,
  PERSON_PENDING_MAX,
  type FilesT3,
} from "./room-files.mts";
import { createRoomFilesRoutes } from "./room-files-routes.mts";
import { fileOf, type RoomReplies } from "./room-replies.mts";
import { DEFAULT_SETTINGS, type Room } from "./rooms.mts";

const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(40)]);
const PDF = Buffer.from("%PDF-1.4\n%%EOF\n");

const roomOf = (id: string, over: Partial<Room> = {}): Room => ({
  id,
  name: id,
  description: "",
  guidance: "",
  section: null,
  pinned: false,
  createdAt: "2026-12-01T00:00:00.000Z",
  settings: { ...DEFAULT_SETTINGS, lead: "alpha" },
  members: [],
  formerMembers: [],
  turns: [],
  ...over,
});

/** A T3 that keeps what it is given and holds a few files of other chats and a bot's workspace. */
function fakeT3() {
  const held = new Map<string, Buffer>([
    ["thread-other-chat-att", Buffer.from("ANOTHER CHAT'S FILE")],
    ["bot-report", Buffer.from("%PDF-1.4 the bot's report")],
    ["sent-by-owner", Buffer.from("the owner's file in a message")],
  ]);
  const reads: string[] = [];
  const t3: FilesT3 = {
    async upload(file) {
      const id = `pending-${randomUUID()}-${file.name.split(".").pop()}`;
      held.set(id, file.bytes);
      return { id };
    },
    async read(id) {
      reads.push(id);
      const bytes = held.get(id);
      return bytes ? { body: Readable.from([bytes]), size: bytes.length } : null;
    },
  };
  return { t3, held, reads };
}
async function setup(
  t: TestContext,
  over: {
    botFile?: (key: string) => Promise<unknown>;
    dir?: string;
    clock?: number;
    dayBytes?: { person: number; room: number };
  } = {},
) {
  const dir = over.dir ?? (await mkdtemp(path.join(process.env.TMPDIR ?? "/var/tmp", "room-files-")));
  if (!over.dir) t.after(() => rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 25 }));
  const fake = fakeT3();
  let clock = over.clock ?? Date.now();
  const files = createRoomFiles({
    dir,
    t3: fake.t3,
    replies: { botFile: async (_room, key) => (await over.botFile?.(key)) ?? null } as Pick<RoomReplies, "botFile">,
    now: () => clock,
    ...(over.dayBytes ? { dayBytes: over.dayBytes } : {}),
  });
  return { dir, files, fake, advance: (ms: number) => (clock += ms) };
}
const text = async (served: { body: Readable } | null) => {
  const chunks: Buffer[] = [];
  for await (const chunk of served!.body) chunks.push(Buffer.from(chunk));
  return Buffer.concat(chunks).toString();
};
const ana = { personId: "ana", serverOwner: false };
const bia = { personId: "bia", serverOwner: false };
const bruno = { personId: "bruno", serverOwner: true };

test("a person's file is checked, kept in the room's folder, copied to T3 for the bots and named by the room's key", async (t) => {
  const { dir, files, fake } = await setup(t);
  const casa = roomOf("casa");
  const view = await files.upload(casa, "ana", { name: "../../etc/photo.png", contentType: "image/png", bytes: PNG });
  assert.deepEqual(
    [view.name, view.type, view.mimeType, view.sizeBytes],
    ["photo.png", "image", "image/png", PNG.length],
  );
  assert.match(view.id, /^[0-9a-f]{32}$/);
  assert.equal(view.url, `/api/rooms/casa/files/${view.id}`);
  assert.equal(fake.held.size, 3 + 1, "T3 has a copy for the bots");
  assert.deepEqual((await readdir(path.join(dir, "casa"))).toSorted(), [`${view.id}.bin`, `${view.id}.json`]);
  // The message names the key; what the bots are sent is what the gateway kept, never what the body says.
  const taken = await files.claim("casa", "ana", [
    { id: view.id, name: "FORGED.exe", mimeType: "text/html", sizeBytes: 1, type: "file" },
  ]);
  assert.deepEqual(
    taken.attachments.map(({ id, ...rest }) => [id.startsWith("pending-"), rest]),
    [[true, { type: "image", name: "photo.png", mimeType: "image/png", sizeBytes: PNG.length }]],
  );
  // Each once, and only the one who uploaded it.
  await assert.rejects(files.claim("casa", "ana", [view.id]), { code: "unknown-file" });
  const second = await files.upload(casa, "ana", { name: "a.pdf", bytes: PDF });
  await assert.rejects(files.claim("casa", "bia", [second.id]), { code: "unknown-file" });
  await assert.rejects(files.claim("casa", "ana", [second.id, second.id]), { code: "unknown-file" });
  // A message that was not taken gives the file back.
  const again = await files.claim("casa", "ana", [second.id]);
  await again.release();
  assert.equal((await files.claim("casa", "ana", [second.id])).attachments.length, 1);
});

test("a message can name only the sender's own uploads of this room: not T3's ids, not another room's, not a path", async (t) => {
  const { files } = await setup(t);
  const mine = await files.upload(roomOf("casa"), "ana", { name: "a.pdf", bytes: PDF });
  for (const forged of [
    "thread-other-chat-att",
    "bot-report",
    "pending-00000000-0000-0000-0000-000000000000",
    "../casa/x",
    "/etc/passwd",
    mine.id.replace(/./, "z"),
  ])
    await assert.rejects(files.claim("casa", "ana", [forged]), { code: "unknown-file" }, forged);
  await assert.rejects(
    files.claim("obra", "ana", [mine.id]),
    { code: "unknown-file" },
    "the key of another room's file",
  );
  await assert.rejects(files.claim("casa", "ana", "not a list"), FileRefusal);
  await assert.rejects(
    files.claim(
      "casa",
      "ana",
      Array.from({ length: 11 }, (_, at) => `k${at}`),
    ),
    { code: "too-many" },
  );
  assert.deepEqual((await files.claim("casa", "ana", undefined)).attachments, []);
});

test("what may be attached: known kinds that are what their name says, up to 20 MB, and nothing that runs", async (t) => {
  const { files } = await setup(t);
  const casa = roomOf("casa");
  const refuse = (name: string, bytes: Buffer, contentType?: string) =>
    files.upload(casa, "ana", { name, bytes, contentType });
  for (const name of ["run.exe", "page.html", "image.svg", "script.sh", "pack.zip", "noextension", "x.js", "a.png.exe"])
    await assert.rejects(refuse(name, Buffer.from("x")), { code: "type-not-allowed" }, name);
  await assert.rejects(
    refuse("photo.png", Buffer.from("<script>alert(1)</script>")),
    { code: "not-what-it-says" },
    "a page called a picture",
  );
  await assert.rejects(
    refuse("photo.png", PNG, "text/html"),
    { code: "not-what-it-says" },
    "a type that says otherwise",
  );
  await assert.rejects(
    refuse("notes.txt", Buffer.from([0x41, 0x00, 0x42])),
    { code: "not-what-it-says" },
    "a program called text",
  );
  await assert.rejects(refuse("notes.txt", Buffer.from([0xff, 0xfe, 0xfd])), { code: "not-what-it-says" });
  await assert.rejects(refuse("a.docx", Buffer.from("not a zip")), { code: "not-what-it-says" });
  await assert.rejects(refuse("a.pdf", Buffer.alloc(0)), { code: "empty" });
  await assert.rejects(refuse("a.pdf", Buffer.alloc(PERSON_FILE_MAX_BYTES + 1, 0x25)), {
    code: "too-large",
    status: 413,
  });
  for (const [name, bytes, type] of [
    ["a.pdf", PDF, "application/pdf"],
    ["notes.md", Buffer.from("# hello ç"), "text/plain"],
    ["data.csv", Buffer.from("a,b\n1,2"), undefined],
    ["a.jpeg", Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0]), "image/jpeg"],
    ["a.webp", Buffer.from("RIFF\0\0\0\0WEBP"), "application/octet-stream"],
    ["sheet.xlsx", Buffer.from("PK\u0003\u0004"), undefined],
  ] as const)
    assert.equal((await refuse(name, bytes, type)).name, name);
  assert.equal(classifyUpload("A.PNG", "image/png; charset=binary", PNG).mime, "image/png");
});

test("a file is served only by the room's key and only if the room has it", async (t) => {
  const bot = {
    id: "bot-report",
    view: fileOf("casa", { id: "bot-report", name: "report.pdf", mimeType: "application/pdf", sizeBytes: 25 })!.view,
  };
  const { files, fake } = await setup(t, { botFile: async (key) => (key === bot.view.id ? bot : null) });
  const owners = fileOf("casa", {
    id: "sent-by-owner",
    name: "brief.pdf",
    mimeType: "application/pdf",
    sizeBytes: 30,
  })!;
  const casa = roomOf("casa", {
    turns: [
      {
        id: "t1",
        at: "x",
        text: "",
        mentions: [],
        replyTo: null,
        status: "done",
        runs: [],
        attachments: [
          { type: "file", id: "sent-by-owner", name: "brief.pdf", mimeType: "application/pdf", sizeBytes: 30 },
        ],
      },
    ],
  });
  const view = await files.upload(casa, "ana", { name: "mine.png", bytes: PNG });

  // Unsent, it is the uploader's alone (and the server owner's); sent, the room's.
  assert.equal(await files.serve(casa, bia, view.id), null);
  assert.ok(await files.serve(casa, ana, view.id));
  assert.ok(await files.serve(casa, bruno, view.id));
  await files.claim("casa", "ana", [view.id]);
  const served = await files.serve(casa, bia, view.id);
  assert.deepEqual([served!.name, served!.mime, served!.inline], ["mine.png", "image/png", true]);
  served!.body.destroy();
  // A file of a message of the room, from T3 by the id the room recorded; a file a member posted in a reply.
  assert.equal(await text(await files.serve(casa, bia, owners.view.id)), "the owner's file in a message");
  const posted = await files.serve(casa, bia, bot.view.id);
  assert.deepEqual([await text(posted), posted!.inline], ["%PDF-1.4 the bot's report", false]);
  // Anything else: not there. A key from another room, T3's own ids and paths, a key nobody made.
  const other = roomOf("obra");
  for (const [room, key] of [
    [other, view.id],
    [other, owners.view.id],
    [casa, fileOf("casa", { id: "thread-other-chat-att" })!.view.id],
    [casa, "0".repeat(32)],
    [casa, "thread-other-chat-att"],
    [casa, "../casa/" + view.id],
    [casa, ""],
  ] as const)
    assert.equal(await files.serve(room, bruno, key), null, key);
  assert.ok(!fake.reads.includes("thread-other-chat-att"), "T3 was never asked for a file the room doesn't have");
});

test("limits per person and per room, and what nobody sent is swept", async (t) => {
  const { dir, files, advance } = await setup(t);
  const casa = roomOf("casa");
  const first = await files.upload(casa, "ana", { name: "a.pdf", bytes: PDF });
  for (let at = 1; at < PERSON_PENDING_MAX; at += 1)
    await files.upload(casa, "ana", { name: `a${at}.pdf`, bytes: PDF });
  await assert.rejects(files.upload(casa, "ana", { name: "more.pdf", bytes: PDF }), { code: "too-many" });
  await files.upload(casa, "bia", { name: "hers.pdf", bytes: PDF }); // theirs is their own count
  advance(25 * 3_600_000);
  await files.upload(casa, "ana", { name: "later.pdf", bytes: PDF }); // a day later the old ones are gone
  assert.equal(await files.serve(casa, ana, first.id), null);
  assert.equal((await readdir(path.join(dir, "casa"))).filter((name) => name.endsWith(".bin")).length, 1);
});

test("a T3 that can't take the file is told to the person, and nothing is kept", async (t) => {
  const { dir, files, fake } = await setup(t);
  fake.t3.upload = async () => {
    throw new Error("T3 /home/nitoba/.t3 is away");
  };
  await assert.rejects(files.upload(roomOf("casa"), "ana", { name: "a.pdf", bytes: PDF }), (error: FileRefusal) => {
    assert.deepEqual([error.code, error.status], ["t3-failed", 502]);
    assert.ok(!error.message.includes("/home"), "T3's own words are not the person's");
    return true;
  });
  assert.deepEqual(
    (await readdir(dir)).filter((name) => name !== ".usage.json"),
    [],
    "no room folder: only the day's count",
  );
});

test("through the routes: a file in, a file out, with headers that keep it from being a page", async (t) => {
  const { files } = await setup(t);
  const casa = roomOf("casa");
  const viewers = new Map<string, typeof ana>([
    ["ana", ana],
    ["bia", bia],
  ]);
  const routes = createRoomFilesRoutes({
    rooms: { get: async (id) => (id === "casa" ? casa : null) },
    files,
    viewerOf: async (req) => (viewers.get(String(req.headers["x-person"])) as never) ?? null,
    send: (res, status, body) => {
      res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify(body));
    },
    checkOrigin: (req) => req.headers.origin === undefined || req.headers.origin === "http://app",
  });
  const server = http.createServer(async (req, res) => {
    if (!(await routes.handle(req, res, new URL(req.url!, "http://x")))) {
      res.writeHead(404);
      res.end("not routed");
    }
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => void server.close());
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const call = (route: string, init: RequestInit & { person?: string } = {}) =>
    fetch(base + route, { ...init, headers: { "x-person": init.person ?? "ana", ...init.headers } });

  assert.equal(
    (await call("/api/rooms/casa/files?name=a.png", { method: "POST", body: PNG, person: "nobody" })).status,
    401,
  );
  assert.equal(
    (await call("/api/rooms/casa/files?name=a.png", { method: "POST", body: PNG, headers: { origin: "http://evil" } }))
      .status,
    403,
  );
  assert.equal((await call("/api/rooms/obra/files?name=a.png", { method: "POST", body: PNG })).status, 404);
  const big = await call("/api/rooms/casa/files?name=a.pdf", {
    method: "POST",
    body: Buffer.alloc(PERSON_FILE_MAX_BYTES + 10, 0x25),
    headers: { "content-type": "application/pdf" },
  }).catch(() => null);
  assert.ok(big === null || big.status === 413, "a body past the limit is not read");
  const bad = await call("/api/rooms/casa/files?name=a.png", { method: "POST", body: "<html>" });
  assert.deepEqual([bad.status, (await bad.json()).code], [415, "not-what-it-says"]);
  const sent = await call("/api/rooms/casa/files?name=a.png", {
    method: "POST",
    body: PNG,
    headers: { "content-type": "image/png" },
  });
  assert.equal(sent.status, 201);
  const { file } = await sent.json();
  assert.deepEqual(Object.keys(file).toSorted(), ["id", "mimeType", "name", "sizeBytes", "type", "url"]);
  assert.equal((await call(file.url, { person: "bia" })).status, 404, "unsent: the uploader's only");
  const mine = await call(file.url);
  assert.equal(mine.status, 200);
  assert.deepEqual(
    [
      mine.headers.get("content-type"),
      mine.headers.get("x-content-type-options"),
      mine.headers.get("cache-control"),
      mine.headers.get("content-security-policy"),
    ],
    ["image/png", "nosniff", "private, no-store", "default-src 'none'; sandbox"],
  );
  assert.match(mine.headers.get("content-disposition")!, /^inline; filename="a\.png"/);
  assert.deepEqual(Buffer.from(await mine.arrayBuffer()), PNG);
  await files.claim("casa", "ana", [file.id]);
  assert.equal((await call(file.url, { person: "bia" })).status, 200);
  const pdf = await (await call("/api/rooms/casa/files?name=r.pdf", { method: "POST", body: PDF })).json();
  await files.claim("casa", "ana", [pdf.file.id]);
  assert.match((await call(pdf.file.url, { person: "bia" })).headers.get("content-disposition")!, /^attachment;/);
  assert.equal((await call(`/api/rooms/casa/files/${"0".repeat(32)}`)).status, 404);
  assert.equal((await call("/api/rooms/casa/files/notakey")).status, 404, "not a key: not this route's");
  assert.equal((await call(file.url, { method: "DELETE" })).status, 405);
});

test("two messages at once naming the same file: one takes it", async (t) => {
  const { files } = await setup(t);
  const view = await files.upload(roomOf("casa"), "ana", { name: "a.pdf", bytes: PDF });
  const outcomes = await Promise.allSettled(Array.from({ length: 8 }, () => files.claim("casa", "ana", [view.id])));
  assert.equal(outcomes.filter((one) => one.status === "fulfilled").length, 1);
  assert.ok(
    outcomes
      .filter((one) => one.status === "rejected")
      .every((one) => (one.reason as FileRefusal).code === "unknown-file"),
  );
});

/** A T3 that holds every upload until `open()`: uploads at once really are at once. */
function slowUploads(fake: ReturnType<typeof fakeT3>) {
  const first = fake.t3.upload;
  let opened!: () => void;
  const gate = new Promise<void>((resolve) => (opened = resolve));
  let started = 0;
  fake.t3.upload = async (file, room) => {
    started += 1;
    await gate;
    return first(file, room);
  };
  return { open: () => opened(), started: () => started };
}

test("uploads at once are checked one after another: the room's and the person's limits hold", async (t) => {
  const { files, fake } = await setup(t);
  const casa = roomOf("casa");
  for (let at = 0; at < PERSON_PENDING_MAX - 1; at += 1)
    await files.upload(casa, "ana", { name: `a${at}.pdf`, bytes: PDF });
  const slow = slowUploads(fake);
  const all = Array.from({ length: 6 }, (_, at) =>
    files.upload(casa, "ana", { name: `b${at}.pdf`, bytes: PDF }).then(
      () => "taken",
      (error: FileRefusal) => error.code,
    ),
  );
  await new Promise((resolve) => setTimeout(resolve, 50));
  slow.open();
  assert.deepEqual(
    (await Promise.all(all)).toSorted(),
    ["taken", "too-many", "too-many", "too-many", "too-many", "too-many"],
    "one place was left, and one took it",
  );
  assert.equal(slow.started(), 1, "the others never reached T3");
});

test("an upload that ends while another is being checked is counted once: never missed between the folder and the ones on their way", async (t) => {
  // Each round: one place left, and several uploads that reach T3 at once, ending while the next ones read the folder.
  for (let round = 0; round < 15; round += 1) {
    const { files } = await setup(t);
    const casa = roomOf("casa");
    for (let at = 0; at < PERSON_PENDING_MAX - 1; at += 1)
      await files.upload(casa, "ana", { name: `a${at}.pdf`, bytes: PDF });
    const all = await Promise.all(
      Array.from({ length: 6 }, (_, at) =>
        files.upload(casa, "ana", { name: `b${at}.pdf`, bytes: PDF }).then(
          () => "taken",
          (error: FileRefusal) => error.code,
        ),
      ),
    );
    assert.deepEqual(
      all.toSorted(),
      ["taken", "too-many", "too-many", "too-many", "too-many", "too-many"],
      `round ${round}`,
    );
  }
});

test("a day's bytes per person and per room are counted across the sweep and a restart, and come back the next day", async (t) => {
  const dir = await mkdtemp(path.join(process.env.TMPDIR ?? "/var/tmp", "room-files-day-"));
  t.after(() => rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 25 }));
  const clock = Date.UTC(2026, 11, 18, 0, 30);
  const dayBytes = { person: PDF.length * 3, room: PDF.length * 5 };
  const one = await setup(t, { dir, clock, dayBytes });
  const casa = roomOf("casa");
  const sent = [];
  for (let at = 0; at < 3; at += 1) sent.push(await one.files.upload(casa, "ana", { name: `a${at}.pdf`, bytes: PDF }));
  await assert.rejects(one.files.upload(casa, "ana", { name: "more.pdf", bytes: PDF }), {
    code: "day-limit",
    status: 429,
  });
  // What she sent is swept (it was sent an hour ago): the day's count is not.
  for (const file of sent) await one.files.claim("casa", "ana", [file.id]);
  one.advance(2 * 3_600_000);
  await assert.rejects(one.files.upload(casa, "ana", { name: "more.pdf", bytes: PDF }), { code: "day-limit" });
  // A restart reads the day's count back.
  const two = await setup(t, { dir, clock: clock + 3 * 3_600_000, dayBytes });
  await assert.rejects(two.files.upload(casa, "ana", { name: "more.pdf", bytes: PDF }), { code: "day-limit" });
  await assert.rejects(two.files.upload(roomOf("obra"), "ana", { name: "x.pdf", bytes: PDF }), { code: "day-limit" });
  // The room has its own count: two more from Bia fill it.
  await two.files.upload(casa, "bia", { name: "b1.pdf", bytes: PDF });
  await two.files.upload(casa, "bia", { name: "b2.pdf", bytes: PDF });
  await assert.rejects(two.files.upload(casa, "bia", { name: "b3.pdf", bytes: PDF }), { code: "room-full" });
  // A file T3 didn't take doesn't count.
  two.fake.t3.upload = async () => {
    throw new Error("away");
  };
  await assert.rejects(two.files.upload(roomOf("obra"), "bia", { name: "x.pdf", bytes: PDF }), { code: "t3-failed" });
  two.fake.t3.upload = fakeT3().t3.upload;
  await two.files.upload(roomOf("obra"), "bia", { name: "x.pdf", bytes: PDF });
  // The next day starts over.
  two.advance(24 * 3_600_000);
  await two.files.upload(casa, "ana", { name: "tomorrow.pdf", bytes: PDF });
});

test("through the routes: a person sends at most two files at once", async (t) => {
  const { files, fake } = await setup(t);
  const casa = roomOf("casa");
  const routes = createRoomFilesRoutes({
    rooms: { get: async (id) => (id === "casa" ? casa : null) },
    files,
    viewerOf: async (req) => ({ personId: String(req.headers["x-person"]), name: "x", serverOwner: false }),
    send: (res, status, body) => {
      res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify(body));
    },
    checkOrigin: () => true,
  });
  const server = http.createServer(
    async (req, res) => void (await routes.handle(req, res, new URL(req.url!, "http://x"))),
  );
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => void server.close());
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const slow = slowUploads(fake);
  const post = (person: string, at: number) =>
    fetch(`${base}/api/rooms/casa/files?name=f${at}.pdf`, {
      method: "POST",
      body: PDF,
      headers: { "x-person": person },
    });
  const held = [post("ana", 1), post("ana", 2)];
  while (slow.started() < 2) await new Promise((resolve) => setTimeout(resolve, 5));
  const third = await post("ana", 3);
  assert.deepEqual([third.status, (await third.json()).code], [429, "busy"]);
  const other = post("bia", 4); // someone else's own count
  while (slow.started() < 3) await new Promise((resolve) => setTimeout(resolve, 5));
  slow.open();
  assert.deepEqual(
    (await Promise.all([...held, other])).map((res) => res.status),
    [201, 201, 201],
  );
  assert.equal((await post("ana", 5)).status, 201, "done ones free their place");
});
