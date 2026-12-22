// (organizations stage 3, front 1) Private chats on the real gateway and the fake T3: a member talks alone with a bot of their room, the
// bot answers, and nobody else gets in: not another member, not the admin, not the server's owner through a person's route. What the
// gateway can't share (a bot that isn't isolated here) is not offered at all.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { once } from "node:events";
import http from "node:http";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { ANA, browser } from "../server/account-testkit.mts";
import { createFixture } from "./fixture.mts";

const cli = fileURLToPath(new URL("../server/cli.mts", import.meta.url));
const CARLA = { name: "Carla", email: "carla@example.com", password: "carla has a password" };
const DANI = { name: "Dani", email: "dani@example.com", password: "dani has a password" };
const EVA = { name: "Eva", email: "eva@example.com", password: "eva has a password" };
const ADA = { name: "Ada", email: "ada@example.com", password: "ada has a password" };

type Page = ReturnType<typeof browser>;
const until = async (check: () => boolean | Promise<boolean>, label: string, ms = 20_000) => {
  for (let waited = 0; waited < ms; waited += 50) {
    if (await check()) return;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  assert.fail(`timed out waiting for ${label}`);
};

/** The private live channel of a page: what it has heard, and how to let go of it. */
async function listen(base: string, page: Page) {
  const heard: { type: string; roomId?: string }[] = [];
  const req = http.get(`${base}/api/dm-live`, {
    headers: { cookie: page.cookie(), ...(page.key() ? { "x-kinbot-key": page.key()! } : {}) },
  });
  const [res] = (await once(req, "response")) as [http.IncomingMessage];
  let buffer = "";
  res.on("data", (chunk) => {
    buffer += chunk;
    for (let at = buffer.indexOf("\n\n"); at >= 0; at = buffer.indexOf("\n\n")) {
      const data = /^data: (.*)$/m.exec(buffer.slice(0, at));
      buffer = buffer.slice(at + 2);
      if (data) heard.push(JSON.parse(data[1]!));
    }
  });
  return { status: res.statusCode, heard, close: () => req.destroy() };
}

test(
  "a member talks alone with a bot of their room; nobody else reaches it, and a bot that can't be shared is not offered",
  { timeout: 120_000 },
  async () => {
    process.env.FIXTURE_ACCOUNT = "setup";
    const fixture = await createFixture({ scenario: "rooms" });
    delete process.env.FIXTURE_ACCOUNT;
    const streams: { close: () => void }[] = [];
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
      const eva = await join("member", [obra], EVA);
      const dani = await join("visitor", [casa], DANI);
      const ada = await join("admin", [], ADA);

      // The organization's own people see the list of what they may talk to alone: only their rooms' bots, only shareable ones.
      const listOf = async (page: Page) => (await page.get("/api/dm")).body;
      assert.equal((await dani.get("/api/dm")).status, 404, "a visitor has no private chats at all");
      assert.equal((await owner.get("/api/dm")).status, 200);
      assert.deepEqual((await owner.get("/api/dm")).body.organizations, [], "the server's owner has none in the app");
      const mine = (await listOf(carla)).organizations;
      const shared = (mine[0]?.bots ?? []).map((bot: { slug: string }) => bot.slug);
      const evas = ((await listOf(eva)).organizations[0]?.bots ?? []).map((bot: { slug: string }) => bot.slug);
      // The fixture's bots are the same two in both rooms: whatever the gateway can share, each member is offered the same.
      assert.deepEqual(evas, shared);
      // The fixture's bots aren't isolated (no sandbox here), so none can be shared with people: nothing is offered, and a chat with one
      // is not found (the conversation itself is tested with a scripted T3: server/dm-routes.test.mts).
      assert.deepEqual(shared, [], "a bot that can't be shared is not offered");
      const refused = await carla.post(`/api/dm?org=${org}`, { slug: "alpha", title: "x" });
      assert.ok([404, 409].includes(refused.status), JSON.stringify(refused.body));
      assert.equal(
        (await owner.post(`/api/dm?org=${org}`, { slug: "alpha", title: "x" })).status,
        404,
        "not through a person's route",
      );

      // Nothing is a chat of theirs: every route of a chat says it isn't there, to everyone, whatever the role.
      const ghost = "dm_0123456789";
      for (const [who, page] of [
        ["carla", carla],
        ["ada", ada],
        ["dani", dani],
        ["the server owner", owner],
      ] as const)
        for (const address of [
          `/api/dm/${ghost}`,
          `/api/dm/${ghost}/requests`,
          `/api/dm/${ghost}/files/${"0".repeat(32)}`,
        ])
          assert.equal((await page.get(address)).status, 404, `${who} ${address}`);
      assert.equal((await carla.post(`/api/dm/${ghost}/messages`, { text: "hi" })).status, 404);
      assert.equal(
        (await ada.post(`/api/dm-requests/${ghost}/q1/approve`, { threadId: "t" })).status,
        404,
        "an admin answers only what exists",
      );
      assert.equal(
        (await carla.post(`/api/dm-requests/${ghost}/q1/approve`, { threadId: "t" })).status,
        404,
        "a member never does",
      );

      // The live channel is each person's own, and the rooms' is untouched.
      const hear = async (page: Page) => {
        const channel = await listen(fixture.url, page);
        streams.push(channel);
        await until(() => channel.heard.length > 0, "hello");
        return channel;
      };
      assert.deepEqual((await hear(carla)).heard[0], { type: "hello", rooms: [] });
      assert.equal((await listen(fixture.url, dani)).status, 404, "a visitor has no channel");

      // The admin's switches: an admin sets them, a member can't read or set them, another organization's names change nothing.
      const rules = `/api/organizations/${org}/private-chats`;
      assert.equal((await carla.get(rules)).status, 404);
      assert.equal((await carla.put(rules, { membersApprove: { [casa]: true } })).status, 404);
      const set = await ada.put(rules, { membersApprove: { [casa]: true }, bots: { alpha: true } });
      assert.equal(set.status, 200, JSON.stringify(set.body));
      assert.deepEqual(set.body.rules.membersApprove, [casa]);
      assert.equal(set.body.rules.bots.alpha.by, "Ada");
      assert.deepEqual(set.body.rooms.map((room: { id: string }) => room.id).toSorted(), [casa, obra].toSorted());
      assert.equal((await ada.put(rules, { rooms: { nowhere: true } })).status, 404);
      // The room's own view for an admin says what is on; a member's doesn't carry it.
      assert.equal((await ada.get(`/api/rooms/${casa}`)).body.room.management.membersApprove, true);
      assert.equal((await carla.get(`/api/rooms/${casa}`)).body.room.management, undefined);
      await ada.put(rules, { membersApprove: { [casa]: false }, bots: { alpha: false } });

      // Home still answers for everyone, with nothing of a chat in it.
      for (const page of [carla, ada]) assert.equal((await page.get("/api/home")).status, 200);

      // Removing Carla ends what she had open, at once.
      const carlaId = (await owner.get(`/api/organizations/${org}/people`)).body.people.find(
        (one: { name: string }) => one.name === "Carla",
      ).id;
      assert.equal((await owner.delete(`/api/organizations/${org}/people/${carlaId}`)).status, 200);
      assert.equal((await carla.get("/api/dm")).status, 401);
    } finally {
      for (const stream of streams) stream.close();
      await fixture.close();
    }
  },
);
