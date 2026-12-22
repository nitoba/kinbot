// (organizations stage 2.5, 2.6, 2.7) A person reads a room's whole conversation without T3: the real gateway, the fake T3 and two bots
// that answer. The owner talks in a room; a member and a visitor (who were given it) read the bots' replies, hear them live and fetch
// the room's files; a person who wasn't given a room hears and reads nothing of it; the owner's own view stays what it was.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { once } from "node:events";
import http from "node:http";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { ANA, browser } from "../server/account-testkit.mts";
import type { RoomLiveEvent } from "../shared/room-people.mts";
import { createFixture } from "./fixture.mts";

const cli = fileURLToPath(new URL("../server/cli.mts", import.meta.url));
const CARLA = { name: "Carla", email: "carla@example.com", password: "carla has a password" };
const DANI = { name: "Dani", email: "dani@example.com", password: "dani has a password" };
const EVA = { name: "Eva", email: "eva@example.com", password: "eva has a password" };
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(40, 7)]);

type Page = ReturnType<typeof browser>;
const until = async (check: () => boolean | Promise<boolean>, label: string, ms = 20_000) => {
  for (let waited = 0; waited < ms; waited += 50) {
    if (await check()) return;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  assert.fail(`timed out waiting for ${label}`);
};

/** The live channel of a page: what it has heard so far, and a promise that settles when the server ends it. */
async function listen(base: string, page: Page) {
  const heard: RoomLiveEvent[] = [];
  const req = http.get(`${base}/api/room-live`, {
    headers: { cookie: page.cookie(), ...(page.key() ? { "x-kinbot-key": page.key()! } : {}) },
  });
  const [res] = (await once(req, "response")) as [http.IncomingMessage];
  let buffer = "";
  res.on("data", (chunk) => {
    buffer += chunk;
    for (let at = buffer.indexOf("\n\n"); at >= 0; at = buffer.indexOf("\n\n")) {
      const data = /^data: (.*)$/m.exec(buffer.slice(0, at));
      buffer = buffer.slice(at + 2);
      if (data) heard.push(JSON.parse(data[1]!) as RoomLiveEvent);
    }
  });
  const ended = new Promise<void>((resolve) => {
    res.once("close", resolve);
    res.once("end", resolve);
    req.once("error", () => resolve());
  });
  return { status: res.statusCode, heard, ended, close: () => req.destroy() };
}

test(
  "a member and a visitor read a room's replies, hear them live and fetch its files; the room they weren't given stays unheard",
  { timeout: 120_000 },
  async () => {
    process.env.FIXTURE_ACCOUNT = "setup";
    const fixture = await createFixture({ scenario: "rooms" });
    delete process.env.FIXTURE_ACCOUNT;
    const live: ReturnType<typeof listen> extends Promise<infer L> ? L[] : never = [];
    try {
      const env = {
        PATH: process.env.PATH!,
        HOME: path.join(fixture.root, "home"),
        USERPROFILE: path.join(fixture.root, "home"), // os.homedir() on Windows
        BOTS_ROOT: path.join(fixture.root, "bots"),
        PORT: new URL(fixture.url).port,
        TMPDIR: process.env.TMPDIR ?? "/var/tmp",
      };
      const link = spawnSync(process.execPath, [cli, "setup-link"], { env, encoding: "utf8" });
      assert.equal(link.status, 0, link.stderr);
      const owner = browser(fixture.url);
      assert.equal(
        (
          await owner.post("/api/account", {
            ...ANA,
            token: new URL(link.stdout.trim().split("\n")[0]!).hash.split("=")[1],
          })
        ).status,
        201,
      );
      const org = (await owner.get("/api/organizations")).body.organizations[0].id as string;

      const made = async (name: string) => {
        const created = await owner.post("/api/rooms", { name, members: ["alpha", "beta"] });
        assert.equal(created.status, 201, JSON.stringify(created.body));
        return created.body.room.id as string;
      };
      const casa = await made("casa");
      const obra = await made("obra");
      const join = async (role: string, rooms: string[], who: typeof CARLA) => {
        const invite = await owner.post(`/api/organizations/${org}/invites`, {
          role,
          rooms,
          validityMs: 3_600_000,
          uses: 1,
        });
        assert.equal(invite.status, 201, JSON.stringify(invite.body));
        const secret = (invite.body.link as string).split("#invite=")[1]!;
        assert.equal(
          (await browser(fixture.url).post("/api/invites/accept", { secret, ...who, password2: who.password })).status,
          201,
        );
        const page = browser(fixture.url);
        assert.equal(
          (await page.post("/api/account/sign-in", { email: who.email, password: who.password })).status,
          200,
        );
        return page;
      };
      const carla = await join("member", [casa], CARLA);
      const dani = await join("visitor", [casa], DANI);
      const eva = await join("member", [obra], EVA); // a member of the organization, in the other room only

      // The owner talks; the bots answer in their threads, which a person never reaches.
      const sent = await owner.post(`/api/rooms/${casa}/messages`, { text: "@Alpha say hello" });
      assert.equal(sent.status, 202, JSON.stringify(sent.body));
      await until(
        async () => (await owner.get(`/api/rooms/${casa}`)).body.room.turns[0]?.status === "done",
        "the turn",
      );
      const asOwner = (await owner.get(`/api/rooms/${casa}`)).body.room;
      assert.ok(asOwner.members[0].threadId, "the owner's view is what it was: the member threads");
      assert.equal(asOwner.turns[0].replies, undefined, "…and has no replies of its own");
      assert.ok(typeof asOwner.guidance === "string" && asOwner.settings.maxWaves);

      for (const [who, page] of [
        ["member", carla],
        ["visitor", dani],
      ] as const) {
        const read = await page.get(`/api/rooms/${casa}`);
        assert.equal(read.status, 200, who);
        const room = read.body.room;
        const [turn] = room.turns;
        assert.equal(turn.text, "@Alpha say hello");
        assert.equal(turn.replies.length, 1, who);
        const [reply] = turn.replies;
        assert.deepEqual([reply.slug, reply.name, reply.status], ["alpha", "Alpha", "done"]);
        assert.ok(reply.text.length > 0 && reply.at && reply.files.length === 0);
        // Nothing of T3 or the owner's side: no thread, run or message id, no framed prompt, no guidance, model or limits.
        const whole = JSON.stringify(read.body);
        for (const secret of [
          asOwner.members[0].threadId,
          asOwner.members[1].threadId,
          "threadId",
          "runId",
          "messageId",
          "guidance",
          "maxWaves",
          "runtimeMode",
          "The user's message",
          "You are in a room",
        ])
          assert.ok(!whole.includes(secret), `${who} was not told ${secret}`);
        assert.deepEqual(Object.keys(room).toSorted(), [
          "createdAt",
          "description",
          "formerMembers",
          "id",
          "members",
          "name",
          "pinned",
          "section",
          "settings",
          "turns",
        ]);
        const listed = (await page.get("/api/rooms")).body.rooms;
        assert.deepEqual(
          listed.map((one: { id: string }) => one.id),
          [casa],
          who,
        );
        assert.ok(!JSON.stringify(listed).includes("thread"), `${who}'s list names no thread`);
      }
      // A room they weren't given, and the one of a person who was given only that one, are not there for them.
      for (const [page, room] of [
        [carla, obra],
        [dani, obra],
        [eva, casa],
      ] as const) {
        assert.equal((await page.get(`/api/rooms/${room}`)).status, 404);
        assert.equal((await page.get(`/api/rooms/${room}/files/${"0".repeat(32)}`)).status, 404);
      }

      // Live: the member and the visitor hear casa; Eva hears obra and never casa; each hears only its own.
      const heard = {
        carla: await listen(fixture.url, carla),
        dani: await listen(fixture.url, dani),
        eva: await listen(fixture.url, eva),
      };
      live.push(...Object.values(heard));
      assert.deepEqual(
        Object.values(heard).map((stream) => stream.status),
        [200, 200, 200],
      );
      await until(() => Object.values(heard).every((stream) => stream.heard.length > 0), "hello");
      assert.deepEqual(heard.carla.heard[0], { type: "hello", rooms: [casa] });
      assert.deepEqual(heard.eva.heard[0], { type: "hello", rooms: [obra] });
      assert.equal((await owner.post(`/api/rooms/${casa}/messages`, { text: "@Beta and you?" })).status, 202);
      await until(
        () =>
          heard.carla.heard.some(
            (event) =>
              event.type === "reply" &&
              event.reply.slug === "beta" &&
              event.reply.status === "done" &&
              (event.reply.text?.length ?? 0) > 0,
          ),
        "Beta's answer, live",
      );
      const types = (stream: typeof heard.carla) => stream.heard.map((event) => event.type);
      assert.ok(
        types(heard.carla).includes("turn") && types(heard.dani).includes("reply"),
        "a member and a visitor hear alike",
      );
      assert.deepEqual(
        heard.eva.heard.filter((event) => event.type !== "hello"),
        [],
        "a person with other rooms hears nothing of casa",
      );
      for (const event of heard.carla.heard) assert.ok(!("roomId" in event) || event.roomId === casa);
      assert.ok(!JSON.stringify(heard.carla.heard).includes(asOwner.members[0].threadId));

      // Files: a member puts one in; the bots' copy is T3's, the room's copy is the gateway's; the visitor reads it, can't send one.
      const upload = (page: Page, room: string, name: string, bytes: Buffer, type = "image/png") =>
        fetch(`${fixture.url}/api/rooms/${room}/files?name=${encodeURIComponent(name)}`, {
          method: "POST",
          headers: {
            cookie: page.cookie(),
            origin: fixture.url,
            "content-type": type,
            ...(page.key() ? { "x-kinbot-key": page.key()! } : {}),
          },
          body: new Uint8Array(bytes),
        });
      assert.equal((await upload(dani, casa, "a.png", PNG)).status, 404, "a visitor reads; a file in is talking");
      assert.equal((await upload(carla, obra, "a.png", PNG)).status, 404, "a room they weren't given");
      assert.equal((await upload(carla, casa, "a.png", Buffer.from("<script>"))).status, 415);
      const stored = await upload(carla, casa, "photo.png", PNG);
      assert.equal(
        stored.status,
        201,
        fixture.logs
          .split("\n")
          .filter((line) => /room-files/.test(line))
          .join("\n"),
      );
      const { file } = await stored.json();
      const download = (page: Page, address: string) =>
        fetch(fixture.url + address, {
          headers: { cookie: page.cookie(), ...(page.key() ? { "x-kinbot-key": page.key()! } : {}) },
        });
      assert.equal((await download(dani, file.url)).status, 404, "nobody sent it yet: the uploader's alone");
      const posted = await carla.post(`/api/rooms/${casa}/messages`, {
        text: "my photo",
        attachments: [{ id: file.id, name: "FORGED.exe", mimeType: "text/html", sizeBytes: 1 }],
      });
      assert.equal(posted.status, 202, JSON.stringify(posted.body));
      assert.deepEqual(
        posted.body.turn.attachments.map((a: { name: string; mimeType: string }) => [a.name, a.mimeType]),
        [["photo.png", "image/png"]],
        "what the gateway kept, not what the body said",
      );
      assert.equal(posted.body.turn.author.name, "Carla");
      assert.ok(!JSON.stringify(posted.body).includes("threadId"));
      const sentFile = await download(dani, file.url);
      assert.equal(sentFile.status, 200);
      assert.deepEqual(Buffer.from(await sentFile.arrayBuffer()), PNG);
      assert.equal(sentFile.headers.get("x-content-type-options"), "nosniff");
      assert.equal((await download(eva, file.url)).status, 404, "another room's file");
      assert.equal(
        (await carla.post(`/api/rooms/${casa}/messages`, { text: "again", attachments: [{ id: file.id }] })).status,
        404,
        "a file goes in one message",
      );
      assert.equal(
        (
          await carla.post(`/api/rooms/${casa}/messages`, {
            text: "x",
            attachments: [
              {
                id: "pending-00000000-0000-0000-0000-000000000000",
                name: "x.pdf",
                mimeType: "application/pdf",
                sizeBytes: 3,
              },
            ],
          })
        ).status,
        404,
        "T3's ids aren't a person's to name",
      );
      // The turn lists its file under the room's key, for everyone who reads the room.
      await until(
        async () => (await dani.get(`/api/rooms/${casa}`)).body.room.turns.some((turn: any) => turn.attachments.length),
        "the file on the turn",
      );
      const onTurn = (await dani.get(`/api/rooms/${casa}`)).body.room.turns.find((turn: any) => turn.attachments.length)
        .attachments[0];
      assert.deepEqual([onTurn.name, onTurn.url.startsWith(`/api/rooms/${casa}/files/`)], ["photo.png", true]);
      assert.equal((await download(dani, onTurn.url)).status, 200);

      // Taking the member out ends what they had open, at once; the visitor's channel goes on.
      const carlaId = (await owner.get(`/api/organizations/${org}/people`)).body.people.find(
        (one: { name: string }) => one.name === "Carla",
      ).id;
      assert.equal((await owner.delete(`/api/organizations/${org}/people/${carlaId}`)).status, 200);
      await Promise.race([
        heard.carla.ended,
        new Promise((_, no) => setTimeout(() => no(new Error("Carla's channel stayed open")), 5_000)),
      ]);
      assert.equal((await carla.get(`/api/rooms/${casa}`)).status, 401);
      assert.equal((await download(carla, onTurn.url)).status, 401);
      assert.equal(heard.dani.heard.at(-1)?.type !== "end", true);
    } finally {
      for (const stream of live) stream.close();
      await fixture.close();
    }
  },
);
