// (beta) The files of a room's project folder that a reply names: which open, for whom, and as what.
import assert from "node:assert/strict";
import { linkSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage } from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { takesTicket } from "../shared/page-ticket.mts";
import type { RoomFolderFile } from "../shared/room-folder.mts";
import { createRoomFolderFiles, isKept, rangeOf } from "./room-folder-files.mts";
import type { Room } from "./rooms.mts";
import { testDir } from "./testdirs.mts";

async function setup(t: TestContext) {
  const root = testDir("room-folder-files-");
  const folder = path.join(root, "video");
  mkdirSync(path.join(folder, "cenas", ".git"), { recursive: true });
  const write = (name: string, content: string | Buffer) => {
    mkdirSync(path.dirname(path.join(folder, name)), { recursive: true });
    writeFileSync(path.join(folder, name), content);
  };
  const facts = { usable: true, now: 1_000 };
  const files = createRoomFolderFiles({
    rooms: { get: async (id) => (id === "room" || id === "other" ? ({ id } as Room) : null) },
    folderOf: async () => (facts.usable ? folder : null),
    mine: (req: IncomingMessage) => req.headers["x-owner"] !== "no",
    mask: {
      mask: (text: string) => text.replaceAll("hunter2", "••••"),
      maskBody: (body: Buffer) => body,
      pendingStart: (text: string) => text.length,
    } as never,
    send: (res, status, body, headers) => void res.writeHead(status, headers).end(JSON.stringify(body)),
    now: () => facts.now,
  });
  const server = createServer(async (req, res) => {
    if (!(await files.handle(req, res, new URL(req.url!, "http://x")))) res.writeHead(501).end();
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  t.after(() => {
    server.close();
    rmSync(root, { recursive: true, force: true, maxRetries: 10 });
  });
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const get = (at: string, headers: Record<string, string> = {}, method = "GET") =>
    fetch(base + at, { headers, method });
  const named = async (...paths: string[]) =>
    (
      (await (
        await get(`/api/rooms/room/folder/files?${new URLSearchParams(paths.map((one) => ["path", one]))}`)
      ).json()) as { files: RoomFolderFile[] }
    ).files;
  return { root, folder, write, facts, get, named };
}

test("only what is in the folder, seen and of a kind the app shows, is a file to open", async (t) => {
  const s = await setup(t);
  for (const name of [
    "roteiro.md",
    "cenas/final.mp4",
    ".env",
    ".claude/settings.json",
    "cenas/.git/config.txt",
    "client_secret_1.json",
    "senhas.md",
    "chave.pem",
    "pagina.html",
    "instala.exe",
    "o-segredo-dos-tokens.md",
  ])
    s.write(name, "x");
  writeFileSync(path.join(s.root, "fora.md"), "fora");
  symlinkSync(path.join(s.root, "fora.md"), path.join(s.folder, "atalho.md"));
  symlinkSync(s.root, path.join(s.folder, "pasta"));
  symlinkSync(path.join(s.folder, ".env"), path.join(s.folder, "ambiente.txt"));
  symlinkSync(path.join(s.folder, "roteiro.md"), path.join(s.folder, "copia.md"));
  linkSync(path.join(s.root, "fora.md"), path.join(s.folder, "duro.md"));
  const paths = async (...asked: string[]) => (await s.named(...asked)).map((file) => [file.path, file.kind]);

  assert.deepEqual(await paths("roteiro.md", "./cenas/final.mp4", "nada.md"), [
    ["roteiro.md", "text"],
    ["cenas/final.mp4", "video"],
  ]);
  assert.deepEqual(await paths(path.join(s.folder, "roteiro.md")), [["roteiro.md", "text"]], "a whole path too");
  assert.deepEqual(await paths("copia.md"), [["roteiro.md", "text"]], "a link that stays inside is the file it is");
  assert.deepEqual(await paths("o-segredo-dos-tokens.md"), [["o-segredo-dos-tokens.md", "text"]]);
  assert.deepEqual(
    await paths("../fora.md", path.join(s.root, "fora.md"), "atalho.md", "pasta/fora.md", "duro.md"),
    [],
  );
  assert.deepEqual(await paths(".env", ".claude/settings.json", "cenas/.git/config.txt", "ambiente.txt"), []);
  assert.deepEqual(await paths("client_secret_1.json", "senhas.md", "chave.pem"), []);
  assert.deepEqual(await paths("pagina.html", "instala.exe", "cenas", "a\0.md"), []);
  assert.equal(isKept("node_modules/x/tokens.json"), true);
});

test("a file opens only at the address it was given, for an hour, while the room has its folder, and only for the owner", async (t) => {
  const s = await setup(t);
  s.write("roteiro.md", "olá");
  s.write("outro.md", "outro");
  const [file] = await s.named("roteiro.md");
  assert.equal(takesTicket(new URL(file!.url, "http://x").pathname), true, "a picture's address may carry the ticket");
  assert.equal(await (await s.get(file!.url)).text(), "olá");
  assert.equal((await s.get(file!.url.replace("roteiro", "outro"))).status, 403);
  assert.equal((await s.get(file!.url.replace("/room/", "/other/"))).status, 403);
  assert.equal((await s.get(file!.url.replace(/sign=.*/, "sign="))).status, 403);
  assert.equal((await s.get(file!.url, { "x-owner": "no" })).status, 403);
  assert.equal((await s.get("/api/rooms/room/folder/files?path=roteiro.md", { "x-owner": "no" })).status, 403);
  assert.equal((await s.get("/api/rooms/none/folder/files?path=roteiro.md")).status, 404);
  assert.equal((await s.get(file!.url, {}, "POST")).status, 405);
  s.facts.usable = false;
  assert.equal((await s.get(file!.url)).status, 404, "isolation on, somebody else in the room, the switch off");
  s.facts.usable = true;
  rmSync(path.join(s.folder, "roteiro.md"));
  symlinkSync(path.join(s.root, ".."), path.join(s.folder, "roteiro.md"));
  assert.equal((await s.get(file!.url)).status, 404, "what is there now is looked at again");
  s.facts.now += 3600_001;
  assert.equal((await s.get(file!.url.replace("roteiro", "outro"))).status, 403);
});

test("nothing it answers can run in the app, and a text is shown with its secrets masked", async (t) => {
  const s = await setup(t);
  s.write("desenho.svg", "<svg xmlns='http://www.w3.org/2000/svg'><script>alert(1)</script></svg>");
  s.write("notas.md", "a senha é hunter2\n");
  s.write("codigo.js", "alert(1)");
  const files = await s.named("desenho.svg", "notas.md", "codigo.js");
  for (const file of files) {
    const { headers } = await s.get(file.url);
    assert.match(headers.get("content-security-policy")!, /default-src 'none'.*; sandbox$/);
    assert.equal(headers.get("x-content-type-options"), "nosniff");
    assert.equal(headers.get("cache-control"), "private, no-store");
    assert.match(headers.get("content-type")!, file.kind === "text" ? /^text\/plain/ : /^image\/svg/);
  }
  const shown = await s.get(files[1]!.url, { "x-kinbot-preview": "text" });
  assert.equal(await shown.text(), "a senha é ••••\n");
  assert.match(shown.headers.get("content-type")!, /^text\/plain/);
});

test("a video is read by pieces, so a phone can move along it", async (t) => {
  const s = await setup(t);
  s.write("final.mp4", Buffer.from("0123456789"));
  const [file] = await s.named("final.mp4");
  const piece = async (range: string, more: Record<string, string> = {}) => {
    const res = await s.get(file!.url, { range, ...more });
    return [res.status, res.headers.get("content-range"), await res.text()];
  };
  assert.deepEqual(await piece("bytes=0-1"), [206, "bytes 0-1/10", "01"]);
  assert.deepEqual(await piece("bytes=7-"), [206, "bytes 7-9/10", "789"]);
  assert.deepEqual(await piece("bytes=-2"), [206, "bytes 8-9/10", "89"]);
  assert.deepEqual(await piece("bytes=20-"), [416, "bytes */10", ""]);
  const whole = await s.get(file!.url);
  assert.deepEqual(
    [whole.status, whole.headers.get("accept-ranges"), await whole.text()],
    [200, "bytes", "0123456789"],
  );
  const etag = whole.headers.get("etag")!;
  assert.equal((await piece("bytes=0-1", { "if-range": etag }))[0], 206);
  assert.equal((await piece("bytes=0-1", { "if-range": '"old"' }))[0], 200, "it changed: all of the new one");
  assert.deepEqual(rangeOf("bytes=-0", 10), null);
  assert.equal(rangeOf(undefined, 0)!.end, -1);
});
