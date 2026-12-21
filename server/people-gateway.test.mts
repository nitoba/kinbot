// People, roles and invites (organizations stage 2) through the real gateway and CLI, on a temp machine: the link's page
// without any sign-in, a person's session behind the gatekeeper (gate.mts, with people.mts's resolver), what it opens and
// what it doesn't. The rules are in people.test.mts.
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import http from "node:http";
import { DatabaseSync } from "node:sqlite";
import { mkdirSync, writeFileSync } from "node:fs";
import net from "node:net";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { startFakeT3 } from "../scripts/fixture-t3.mts";
import { ANA, browser } from "./account-testkit.mts";
import { appKeysDir } from "./app-keys.mts";
import { ORGANIZATIONS_DB, openOrganizationsStore } from "./organizations-store.mts";
import { testDir } from "./testdirs.mts";

const script = (name: string) => fileURLToPath(new URL(`./${name}`, import.meta.url));
const posix = { skip: process.platform === "win32" && "spawns a gateway under a POSIX home" };
const BRUNO = { name: "Bruno", email: "bruno@example.com", password: "bruno has a password" };

const room = (id: string, name: string, bot = "ghost") => ({
  id,
  name,
  description: "",
  guidance: "",
  section: null,
  pinned: false,
  createdAt: "2026-12-01T00:00:00.000Z",
  settings: { mode: "panel", defaultResponder: "lead", lead: bot, model: "inherit" },
  // A bot that isn't there: a message is kept, and nobody is asked to answer it.
  members: [
    {
      slug: bot,
      name: bot,
      threadId: null,
      status: "pending",
      model: null,
      runtimeMode: "inherit",
      lastTurnAt: null,
      addedAt: "2026-12-01T00:00:00.000Z",
    },
  ],
  formerMembers: [],
  turns: [],
});

async function machine(t: TestContext) {
  const root = testDir("people-gateway-");
  const home = path.join(root, "home");
  const kinbotHome = path.join(home, ".kinbot");
  const dist = path.join(root, "dist");
  const appDir = path.join(kinbotHome, "bots", ".botapp");
  for (const dir of [kinbotHome, dist, appDir, path.join(root, "t3")]) mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dist, "index.html"), "<!doctype html><title>app</title>");
  const t3 = await startFakeT3(path.join(root, "t3"));
  const env = {
    PATH: process.env.PATH ?? "",
    HOME: home,
    KINBOT_HOME: kinbotHome,
    CODEX_HOME: path.join(root, "codex"),
    HOST: "127.0.0.1",
    BOTS_ROOT: path.join(kinbotHome, "bots"),
    STATIC_DIR: dist,
    T3_URL: `http://127.0.0.1:${t3.port}`,
    T3_TOKEN: "fixture-only",
    BOT_MCP_TOKEN: "fixture-bots",
    T3_SECRETS_DIR: path.join(root, "secrets"),
    KINBOT_MEMORY: "off",
  };
  const running = new Set<() => Promise<void>>();
  t.after(async () => {
    for (const stop of running) await stop();
    await t3.close();
  });
  return {
    keys: appKeysDir(home, kinbotHome),
    /** The rooms the gateway reads at its start (rooms.json). */
    rooms(...rooms: Array<ReturnType<typeof room>>) {
      writeFileSync(path.join(appDir, "rooms.json"), JSON.stringify({ version: 1, rooms }));
    },
    cli(...args: string[]) {
      return spawnSync(process.execPath, [script("cli.mts"), ...args], {
        encoding: "utf8",
        env: { ...env, PORT: "4567" },
        timeout: 60_000,
        input: "typed on stdin\n",
      });
    },
    async start() {
      let log = "";
      const child = spawn(process.execPath, [script("gateway.mts")], {
        env: { ...env, PORT: "0" },
        stdio: ["ignore", "pipe", "pipe"],
      });
      for (const stream of [child.stdout, child.stderr]) stream.on("data", (chunk) => (log += chunk));
      for (let waited = 0; !/bot gateway on/.test(log); waited += 50) {
        assert.ok(waited < 20_000 && child.exitCode === null, `the gateway starts\n${log}`);
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
      const base = `http://127.0.0.1:${/bot gateway on http:\/\/[^:]+:(\d+)/.exec(log)![1]}`;
      const stop = async () => {
        running.delete(stop);
        if (child.exitCode !== null) return;
        child.kill("SIGTERM");
        await once(child, "exit");
      };
      running.add(stop);
      return { base, log: () => log, page: () => browser(base), stop };
    },
  };
}

