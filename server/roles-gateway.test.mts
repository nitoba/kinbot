// (organizations stage 4) A custom role through the real gateway, on a temp machine: "Financeiro júnior" reads and posts in
// two rooms, talks alone with one bot and sees the team's use. Everything else is not there for them; a change to the role is
// felt at once; the server's owner stays as before. The rules are in people-roles.test.mts and gate-roles.test.mts.
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import http from "node:http";
import { DatabaseSync } from "node:sqlite";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { startFakeT3 } from "../scripts/fixture-t3.mts";
import { ANA, browser } from "./account-testkit.mts";
import { appKeysDir } from "./app-keys.mts";
import { readBotArchive } from "./bot-archive.mts";
import { ORGANIZATIONS_DB, openOrganizationsStore } from "./organizations-store.mts";
import { testDir } from "./testdirs.mts";

const script = (name: string) => fileURLToPath(new URL(`./${name}`, import.meta.url));
const posix = { skip: process.platform === "win32" && "spawns a gateway under a POSIX home" };
const BRUNO = { name: "Bruno", email: "bruno@example.com", password: "bruno has a password" };
const CARLA = { name: "Carla", email: "carla@example.com", password: "carla has a password" };

const [FIN, FECH, REL, LOJA] = ["roomFin", "roomFech", "roomRel", "roomLoja"];

const room = (id: string, name: string, bots: string[]) => ({
  id,
  name,
  description: "",
  guidance: "",
  section: null,
  pinned: false,
  createdAt: "2026-12-01T00:00:00.000Z",
  settings: { mode: "panel", defaultResponder: "lead", lead: bots[0], model: "inherit" },
  members: bots.map((slug) => ({
    slug,
    name: slug,
    threadId: null,
    status: "pending",
    model: null,
    runtimeMode: "inherit",
    lastTurnAt: null,
    addedAt: "2026-12-01T00:00:00.000Z",
  })),
  formerMembers: [],
  turns: [],
});