/** The status line's code of a WebSocket upgrade to `address` (T3's socket by default). */
async function handshake(base: string, cookie: string, key: string | null, address = "/t3/ws"): Promise<string> {
  const { port, host } = new URL(base);
  const raw = net.connect(Number(port), "127.0.0.1");
  raw.write(
    `GET ${address} HTTP/1.1\r\nHost: ${host}\r\nOrigin: ${base}\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Key: ${Buffer.alloc(16, 1).toString("base64")}\r\n${cookie ? `Cookie: ${cookie}\r\n` : ""}${key ? `Sec-WebSocket-Protocol: kinbot, kinbot-key.${key}\r\n` : ""}\r\n`,
  );
  const [data] = await once(raw, "data");
  raw.destroy();
  return String(data).split(" ")[1]!;
}

/** An open event stream (`GET /api/events`) of a page, and a promise that settles when the server ends it. */
async function listen(base: string, page: { cookie(): string; key(): string | null }) {
  const req = http.get(`${base}/api/events`, {
    headers: { cookie: page.cookie(), ...(page.key() ? { "x-kinbot-key": page.key()! } : {}) },
  });
  const [res] = (await once(req, "response")) as [http.IncomingMessage];
  res.resume();
  const ended = new Promise<void>((resolve) => {
    res.once("close", resolve);
    res.once("end", resolve);
    req.once("error", () => resolve());
  });
  return { status: res.statusCode, ended, close: () => req.destroy() };
}

test(
  "a person comes by a link through the gateway, and reaches nothing the gatekeeper hasn't opened",
  posix,
  async (t) => {
    const pc = await machine(t);
    void randomBytes;
    const gateway = await pc.start();
    const owner = gateway.page();
    const setup = pc.cli("setup-link");
    assert.equal(setup.status, 0, setup.stderr);
    const made = await owner.post("/api/account", { ...ANA, token: new URL(setup.stdout.trim()).hash.split("=")[1] });
    assert.equal(made.status, 201, JSON.stringify(made.body));
    const org = (await owner.get("/api/organizations")).body.organizations[0].id as string;

    // The link: an admin's names no rooms; the owner is the one who makes it.
    const link = await owner.post(`/api/organizations/${org}/invites`, {
      role: "admin",
      rooms: [],
      validityMs: 3600_000,
      uses: 1,
    });
    assert.equal(link.status, 201, JSON.stringify(link.body));
    const secret = (link.body.link as string).split("#invite=")[1]!;
    assert.ok((link.body.link as string).startsWith(`${gateway.base}/#invite=`), link.body.link);
    // A forged Host (with a matching Origin and a forwarded https) never becomes the link's address: the secret would go there.
    const forged = await new Promise<{ status: number; body: any }>((resolve, reject) => {
      const base = new URL(gateway.base);
      const body = JSON.stringify({ role: "admin", rooms: [], validityMs: 3600_000, uses: 1 });
      const req = http.request(
        {
          host: base.hostname,
          port: base.port,
          method: "POST",
          path: `/api/organizations/${org}/invites`,
          headers: {
            host: "evil.example",
            origin: "https://evil.example",
            "x-forwarded-proto": "https",
            "content-type": "application/json",
            cookie: owner.cookie(),
            ...(owner.key() ? { "x-kinbot-key": owner.key()! } : {}),
          },
        },
        (res) => {
          let text = "";
          res.on("data", (chunk) => (text += chunk));
          res.on("end", () => resolve({ status: res.statusCode ?? 0, body: text ? JSON.parse(text) : {} }));
        },
      );
      req.on("error", reject);
      req.end(body);
    });
    assert.ok(
      forged.status !== 201 || !String(forged.body.link).includes("evil.example"),
      `a forged Host made the link ${JSON.stringify(forged.body)}`,
    );

    // Its page needs no sign-in, and learns only what it needs.
    const stranger = gateway.page();
    const info = await stranger.get("/api/invites/info", { "x-kinbot-invite": secret });
    assert.equal(info.status, 200, JSON.stringify(info.body));
    assert.deepEqual([info.body.invitedBy.name, info.body.role, info.body.usesLeft], ["Ana", "admin", 1]);
    assert.equal((await stranger.get("/api/invites/info", { "x-kinbot-invite": "nope" })).status, 404);
    assert.equal((await stranger.get("/api/bots")).status, 401);

    const bruno = gateway.page();
    const joined = await bruno.post("/api/invites/accept", { secret, ...BRUNO, password2: BRUNO.password });
    assert.equal(joined.status, 201, JSON.stringify(joined.body));
    assert.equal((await bruno.get("/api/account")).body.person.name, "Bruno");

    // Deny by default: a person's session opens none of the owner's routes, nor T3; what they can't see is not there (404).
    for (const route of [
      "/api/bots",
      "/api/settings",
      "/api/access",
      "/api/organizations",
      "/api/vault",
      "/t3/.well-known/t3/environment",
    ])
      assert.equal((await bruno.get(route)).status, 404, route);
    assert.equal(await handshake(gateway.base, bruno.cookie(), bruno.key()), "404");
    // What an admin does about people, through the person's own routes.
    const list = await bruno.get(`/api/organizations/${org}/people`);
    assert.deepEqual(
      list.body.people.map((p: any) => [p.name, p.role, p.you]),
      [
        ["Ana", "owner", false],
        ["Bruno", "admin", true],
      ],
    );
    assert.equal((await bruno.get(`/api/organizations/${org}/invites`)).status, 200);
    // (stage 3) Team usage through the real gateway: an admin reads their organization's month and their own use; the owner's own list is empty.
    const month = await bruno.get(`/api/organizations/${org}/usage`);
    assert.equal(month.status, 200, JSON.stringify(month.body));
    assert.deepEqual([month.body.orgId, month.body.org.usd, month.body.org.limitUsd], [org, 0, null]);
    const limit = await bruno.put(`/api/organizations/${org}/usage/limits`, { scope: "org", limitUsd: 25 });
    assert.deepEqual([limit.status, limit.body.org.limitUsd], [200, 25], JSON.stringify(limit.body));
    const own = await bruno.get("/api/account/usage");
    assert.equal(own.status, 200, JSON.stringify(own.body));
    assert.deepEqual(
      own.body.orgs.map((one: { orgId: string; usd: number }) => [one.orgId, one.usd]),
      [[org, 0]],
    );
    assert.equal((await owner.get("/api/account/usage")).body.orgs.length, 0);
    assert.equal((await stranger.get("/api/account/usage")).status, 401);
    assert.equal((await stranger.get(`/api/organizations/${org}/usage`)).status, 401);
    // The owner is the owner still; a person can't remove them.
    const ana = list.body.people[0].id;
    assert.equal((await bruno.delete(`/api/organizations/${org}/people/${ana}`)).body.code, "protected");
    assert.equal((await owner.get("/api/bots")).status, 200);
    assert.equal(
      (await bruno.post("/api/account/sign-in", { email: BRUNO.email, password: BRUNO.password })).status,
      200,
    );

    // The terminal's link for a person who lost their password, once; signed out everywhere; and the owner's own is another.
    const reset = pc.cli("password", "--person", BRUNO.email, "--url", gateway.base);
    assert.equal(reset.status, 0, reset.stderr);
    assert.ok(reset.stdout.startsWith(`${gateway.base}/#password=`), reset.stdout);
    const token = new URL(reset.stdout.trim()).hash.split("=")[1]!;
    assert.equal(
      (await gateway.page().post("/api/account/password/reset", { token, password: "a new one for bruno" })).status,
      200,
    );
    assert.equal(
      (await gateway.page().post("/api/account/password/reset", { token, password: "and again" })).body.code,
      "bad-link",
    );
    const after = await bruno.get("/api/account/me");
    assert.equal(after.status, 401, JSON.stringify(after.body));
    assert.equal(pc.cli("password", "--person", "nobody@example.com").status, 1);
    assert.equal(pc.cli("password", "--person", ANA.email).status, 1); // the owner's own is `password`
    assert.equal(pc.cli("password", "--person").status, 1); // never the owner's link by mistake

    // Removed: the person's session is gone while the owner's stays.
    const again = gateway.page();
    await again.post("/api/account/sign-in", { email: BRUNO.email, password: "a new one for bruno" });
    const id = (await again.get("/api/account/me")).body.person.id;
    assert.equal((await owner.delete(`/api/organizations/${org}/people/${id}`)).body.left, true);
    assert.equal((await again.get("/api/account/me")).status, 401);
    assert.equal((await owner.get("/api/bots")).status, 200);
  },
);

const A1 = "roomA1";
const A2 = "roomA2";
const B1 = "roomB1";
const CARLA = { name: "Carla", email: "carla@example.com", password: "carla has a password" };
const DANI = { name: "Dani", email: "dani@example.com", password: "dani has a password" };