async function machine(t: TestContext) {
  const root = testDir("roles-gateway-");
  const home = path.join(root, "home");
  const kinbotHome = path.join(home, ".kinbot");
  const dist = path.join(root, "dist");
  const bots = path.join(kinbotHome, "bots");
  const appDir = path.join(bots, ".botapp");
  for (const dir of [kinbotHome, dist, appDir, path.join(root, "t3")]) mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dist, "index.html"), "<!doctype html><title>app</title>");
  for (const slug of ["contas", "notas", "rel", "loja"]) {
    mkdirSync(path.join(bots, slug, ".bot"), { recursive: true });
    writeFileSync(
      path.join(bots, slug, ".bot/bot.json"),
      JSON.stringify({ name: slug, primary: slug === "contas", createdAt: "2026-01-01T00:00:00Z" }),
    );
  }
  writeFileSync(
    path.join(appDir, "rooms.json"),
    JSON.stringify({
      version: 1,
      rooms: [
        room(FIN, "financeiro", ["contas", "notas"]),
        room(FECH, "fechamento", ["contas"]),
        room(REL, "relatorios", ["rel"]),
        room(LOJA, "loja", ["loja"]),
      ],
    }),
  );
  const t3 = await startFakeT3(path.join(root, "t3"));
  const env = {
    PATH: process.env.PATH ?? "",
    HOME: home,
    KINBOT_HOME: kinbotHome,
    CODEX_HOME: path.join(root, "codex"),
    HOST: "127.0.0.1",
    BOTS_ROOT: bots,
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
    root,
    bots,
    cli: (...args: string[]) =>
      spawnSync(process.execPath, [script("cli.mts"), ...args], {
        encoding: "utf8",
        env: { ...env, PORT: "4567" },
        timeout: 60_000,
        input: "typed on stdin\n",
      }),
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

/** An open event stream of a page, and whether the server ends it soon. */
async function listen(base: string, page: { cookie(): string; key(): string | null }) {
  const req = http.get(`${base}/api/events`, {
    headers: { cookie: page.cookie(), ...(page.key() ? { "x-kinbot-key": page.key()! } : {}) },
  });
  const [res] = (await once(req, "response")) as [http.IncomingMessage];
  res.resume();
  const ended = new Promise<boolean>((resolve) => {
    res.once("close", () => resolve(true));
    req.once("error", () => resolve(true));
    setTimeout(() => resolve(false), 8_000).unref();
  });
  return { status: res.statusCode, ended, close: () => req.destroy() };
}

test(
  "a person with a custom role reaches exactly what it says, through the real gateway, and a change is felt at once",
  posix,
  async (t) => {
    const pc = await machine(t);
    let gateway = await pc.start();
    let owner = gateway.page();
    const setup = pc.cli("setup-link");
    assert.equal(setup.status, 0, setup.stderr);
    const made = await owner.post("/api/account", { ...ANA, token: new URL(setup.stdout.trim()).hash.split("=")[1] });
    assert.equal(made.status, 201, JSON.stringify(made.body));
    const orgA = (await owner.get("/api/organizations")).body.organizations[0].id as string;
    const orgB = (await owner.post("/api/organizations", { name: "Empresa B" })).body.organization.id as string;
    // B's room and bot move to B in the registry (the gateway is stopped while the file changes).
    await gateway.stop();
    const file = new DatabaseSync(path.join(pc.keys, ORGANIZATIONS_DB));
    file.prepare("DELETE FROM room_organization WHERE room_id = ?").run(LOJA);
    file.prepare("DELETE FROM bot_organization WHERE slug = ?").run("loja");
    file.close();
    const registry = openOrganizationsStore(pc.keys);
    registry.placeBot("loja", orgB, { fresh: true });
    registry.placeRoom(LOJA, orgB);
    registry.close();
    gateway = await pc.start();
    owner = gateway.page();
    assert.equal((await owner.post("/api/account/sign-in", { email: ANA.email, password: ANA.password })).status, 200);
    // The organizations are read just after the start, without holding it up: until then their routes find none.
    for (let waited = 0; (await owner.get(`/api/organizations/${orgA}/roles`)).status !== 200; waited += 100) {
      assert.ok(waited < 20_000, "the organizations are read");
      await new Promise((resolve) => setTimeout(resolve, 100));
    }

    const two = { only: [FIN, FECH] };
    const junior = await owner.post(`/api/organizations/${orgA}/roles`, {
      name: "Financeiro júnior",
      color: "teal",
      permissions: {
        rooms: { read: two, post: two },
        bots: { private: { only: ["contas"] } },
        org: { usage: true },
      },
    });
    assert.equal(junior.status, 201, JSON.stringify(junior.body));
    const roleId = junior.body.role.id as string;

    const join = async (body: object, who: typeof BRUNO) => {
      const link = await owner.post(`/api/organizations/${orgA}/invites`, { validityMs: 3600_000, uses: 1, ...body });
      assert.equal(link.status, 201, JSON.stringify(link.body));
      const secret = (link.body.link as string).split("#invite=")[1]!;
      const info = await gateway.page().get("/api/invites/info", { "x-kinbot-invite": secret });
      const page = gateway.page();
      const joined = await page.post("/api/invites/accept", { secret, ...who, password2: who.password });
      assert.equal(joined.status, 201, JSON.stringify(joined.body));
      const fresh = gateway.page();
      assert.equal(
        (await fresh.post("/api/account/sign-in", { email: who.email, password: who.password })).status,
        200,
      );
      return { page: fresh, info: info.body };
    };
    const { page: bruno, info } = await join({ roleId }, BRUNO);
    assert.deepEqual(
      [info.roleName, info.writes, info.reach.rooms.map((r: any) => r.id).toSorted()],
      ["Financeiro júnior", true, [FECH, FIN].toSorted()],
    );

    const membership = (await bruno.get("/api/session")).body.person.memberships[0];
    assert.deepEqual(
      [membership.roleId, membership.roleName, membership.role, membership.roomIds.toSorted()],
      [roleId, "Financeiro júnior", "visitor", [FECH, FIN].toSorted()],
    );
    assert.equal(membership.permissions.org.usage, true);

    // The two rooms: listed, read, posted in, and their bots' faces seen.
    const listed = async () => (await bruno.get("/api/rooms")).body.rooms.map((one: any) => one.id).toSorted();
    assert.deepEqual(await listed(), [FECH, FIN].toSorted());
    for (const id of [FIN, FECH]) {
      assert.equal((await bruno.get(`/api/rooms/${id}`)).status, 200, id);
      const sent = await bruno.post(`/api/rooms/${id}/messages`, { text: `oi em ${id}` });
      assert.equal(sent.status, 202, JSON.stringify(sent.body));
      assert.equal((await bruno.get(`/api/rooms/${id}/requests`)).status, 200, id);
    }
    const author = (await owner.get(`/api/rooms/${FIN}`)).body.room.turns.at(-1).author;
    assert.deepEqual([author.name, author.roleName], ["Bruno", "Financeiro júnior"]);
    assert.equal((await bruno.get("/api/home")).status, 200);
    assert.deepEqual(
      (await bruno.get("/api/home")).body.rooms.map((one: any) => one.roomId ?? one.id).toSorted(),
      [FECH, FIN].toSorted(),
    );
    for (const slug of ["contas", "notas"])
      assert.equal((await bruno.get(`/api/bots/${slug}/badge.png`)).status, 200, slug);
    assert.equal((await bruno.get(`/api/organizations/${orgA}/usage`)).status, 200);

    // Private chats: only contas. It isn't isolated here, so it is refused for that; any other bot is not there at all.
    const home = await bruno.get("/api/dm");
    assert.equal(home.status, 200, JSON.stringify(home.body));
    assert.deepEqual(
      home.body.organizations.map((one: any) => one.orgId),
      [orgA],
    );
    const inScope = await bruno.post(`/api/dm?org=${orgA}`, { slug: "contas" });
    assert.deepEqual([inScope.status, inScope.body.code], [409, "not-shareable"]);
    for (const slug of ["notas", "rel", "loja"])
      assert.equal((await bruno.post(`/api/dm?org=${orgA}`, { slug })).status, 404, slug);
    assert.equal((await bruno.post(`/api/dm?org=${orgB}`, { slug: "contas" })).status, 404);

    // Everything else is not there.
    for (const [method, route] of [
      ["GET", `/api/rooms/${REL}`],
      ["POST", `/api/rooms/${REL}/messages`],
      ["GET", `/api/rooms/${REL}/requests`],
      ["POST", `/api/rooms/${REL}/files`],
      ["GET", `/api/rooms/${LOJA}`],
      ["PATCH", `/api/rooms/${FIN}`],
      ["DELETE", `/api/rooms/${FIN}`],
      ["GET", "/api/bots"],
      ["GET", "/api/bots/contas"],
      ["PUT", "/api/bots/contas"],
      ["GET", "/api/bots/contas/chats"],
      ["GET", "/api/bots/contas/vault"],
      ["GET", "/api/bots/contas/memory/notes"],
      ["GET", "/api/bots/rel/badge.png"],
      ["GET", "/api/bots/loja/badge.png"],
      ["GET", `/api/vault?org=${orgA}`],
      ["GET", "/api/settings"],
      ["GET", "/api/organizations"],
      ["GET", `/api/organizations/${orgA}/people`],
      ["GET", `/api/organizations/${orgA}/invites`],
      ["GET", `/api/organizations/${orgA}/roles`],
      ["POST", `/api/organizations/${orgA}/roles`],
      ["PATCH", `/api/organizations/${orgA}/roles/${roleId}`],
      ["DELETE", `/api/organizations/${orgA}/roles/${roleId}`],
      ["GET", `/api/organizations/${orgA}/private-chats`],
      ["PUT", `/api/organizations/${orgA}/usage/limits`],
      ["GET", `/api/organizations/${orgB}/usage`],
      ["GET", "/api/audit?bot=contas"],
      ["GET", "/api/chat-links"],
      ["GET", "/t3/.well-known/t3/environment"],
    ] as const) {
      const answer =
        method === "GET"
          ? await bruno.get(route)
          : method === "POST"
            ? await bruno.post(route, {})
            : method === "PUT"
              ? await bruno.put(route, {})
              : method === "PATCH"
                ? await bruno.patch(route, {})
                : await bruno.delete(route, {});
      assert.equal(answer.status, 404, `${method} ${route}: ${JSON.stringify(answer.body)}`);
    }

    // A people manager of one room gives no more than that.
    const manager = await owner.post(`/api/organizations/${orgA}/roles`, {
      name: "Gestora",
      color: "pink",
      permissions: { rooms: { read: { only: [REL] } }, org: { people: true } },
    });
    assert.equal(manager.status, 201, JSON.stringify(manager.body));
    const { page: carla } = await join({ roleId: manager.body.role.id }, CARLA);
    for (const [body, code] of [
      [{ name: "X", color: "teal", permissions: { org: { vault: true } } }, "above-role"],
      [{ name: "X", color: "teal", permissions: { org: { manageAdmins: true } } }, "forbidden"],
      [{ name: "X", color: "teal", permissions: { org: { fullAccess: true } } }, "never-grantable"],
    ] as const) {
      const refused = await carla.post(`/api/organizations/${orgA}/roles`, body);
      assert.deepEqual([refused.status, refused.body.code], [403, code], code);
    }
    const scoped = await carla.get(`/api/organizations/${orgA}/roles`);
    assert.deepEqual(
      scoped.body.rooms.map((one: any) => one.id),
      [REL],
    );
    const brunoId = (await bruno.get("/api/account/me")).body.person.id as string;
    const moved = await carla.patch(`/api/organizations/${orgA}/people/${brunoId}`, { role: "visitor" });
    assert.deepEqual([moved.status, moved.body.code], [403, "above-role"]);

    // The role loses a room: what Bruno has open starts over and the room is gone for him.
    const stream = await listen(gateway.base, bruno);
    assert.equal(stream.status, 200);
    t.after(() => stream.close());
    const fin = { only: [FIN] };
    const saved = await owner.patch(`/api/organizations/${orgA}/roles/${roleId}`, {
      permissions: { rooms: { read: fin, post: null }, bots: {}, org: {} },
      version: 1,
    });
    assert.equal(saved.status, 200, JSON.stringify(saved.body));
    assert.equal(await stream.ended, true, "the open stream ends");
    assert.deepEqual(await listed(), [FIN]);
    assert.equal((await bruno.get(`/api/rooms/${FECH}`)).status, 404);
    assert.equal((await bruno.post(`/api/rooms/${FIN}/messages`, { text: "ainda?" })).status, 404);
    assert.equal((await bruno.get(`/api/organizations/${orgA}/usage`)).status, 404);
    assert.equal((await bruno.get("/api/dm")).status, 404);

    // Deleting it moves him to another role in the same step.
    const gone = await owner.delete(`/api/organizations/${orgA}/roles/${roleId}`, { replacement: "member" });
    assert.deepEqual([gone.status, gone.body.moved], [200, 1], JSON.stringify(gone.body));
    assert.equal((await bruno.post(`/api/rooms/${FIN}/messages`, { text: "de volta" })).status, 202);
    assert.equal((await bruno.get(`/api/rooms/${FECH}`)).status, 404);

    // The server's owner: everything as before.
    assert.deepEqual(
      (await owner.get("/api/rooms")).body.rooms.map((one: any) => one.id).toSorted(),
      [FECH, FIN, LOJA, REL].toSorted(),
    );
    for (const route of ["/api/bots", "/api/settings", `/api/organizations/${orgB}/roles`])
      assert.equal((await owner.get(route)).status, 200, route);

    // The organization's log names the custom roles, also where a deleted one's people went.
    const spare = await owner.post(`/api/organizations/${orgA}/roles`, {
      name: "Temporário",
      color: "blue",
      permissions: {},
    });
    assert.equal(spare.status, 201, JSON.stringify(spare.body));
    const emptied = await owner.delete(`/api/organizations/${orgA}/roles/${manager.body.role.id}`, {
      replacement: spare.body.role.id,
    });
    assert.equal(emptied.status, 200, JSON.stringify(emptied.body));
    const log = (await owner.get(`/api/organizations/${orgA}/log?kind=roles`)).body.entries;
    assert.deepEqual(
      log.slice(0, 1).map((entry: any) => [entry.kind, entry.subject.name, entry.details.to]),
      [["role.deleted", "Gestora", { name: "Temporário" }]],
    );
    assert.ok(log.some((entry: any) => entry.kind === "role.deleted" && entry.details.to?.builtIn === "member"));
  },
);

test(
  "a room deleted, a bot deleted and a bot released leave every custom role's scope, through the real gateway",
  posix,
  async (t) => {
    const pc = await machine(t);
    // An adopted bot: a project folder of its own, listed in the registry.
    const project = path.join(pc.root, "project-app");
    mkdirSync(path.join(project, ".bot"), { recursive: true });
    writeFileSync(
      path.join(project, ".bot/bot.json"),
      JSON.stringify({ name: "App", createdAt: "2026-01-01T00:00:00Z" }),
    );
    writeFileSync(
      path.join(pc.bots, ".botapp", "adopted.json"),
      JSON.stringify({
        bots: [
          {
            slug: "app",
            path: path.resolve(project),
            environmentId: "local",
            projectId: "project-app",
            adoptedAt: "2026-01-01T00:00:00Z",
            git: null,
            files: [],
            createdDirs: [],
            codexTrust: false,
          },
        ],
      }),
    );
    const gateway = await pc.start();
    const owner = gateway.page();
    const setup = pc.cli("setup-link");
    assert.equal(setup.status, 0, setup.stderr);
    const made = await owner.post("/api/account", { ...ANA, token: new URL(setup.stdout.trim()).hash.split("=")[1] });
    assert.equal(made.status, 201, JSON.stringify(made.body));
    const orgA = (await owner.get("/api/organizations")).body.organizations[0].id as string;
    for (let waited = 0; (await owner.get(`/api/organizations/${orgA}/roles`)).status !== 200; waited += 100) {
      assert.ok(waited < 20_000, "the organizations are read");
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    const role = await owner.post(`/api/organizations/${orgA}/roles`, {
      name: "Escopo",
      color: "teal",
      permissions: { rooms: { read: { only: [REL, FIN] } }, bots: { private: { only: ["rel", "app", "contas"] } } },
    });
    assert.equal(role.status, 201, JSON.stringify(role.body));
    const stored = () => {
      const db = new DatabaseSync(path.join(pc.keys, "account.db"), { readOnly: true });
      try {
        const row = db.prepare("SELECT permissions FROM kinbot_role WHERE id = ?").get(role.body.role.id) as {
          permissions: string;
        };
        const permissions = JSON.parse(row.permissions);
        return { rooms: permissions.rooms.read?.only ?? [], bots: permissions.bots.private?.only ?? [] };
      } finally {
        db.close();
      }
    };
    assert.deepEqual(stored(), { rooms: [FIN, REL].toSorted(), bots: ["app", "contas", "rel"] });

    assert.equal((await owner.delete(`/api/rooms/${REL}`, {})).status, 200);
    assert.deepEqual(stored().rooms, [FIN], "a deleted room");
    const deleted = await owner.delete("/api/bots/rel", {});
    assert.equal(deleted.status, 200, JSON.stringify(deleted.body));
    assert.deepEqual(stored().bots, ["app", "contas"], "a deleted bot");
    const released = await owner.post("/api/bots/app/release", {});
    assert.equal(released.status, 200, JSON.stringify(released.body));
    assert.deepEqual(stored().bots, ["contas"], "a released bot");
  },
);

/** A memory of a bot that waits, from a conversation. */
const memory = (id: string, threadId: string, extra: object = {}) => ({
  id,
  text: `fact ${id}`,
  label: null,
  group: null,
  author: "bot",
  status: "pending",
  source: { kind: "chat", label: `label ${id}`, threadId, messageId: null, quote: `quote ${id}`, quoteAt: null },
  createdAt: "2026-12-01T00:00:00.000Z",
  updatedAt: "2026-12-01T00:00:00.000Z",
  ...extra,
});

test(
  "a role that manages bots and settings is told of no other bot, room or routine, through the real gateway",
  posix,
  async (t) => {
    const pc = await machine(t);
    // One memory of contas came from a room Bruno reads, one from a room he doesn't, one is for every bot.
    const rooms = JSON.parse(readFileSync(path.join(pc.bots, ".botapp", "rooms.json"), "utf8"));
    const inRoom = (id: string, slug: string, threadId: string) => {
      const found = rooms.rooms.find((one: { id: string }) => one.id === id);
      found.members = found.members.filter((one: { slug: string }) => one.slug !== slug);
      found.members.push({ ...room(id, id, [slug]).members[0], threadId, status: "ready" });
    };
    inRoom(FIN, "contas", "thread-fin");
    inRoom(REL, "contas", "thread-rel");
    writeFileSync(path.join(pc.bots, ".botapp", "rooms.json"), JSON.stringify(rooms));
    mkdirSync(path.join(pc.keys, "memory-ledger"), { recursive: true });
    writeFileSync(
      path.join(pc.keys, "memory-ledger", "contas.json"),
      JSON.stringify({
        version: 1,
        revision: 1,
        entries: [memory("seen", "thread-fin"), memory("hidden", "thread-rel", { scope: "shared" })],
        blocks: [],
        notes: [],
        threads: {},
      }),
    );
    const gateway = await pc.start();
    const owner = gateway.page();
    const setup = pc.cli("setup-link");
    assert.equal(setup.status, 0, setup.stderr);
    const made = await owner.post("/api/account", { ...ANA, token: new URL(setup.stdout.trim()).hash.split("=")[1] });
    assert.equal(made.status, 201, JSON.stringify(made.body));
    const org = (await owner.get("/api/organizations")).body.organizations[0].id as string;
    for (let waited = 0; (await owner.get(`/api/organizations/${org}/roles`)).status !== 200; waited += 100) {
      assert.ok(waited < 20_000, "the organizations are read");
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    const mine = { only: ["contas", "notas"] };
    const permissions = {
      rooms: { read: { only: [FIN] }, post: { only: [FIN] } },
      bots: { private: mine, manage: mine, delete: { only: ["notas"] } },
      org: { settings: true },
    };
    const role = await owner.post(`/api/organizations/${org}/roles`, { name: "Gerente", color: "teal", permissions });
    assert.equal(role.status, 201, JSON.stringify(role.body));
    const link = await owner.post(`/api/organizations/${org}/invites`, {
      roleId: role.body.role.id,
      validityMs: 3600_000,
      uses: 1,
    });
    const bruno = gateway.page();
    const joined = await bruno.post("/api/invites/accept", {
      secret: (link.body.link as string).split("#invite=")[1]!,
      ...BRUNO,
      password2: BRUNO.password,
    });
    assert.equal(joined.status, 201, JSON.stringify(joined.body));

    // A room's members: a bot outside the role is answered as one that isn't there.
    const members = (...slugs: string[]) => bruno.patch(`/api/rooms/${FIN}`, { members: slugs });
    const hidden = await members("contas", "notas", "loja");
    const ghost = await members("contas", "notas", "ghost");
    assert.deepEqual([hidden.status, hidden.body], [400, { error: "unknown Bot: loja" }]);
    assert.deepEqual([ghost.status, ghost.body], [400, { error: "unknown Bot: ghost" }]);
    assert.equal((await members("contas", "notas")).status, 200);

    // Where a memory came from: only the room he reads; the memory for every bot isn't his to change.
    const review = await bruno.get("/api/bots/contas/memory/review");
    assert.equal(review.status, 200, JSON.stringify(review.body));
    const [seen, other] = ["seen", "hidden"].map((id) => review.body.entries.find((one: any) => one.id === id));
    assert.deepEqual([seen.source.label, seen.source.quote], ["label seen", "quote seen"]);
    assert.doesNotMatch(JSON.stringify(other), /label hidden|quote hidden|thread-rel/);
    const kept = await bruno.post("/api/bots/contas/memory/entries/hidden/keep", {});
    assert.deepEqual([kept.status, kept.body.code], [403, "shared-memory"]);
    assert.match(JSON.stringify((await owner.get("/api/bots/contas/memory/review")).body), /quote hidden/);
    // Nor a conversation of that room by its id.
    assert.equal((await bruno.get("/api/thread-meta?thread=thread-fin")).status, 200);
    assert.equal((await bruno.get("/api/thread-meta?thread=thread-rel")).status, 404);

    // The ZIP leaves the routines out, and says so.
    const report = async (page: typeof bruno) => {
      const zip = await fetch(`${gateway.base}/api/bots/contas/export`, {
        headers: { cookie: page.cookie(), ...(page.key() ? { "x-kinbot-key": page.key()! } : {}) },
      });
      assert.equal(zip.status, 200);
      const files = await readBotArchive(Buffer.from(await zip.arrayBuffer()));
      return JSON.parse(files.get("kinbot-export.json")!.toString("utf8")).report.warnings.join(" ") as string;
    };
    assert.match(await report(bruno), /your role doesn't manage routines/);
    assert.doesNotMatch(await report(owner), /your role/);
    const saved = await owner.patch(`/api/organizations/${org}/roles/${role.body.role.id}`, {
      permissions: { ...permissions, org: { settings: true, routines: true } },
      version: 1,
    });
    assert.equal(saved.status, 200, JSON.stringify(saved.body));
    assert.doesNotMatch(await report(bruno), /your role/);

    // Deleting a bot answers with nothing of the others; the server owner's app gets its list.
    const deleted = await bruno.delete("/api/bots/notas", {});
    assert.deepEqual([deleted.status, deleted.body], [200, { ok: true }]);
    const owners = await owner.delete("/api/bots/rel", {});
    assert.equal(owners.status, 200);
    assert.deepEqual(owners.body.bots.map((bot: { slug: string }) => bot.slug).toSorted(), ["contas", "loja"]);
  },
);