test(
  "an invited member sees and talks only in the rooms they were given, of their organization, and nothing else",
  posix,
  async (t) => {
    const pc = await machine(t);
    // Three rooms, all in the first organization (A) at the first start; B, made later, gets one of them.
    pc.rooms(room(A1, "casa"), room(A2, "obra"), room(B1, "loja", "ghost-b"));
    let gateway = await pc.start();
    let owner = gateway.page();
    const setup = pc.cli("setup-link");
    assert.equal(setup.status, 0, setup.stderr);
    const made = await owner.post("/api/account", { ...ANA, token: new URL(setup.stdout.trim()).hash.split("=")[1] });
    assert.equal(made.status, 201, JSON.stringify(made.body));
    const orgA = (await owner.get("/api/organizations")).body.organizations[0].id as string;
    const created = await owner.post("/api/organizations", { name: "Empresa B" });
    assert.equal(created.status, 201, JSON.stringify(created.body));
    const orgB = created.body.organization.id as string;
    // B's room and its bot move to B in the registry (the gateway is stopped while the file changes).
    await gateway.stop();
    const file = new DatabaseSync(path.join(pc.keys, ORGANIZATIONS_DB));
    file.prepare("DELETE FROM room_organization WHERE room_id = ?").run(B1);
    file.close();
    const registry = openOrganizationsStore(pc.keys);
    registry.placeBot("ghost", orgA, { fresh: true });
    registry.placeBot("ghost-b", orgB, { fresh: true });
    registry.placeRoom(B1, orgB);
    assert.equal(registry.roomOrganization(B1), orgB);
    registry.close();
    gateway = await pc.start();
    owner = gateway.page();
    assert.equal((await owner.post("/api/account/sign-in", { email: ANA.email, password: ANA.password })).status, 200);

    // Invites: Carla a member of A given casa; Dani a visitor of A given casa; Bruno an admin of A.
    const invite = async (role: string, rooms: string[]) => {
      const link = await owner.post(`/api/organizations/${orgA}/invites`, {
        role,
        rooms,
        validityMs: 3600_000,
        uses: 1,
      });
      assert.equal(link.status, 201, JSON.stringify(link.body));
      return (link.body.link as string).split("#invite=")[1]!;
    };
    const join = async (secret: string, who: { name: string; email: string; password: string }) => {
      const page = gateway.page();
      const joined = await page.post("/api/invites/accept", { secret, ...who, password2: who.password });
      assert.equal(joined.status, 201, JSON.stringify(joined.body));
      // Signed in again, as on another day.
      const fresh = gateway.page();
      const signed = await fresh.post("/api/account/sign-in", { email: who.email, password: who.password });
      assert.equal(signed.status, 200, JSON.stringify(signed.body));
      return fresh;
    };
    const carla = await join(await invite("member", [A1]), CARLA);
    const dani = await join(await invite("visitor", [A1]), DANI);
    const bruno = await join(await invite("admin", []), BRUNO);

    // The web app loads: the session says who is in.
    const session = await carla.get("/api/session");
    assert.equal(session.status, 200);
    assert.equal(session.body.authenticated, true, JSON.stringify(session.body));
    assert.deepEqual([session.body.person.name, session.body.person.role], ["Carla", "person"]);
    // And where: each organization, the role there and the rooms she may open (the app draws its switcher and rooms from this).
    assert.deepEqual(
      session.body.person.memberships.map((m: any) => [m.orgId, m.role, m.roomIds, m.owner?.name]),
      [[orgA, "member", [A1], "Ana"]],
    );
    // Of the server's owner, a member learns the name only, never the e-mail; and who invited them, by name.
    assert.deepEqual(session.body.person.memberships[0].owner, { name: "Ana" });
    assert.deepEqual(session.body.person.memberships[0].invitedBy, { name: "Ana" });
    assert.ok(!JSON.stringify(session.body).includes(ANA.email), "the owner's e-mail is not in a member's session");
    const visitor = (await dani.get("/api/session")).body.person.memberships[0];
    assert.deepEqual([visitor.role, visitor.roomIds], ["visitor", [A1]]);
    // An admin opens every room of the organization.
    const admin = (await bruno.get("/api/session")).body.person.memberships[0];
    assert.deepEqual([admin.role, admin.roomIds.toSorted()], ["admin", [A1, A2].toSorted()]);
    // The server's owner's own session carries none: they are in every organization.
    assert.equal((await owner.get("/api/session")).body.person.memberships, undefined);
    assert.equal((await carla.get("/api/account")).body.person.name, "Carla");
    assert.equal((await carla.get("/api/account/me")).status, 200);
    assert.equal((await gateway.page().get("/api/session")).body.authenticated, false);

    // Only the rooms given, of A; a room not given, and B's, are not there.
    const listed = await carla.get("/api/rooms");
    assert.equal(listed.status, 200, JSON.stringify(listed.body));
    assert.deepEqual(
      listed.body.rooms.map((one: { id: string }) => one.id),
      [A1],
    );
    assert.equal((await carla.get(`/api/rooms/${A1}`)).body.room.name, "casa");
    const sent = await carla.post(`/api/rooms/${A1}/messages`, { text: "oi da Carla" });
    assert.equal(sent.status, 202, JSON.stringify(sent.body));
    assert.equal((await owner.get(`/api/rooms/${A1}`)).body.room.turns.at(-1).text, "oi da Carla");
    for (const [method, route] of [
      ["GET", `/api/rooms/${A2}`],
      ["POST", `/api/rooms/${A2}/messages`],
      ["GET", `/api/rooms/${B1}`],
      ["POST", `/api/rooms/${B1}/messages`],
      ["PATCH", `/api/rooms/${A1}`], // a member talks; changing the room is an admin's
      ["DELETE", `/api/rooms/${A1}`],
      ["GET", "/api/bots"],
      ["GET", `/api/vault?org=${orgA}`],
      ["GET", "/api/vault"],
      ["GET", "/api/settings"],
      ["GET", "/api/account/keys"],
      ["GET", `/api/organizations/${orgA}/people`],
      ["GET", "/t3/.well-known/t3/environment"],
      ["POST", "/t3/api/auth/pairing-token"],
    ] as const) {
      const answer =
        method === "GET"
          ? await carla.get(route)
          : await carla[method === "POST" ? "post" : method === "PATCH" ? "patch" : "delete"](route, {});
      assert.equal(answer.status, 404, `${method} ${route}: ${JSON.stringify(answer.body)}`);
      const nobody = gateway.page();
      const signedOut = method === "GET" ? await nobody.get(route) : await nobody.post(route, {});
      assert.equal(signedOut.status, 401, `signed out: ${route}`);
    }
    assert.equal(await handshake(gateway.base, carla.cookie(), carla.key()), "404");
    assert.equal(await handshake(gateway.base, "", null), "401");

    // A visitor reads the room they were given, and can't talk in it.
    assert.equal((await dani.get(`/api/rooms/${A1}`)).status, 200);
    assert.equal((await dani.post(`/api/rooms/${A1}/messages`, { text: "posso?" })).status, 404);

    // An admin of A sees A's people and every room of A; B's are not there.
    const people = await bruno.get(`/api/organizations/${orgA}/people`);
    assert.equal(people.status, 200, JSON.stringify(people.body));
    assert.deepEqual(people.body.people.map((one: { name: string }) => one.name).toSorted(), [
      "Ana",
      "Bruno",
      "Carla",
      "Dani",
    ]);
    assert.deepEqual((await bruno.get("/api/rooms")).body.rooms.map((one: { id: string }) => one.id).toSorted(), [
      A1,
      A2,
    ]);
    for (const route of [`/api/organizations/${orgB}/people`, `/api/organizations/${orgB}/invites`, `/api/rooms/${B1}`])
      assert.equal((await bruno.get(route)).status, 404, route);
    assert.equal((await bruno.post(`/api/organizations/${orgB}/invites`, { role: "member", rooms: [] })).status, 404);
    // Only the server's owner lets a bot do more by itself: an admin's Full access is refused.
    const full = await bruno.put("/api/bots/ghost/access", { level: "full-access", confirmFullAccess: true });
    assert.deepEqual([full.status, full.body.code], [403, "server-owner-only"]);

    // Removed: the open event stream ends at once, and the next request is refused.
    const stream = await listen(gateway.base, carla);
    assert.equal(stream.status, 200);
    t.after(() => stream.close());
    const carlaId = people.body.people.find((one: { name: string }) => one.name === "Carla").id as string;
    const removed = await bruno.delete(`/api/organizations/${orgA}/people/${carlaId}`);
    assert.equal(removed.status, 200, JSON.stringify(removed.body));
    await Promise.race([
      stream.ended,
      new Promise((_, fail) => setTimeout(() => fail(new Error("the stream stayed open")), 5_000)),
    ]);
    // Her only organization: her sessions are gone, so she is nobody now.
    assert.equal((await carla.get("/api/rooms")).status, 401);
    assert.equal((await carla.get("/api/session")).body.authenticated, false);

    // The server's owner: everything as before.
    const mine = await owner.get("/api/session");
    assert.deepEqual([mine.body.authenticated, mine.body.person.role], [true, "owner"]);
    assert.deepEqual((await owner.get("/api/rooms")).body.rooms.map((one: { id: string }) => one.id).toSorted(), [
      A1,
      A2,
      B1,
    ]);
    const roomB = await owner.get(`/api/rooms/${B1}`);
    assert.equal(roomB.body.room?.name, "loja", JSON.stringify([roomB.status, roomB.body]));
    for (const route of ["/api/bots", "/api/settings", "/api/organizations", `/api/organizations/${orgB}/people`])
      assert.equal((await owner.get(route)).status, 200, route);
    assert.equal((await owner.post(`/api/rooms/${B1}/messages`, { text: "da Ana" })).status, 202);
    assert.notEqual(await handshake(gateway.base, owner.cookie(), owner.key()), "404");
  },
);

test(
  "the action log through the gateway: what the owner does is written, and only admins and the owner read it",
  posix,
  async (t) => {
    const pc = await machine(t);
    pc.rooms(room("r-fin", "Financeiro"));
    const gateway = await pc.start();
    const owner = gateway.page();
    const setup = pc.cli("setup-link");
    assert.equal(setup.status, 0, setup.stderr);
    const made = await owner.post("/api/account", { ...ANA, token: new URL(setup.stdout.trim()).hash.split("=")[1] });
    assert.equal(made.status, 201, JSON.stringify(made.body));
    const org = (await owner.get("/api/organizations")).body.organizations[0].id as string;
    const link = await owner.post(`/api/organizations/${org}/invites`, {
      role: "member",
      rooms: ["r-fin"],
      validityMs: 3600_000,
      uses: 1,
    });
    assert.equal(link.status, 201, JSON.stringify(link.body));
    const bruno = gateway.page();
    const secret = (link.body.link as string).split("#invite=")[1]!;
    const joined = await bruno.post("/api/invites/accept", { secret, ...BRUNO, password2: BRUNO.password });
    assert.equal(joined.status, 201, JSON.stringify(joined.body));
    assert.equal((await owner.patch(`/api/organizations/${org}`, { name: "Empresa" })).status, 200);
    const item = await owner.post(`/api/vault?org=${org}`, {
      type: "login",
      website: "https://banco.example",
      username: "ana@example.com",
      password: "CANARY-vault-password",
      title: "Banco",
    });
    assert.equal(item.status, 200, JSON.stringify(item.body));

    const address = `/api/organizations/${org}/log`;
    assert.equal((await bruno.get(address)).status, 404, "a member doesn't see that it is there");
    assert.equal((await gateway.page().get(address)).status, 401);
    assert.equal((await owner.get("/api/organizations/org_000000000000/log")).status, 404);
    // The password link at the terminal is the owner's doing too.
    const reset = pc.cli("password", "--person", BRUNO.email);
    assert.equal(reset.status, 0, reset.stderr);
    const read = await owner.get(address);
    assert.equal(read.status, 200, JSON.stringify(read.body));
    assert.deepEqual(
      read.body.entries.toReversed().map((entry: any) => [entry.actor.name, entry.kind, entry.subject?.name ?? null]),
      [
        ["Ana", "invite.created", null],
        ["Bruno", "invite.accepted", null],
        ["Ana", "org.changed", null],
        ["Ana", "vault.added", "Banco"],
        ["Ana", "person.password-link", "Bruno"],
      ],
    );
    assert.doesNotMatch(JSON.stringify(read.body), /CANARY|ana@example\.com|#invite|#password/);
    // Once Bruno is an admin, they read it, and the change of role is there.
    const people = (await owner.get(`/api/organizations/${org}/people`)).body.people;
    const id = people.find((one: any) => one.name === "Bruno").id;
    assert.equal((await owner.patch(`/api/organizations/${org}/people/${id}`, { role: "admin" })).status, 200);
    const again = gateway.page();
    await again.post("/api/account/sign-in", { email: BRUNO.email, password: BRUNO.password });
    const theirs = await again.get(address);
    assert.equal(theirs.status, 200, JSON.stringify(theirs.body));
    assert.equal(theirs.body.entries[0].kind, "role.assigned");
  },
);
