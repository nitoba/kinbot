// "Acesso fino" as the gateway puts it together: who sees and may answer a request by where it was asked, where the bot is told of a
// late yes, what a tighter level cuts, and an Executor that doesn't answer. Executor here is a little server of the test's own.
import assert from "node:assert/strict";
import { promises as fs } from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import type { CallPlace } from "./call-approvals.mts";
import { createCallOrigin } from "./call-origin.mts";
import { executorConfiguration } from "./executor-config.mts";
import { createFineAccess, type FineAccessDeps } from "./fine-access.mts";
import { anonymous, bot, membership, ORG_A, person, serverOwner, world } from "./fake-gate.mts";
import { createGate } from "./gate.mts";
import type { LateRoom, LateThread } from "./late-work.mts";
import type { Principal } from "./principal.mts";
import { builtInPermissions, type Held, type Permissions, type Scope } from "../shared/permissions.mts";

const room = (id: string, ...parents: string[]): CallPlace => ({
  threadId: `thread-${id}`,
  rooms: [id, ...parents],
  privateChat: false,
});
const own: CallPlace = { threadId: "main", rooms: [], privateChat: false };
const chat: CallPlace = { threadId: "thread-dm", rooms: [], privateChat: true };

/** Someone who only approves, in these rooms. */
const approver = (approve: Scope): Held => {
  const none = builtInPermissions("visitor");
  const custom: Permissions = {
    ...none,
    rooms: { read: approve, post: approve, approve },
    bots: { ...none.bots, manage: null },
  };
  return { role: "visitor", custom };
};
const PEOPLE: Record<string, Held> = {
  finance: approver({ only: ["finance"] }),
  everywhere: approver({ all: true }),
  admin: { role: "admin" },
};

async function setup(t: TestContext, change: Partial<FineAccessDeps> & { apiUrl?: string } = {}) {
  const dir = await fs.mkdtemp(path.join(tmpdir(), "kinbot-fine-"));
  t.after(() => fs.rm(dir, { recursive: true, force: true, maxRetries: 10 }));
  const pushed: { tag: unknown; kind: unknown; people: string[] }[] = [];
  const told: { slug: string; text: string; threadId: string | null }[] = [];
  const revoked: (string | undefined)[] = [];
  const written: string[] = [];
  const dropped: string[] = [];
  const logged: string[] = [];
  const state = { from: [own] as CallPlace[], who: null as Principal | null };
  const profile = executorConfiguration({
    EXECUTOR_URL: change.apiUrl ?? "http://127.0.0.1:1",
    EXECUTOR_ORG: "org",
    EXECUTOR_TOKEN: "token",
  }).profile;
  const access = createFineAccess({
    keysDir: path.join(dir, "keys"),
    dataDir: path.join(dir, "data"),
    checkKeys: () => {},
    executorRequest: () => Promise.reject(new Error("no Executor here")),
    executorGeneration: () => "0",
    executorNever: async () => false,
    existingBots: async () => ["notas", "diario"],
    executorProfile: () => profile,
    executorOn: () => true,
    allServers: async () => [],
    mcpServers: async () => [],
    bot: async (slug) => ({ slug, name: slug }),
    origin: async () => state.from,
    rights: (personId) => PEOPLE[personId] ?? null,
    organizationPeople: () => Object.keys(PEOPLE),
    personName: (id) => id,
    ownerName: async () => "Bruno",
    mask: (text) => text,
    push: async (payload, { people }) =>
      void pushed.push({ tag: payload.tag, kind: payload.kind, people: [...people].toSorted() }),
    tellBot: async (slug, text, threadId) => void told.push({ slug, text, threadId }),
    revoke: (slug) => void revoked.push(slug),
    instructions: (slug) => void written.push(slug),
    emit: () => {},
    record: (_req, slug, kind, details) =>
      void logged.push(`${kind} ${slug} ${details.on ?? details.tool ?? details.app}`),
    send: (res, status, body) => {
      res.writeHead(status);
      res.end(JSON.stringify(body));
    },
    readBody: async (req) => {
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(chunk as Buffer);
      return JSON.parse(Buffer.concat(chunks).toString() || "null");
    },
    requireJson: () => {},
    loginIds: async () => ["bank"],
    dropTokens: async (id) => void dropped.push(id),
    recordVault: (_req, id, on) => void logged.push(`vault.ask ${id} ${on}`),
    recordReset: (_req, kind) => void logged.push(kind),
    vaultVisible: () => () => true,
    checkOrigin: () => true,
    log: () => {},
    holdMs: 10,
    ...change,
  });
  /** The page's own requests, over HTTP. */
  const page = http.createServer((req, res) => {
    const url = new URL(req.url!, "http://x");
    const { who } = state;
    // The gate says who asks; its own answer isn't what is tested here, so it is left out.
    const known = who ? createGate({ resolve: async () => who, world, log: () => {} }).check(req, url) : null;
    void Promise.resolve(known)
      .then(() => access.handle(req, res, url))
      .then((done) => done || res.writeHead(404).end());
  });
  await new Promise<void>((resolve) => page.listen(0, "127.0.0.1", resolve));
  t.after(() => (page.closeAllConnections(), page.close()));
  const raw = (method: string, at: string, body?: object) =>
    fetch(`http://127.0.0.1:${(page.address() as AddressInfo).port}${at}`, {
      method,
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
  const ask = async (method: string, at: string, body?: object) => {
    const answer = await raw(method, at, body);
    assert.equal(answer.status, 200, `${at}: ${await answer.text()}`);
  };
  return {
    access,
    pushed,
    told,
    revoked,
    written,
    dropped,
    logged,
    page: ask,
    raw,
    state,
    keysDir: path.join(dir, "keys"),
    dataDir: path.join(dir, "data"),
  };
}

/** One of the owner's MCP servers with a tool that sends: a call of it asks, with no Executor in the way. */
const ask = (access: Awaited<ReturnType<typeof setup>>["access"], to: string, threadId?: string) =>
  access.gate.server(
    "novo",
    "mail",
    { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "send_mail", arguments: { to } } },
    async () => [{ name: "send_mail" }],
    undefined,
    threadId,
  );

test("a request is only for who may approve in every conversation it may come from", async (t) => {
  const { access, pushed, state } = await setup(t);
  const seenBy = async (from: CallPlace[], to: string) => {
    state.from = from;
    await ask(access, to);
    return pushed.filter((one) => one.kind === "waiting").at(-1)!.people;
  };
  assert.deepEqual(await seenBy([room("finance")], "1"), ["admin", "everywhere", "finance"]);
  assert.deepEqual(await seenBy([room("talk", "finance")], "2"), ["admin", "everywhere", "finance"], "its channel's");
  assert.deepEqual(await seenBy([own], "3"), ["admin"], "the owner's own chat: only who manages the bot, besides them");
  assert.deepEqual(await seenBy([room("finance"), own], "4"), ["admin"], "it may be the owner's");
  assert.deepEqual(await seenBy([room("finance"), room("sales")], "5"), ["admin", "everywhere"]);
  assert.deepEqual(await seenBy([chat], "6"), ["admin", "everywhere"], "as a private chat's own approvals");
  assert.deepEqual(await seenBy([], "7"), ["admin"], "nobody can tell where");
});

test("a login's request is only for who may use the Vault, whatever else they approve", async (t) => {
  const admin = builtInPermissions("admin");
  const held: Record<string, Held> = {
    noVault: { role: "admin", custom: { ...admin, org: { ...admin.org, vault: false } } },
    onlyVault: { role: "visitor", custom: { ...builtInPermissions("visitor"), org: { ...admin.org, vault: true } } },
    everywhere: PEOPLE.everywhere!,
  };
  const { access, pushed, page } = await setup(t, {
    rights: (personId) => held[personId] ?? null,
    organizationPeople: () => Object.keys(held),
  });
  await page("PUT", "/api/vault/bank/ask", { ask: true });
  await access.askUse("notas", { id: "bank", title: "Banco" }, "password", "bank.example");
  const waiting = () => pushed.filter((one) => one.kind === "waiting").at(-1)!.people;
  assert.deepEqual(waiting(), ["onlyVault"]);
  await ask(access, "ana");
  assert.ok(waiting().includes("noVault"), "an app's request is another thing");
});

test("a late yes is told where it was asked, with the values that were approved", async (t) => {
  const { access, told, state } = await setup(t);
  state.from = [room("finance")];
  await ask(access, "ana@example.com");
  const [request] = await access.approvals.recent();
  await access.approvals.decide(request!.id, "approve", "Bruno");
  assert.equal(told.length, 1);
  assert.equal(told[0]!.threadId, "thread-finance");
  assert.match(told[0]!.text, /- to: ana@example\.com/);
  state.from = [room("finance"), own];
  await ask(access, "bia@example.com");
  const second = (await access.approvals.recent()).find((one) => one.state === "pending")!;
  await access.approvals.decide(second.id, "approve", "Bruno");
  assert.equal(told[1]!.threadId, null, "which one can't be told: the bot's main one");
});

const MAIL = { id: "a1", slug: "mail", name: "Mail" };
/** A little Executor with one app, connected. */
async function mailApp(t: TestContext) {
  const server = http.createServer((req, res) => {
    res.writeHead(200, { "content-type": "application/json" });
    const items = [{ name: "list_mail", readOnly: true }, { name: "send_mail" }];
    res.end(
      JSON.stringify(
        req.url!.includes("/tools")
          ? { items }
          : req.url!.endsWith("/apps")
            ? [MAIL]
            : { ...MAIL, requirements: { accounts: {} } },
      ),
    );
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => (server.closeAllConnections(), server.close()));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

test("less access cuts what is running in Executor, and the bot's instructions are written again", async (t) => {
  const apiUrl = await mailApp(t);
  const { access, revoked, written, page } = await setup(t, { apiUrl });
  await access.baseline();
  const put = (body: object) => page("PUT", "/api/bots/notas/tool-access", body);
  await access.access.set("notas", "mail", { level: "write" }).catch(() => {});
  await put({ app: "mail", level: "none" });
  assert.deepEqual(revoked, ["notas"]);
  await put({ app: "mail", level: "write" });
  assert.deepEqual(revoked, ["notas"], "more access cuts nothing");
  assert.ok(written.length >= 2 && written.every((slug) => slug === "notas"));
});

const hearsFrom = async () => ({ people: true, channels: ["telegram" as const] });
const SWITCH = "/api/bots/novo/tool-access";

test("only the server's owner turns No limits on; whoever manages the bot turns it off", async (t) => {
  const { access, raw, state, logged } = await setup(t);
  const turn = async (who: Principal | null, noLimits: unknown) => {
    state.who = who;
    return (await raw("PUT", SWITCH, { noLimits })).status;
  };
  const admin = person(membership(ORG_A, "admin"));
  const isOn = async () => (await access.access.view("novo", false)).noLimits != null;
  for (const who of [admin, person(membership(ORG_A, "owner")), bot, anonymous]) {
    assert.equal(await turn(who, true), 403, who.kind);
    assert.equal(await isOn(), false);
  }
  assert.equal(await turn(serverOwner, "yes"), 400);
  assert.equal(await isOn(), false);
  assert.equal(await turn(serverOwner, true), 200);
  assert.equal(await isOn(), true);
  assert.equal(await turn(admin, true), 403, "nor on again");
  assert.equal(await turn(admin, false), 200);
  assert.equal(await isOn(), false);
  assert.equal(await turn(admin, false), 200, "off already: nothing to do");
  assert.deepEqual(logged, ["tool.no-limits novo true", "tool.no-limits novo false"], "each change once");
});

test("No limits on: what waited for Executor's apps waits no more; the Vault's and the servers' requests do", async (t) => {
  const { access, page, revoked, written } = await setup(t, { apiUrl: await mailApp(t) });
  const send = (to: string) => access.gate.decide("novo", [{ app: "mail", tool: "send_mail", input: { to } }]);
  await send("approved@example.com");
  const [first] = await access.approvals.recent();
  await access.approvals.decide(first!.id, "approve", "Bruno");
  await send("waiting@example.com");
  await ask(access, "server@example.com");
  await access.vaultAsks.set("bank", true);
  const signIn = () => access.askUse("novo", { id: "bank", title: "Bank" }, "password", "bank.example", "t");
  await signIn();
  const pending = async () =>
    (await access.approvals.recent())
      .filter((one) => one.state === "pending")
      .map(({ subject }) => (subject.kind === "tool" ? subject.appId : subject.kind));
  assert.deepEqual((await pending()).toSorted(), ["mail", "mcp:mail", "vault"]);
  await page("PUT", SWITCH, { noLimits: true });
  assert.deepEqual((await pending()).toSorted(), ["mcp:mail", "vault"]);
  assert.deepEqual(revoked, [], "more access cuts nothing");
  assert.ok(written.includes("novo"), "its instructions are written again");
  assert.equal((await send("waiting@example.com")).ok, true);
  const again = await signIn();
  assert.ok(again.asked && again.refused, "a login that asks still asks");

  await page("PUT", SWITCH, { noLimits: false });
  assert.deepEqual(revoked, ["novo"], "programs running stop");
  // The yes from before was for a call that needed none meanwhile: it isn't good for one more.
  assert.equal((await send("approved@example.com")).ok, false);
});

test("a request born as No limits was turned on leaves no yes for after it is off", async (t) => {
  const { access, page } = await setup(t, { apiUrl: await mailApp(t) });
  const send = () => access.gate.decide("novo", [{ app: "mail", tool: "send_mail", input: { to: "a@example.com" } }]);
  await send();
  const [asked] = await access.approvals.recent();
  await page("PUT", SWITCH, { noLimits: true });
  // Read as one that asks before the switch, written down after it.
  const { bot: of, hash, group, subject, from } = asked!;
  const late = await access.approvals.ensure({ bot: of, hash, group, subject, from });
  await access.approvals.decide(late.id, "approve", "Bruno");
  await page("PUT", SWITCH, { noLimits: false });
  assert.equal((await send()).ok, false);
});

/** Something the test says has happened. */
function signal() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}
test("off asked while on still waits for Executor's list comes after it", async (t) => {
  const asked = signal();
  const listing = signal();
  const server = http.createServer(async (_req, res) => {
    listing.resolve();
    await asked.promise;
    res.end("[]");
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => (server.closeAllConnections(), server.close()));
  const apiUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const { access, page, logged } = await setup(t, { apiUrl });
  const on = page("PUT", SWITCH, { noLimits: true });
  await listing.promise;
  const off = page("PUT", SWITCH, { noLimits: false });
  // The off has the time to overtake, if it could.
  await new Promise((resolve) => setTimeout(resolve, 100));
  asked.resolve();
  await Promise.all([on, off]);
  assert.equal((await access.access.view("novo", false)).noLimits, null);
  assert.deepEqual(logged, ["tool.no-limits novo true", "tool.no-limits novo false"]);
});

test("a bot isn't made over a No limits left by one with its name that can't be taken away", async (t) => {
  let full = false;
  const { access, page } = await setup(t, {
    checkKeys: () => {
      if (full) throw new Error("no space left");
    },
  });
  await page("PUT", SWITCH, { noLimits: true });
  full = true;
  await assert.rejects(access.startsLimited("novo"), /no space left/);
  await access.startsLimited("outro");
  full = false;
  await access.startsLimited("novo");
  assert.equal((await access.access.view("novo", false)).noLimits, null);
  const first = await setup(t, {
    checkKeys: () => {
      throw new Error("no space left");
    },
  });
  await first.access.startsLimited("novo");
});

test("a call held for an answer goes on when No limits is turned on", async (t) => {
  const { access, page } = await setup(t, { apiUrl: await mailApp(t), holdMs: 30_000 });
  const held = access.gate.decide("novo", [{ app: "mail", tool: "send_mail", input: { to: "a@example.com" } }]);
  const until = Date.now() + 20_000;
  while (!(await access.approvals.recent()).length) {
    assert.ok(Date.now() < until, "no approval was asked");
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  await page("PUT", SWITCH, { noLimits: true });
  assert.deepEqual(await held, { ok: true, approved: false });
});

test("who else a bot hears is told to the server's owner alone, and No limits doesn't come with a profile", async (t) => {
  const { access, page, raw, state, keysDir, dataDir } = await setup(t, { hearsFrom });
  const seen = async () => (await (await raw("GET", SWITCH)).json()) as { hears?: object };
  assert.deepEqual((await seen()).hears, { people: true, channels: ["telegram"] });
  state.who = person(membership(ORG_A, "admin"));
  assert.equal((await seen()).hears, undefined);
  const broken = await setup(t, { hearsFrom: () => Promise.reject(new Error("no answer")) });
  assert.deepEqual((await broken.access.access.view("novo", false)).hears, {
    people: true,
    channels: ["telegram", "whatsapp"],
  });
  state.who = null;
  await page("PUT", SWITCH, { noLimits: true });
  await ask(access, "a@example.com");
  await access.access.set("novo", "mcp:mail", { level: "none" });
  const here = await setup(t);
  await here.access.adopt({ keysDir, appDir: dataDir, slug: "novo" }, "novo");
  assert.deepEqual(await here.access.access.server("novo", "mail").then(({ state: one }) => one !== "default"), true);
  assert.equal((await here.access.access.view("novo", false)).noLimits, null);
});

test("a login's switch, starting over and an Always taken away are in the log, and its key files go", async (t) => {
  const { access, page, dropped, logged, revoked, keysDir } = await setup(t);
  await page("PUT", "/api/vault/bank/ask", { ask: true });
  assert.deepEqual(dropped, ["bank"]);
  await page("PUT", "/api/vault/bank/ask", { ask: false });
  assert.deepEqual(dropped, ["bank"], "turned off, it takes nothing away");
  await page("POST", "/api/vault-asks/reset", {});
  assert.deepEqual(dropped, ["bank", "bank"]);
  await access.access.addRule(
    "notas",
    { appId: "mail", tool: "send", toolTitle: "Send", recipient: "a", others: 0, fixed: {}, free: [], max: null },
    "Bruno",
  );
  const { always } = JSON.parse(await fs.readFile(path.join(keysDir, "tool-access.json"), "utf8"));
  await page("DELETE", `/api/bots/notas/tool-access/always/${always.notas[0].id}`);
  await page("POST", "/api/tool-access/reset", {});
  assert.deepEqual(logged, [
    "vault.ask bank true",
    "vault.ask bank false",
    "vault.asks-reset",
    "tool.always-removed notas Send",
    "tool.reset",
  ]);
  assert.deepEqual(revoked, [undefined], "every bot's");
});

test("an Executor that never answers holds a change to the connections only for a moment", async (t) => {
  let asked = 0;
  const server = http.createServer(() => void asked++);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => (server.closeAllConnections(), server.close()));
  const apiUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const { access } = await setup(t, { apiUrl, baselineMs: 50 });
  const before = Date.now();
  await access.baseline();
  await access.baseline();
  assert.ok(Date.now() - before < 5_000, "it went on without the answer");
  assert.equal(asked, 1, "one question, for two bots and two changes");
  // Nothing could be written down, so what is added now would pass for one of before: the gateway refuses it.
  const { profile } = executorConfiguration({ EXECUTOR_URL: apiUrl, EXECUTOR_ORG: "org", EXECUTOR_TOKEN: "token" });
  assert.equal(await access.baseline(profile), false);
  assert.equal(await access.baseline("mcp"), true, "the servers were");
  const alone = await setup(t, { apiUrl, baselineMs: 50, existingBots: async () => [] });
  assert.equal(await alone.access.baseline(profile), true, "with no bot of before there is nothing to mix up");
});

const thread = (id: string, change: Partial<LateThread> = {}): LateThread => ({
  id,
  projectId: "p",
  activityRunStatus: "running",
  ...change,
});
test("where a call may come from: the conversations going on, up to the one a helper works for", async () => {
  const rooms: LateRoom[] = [
    { id: "finance", members: [{ slug: "notas", threadId: "t-room" }], turns: [{ status: "running" }] },
    { id: "talk", parentId: "finance", members: [{ slug: "notas", threadId: "t-talk" }], turns: [] },
    { id: "dm", members: [{ slug: "notas", threadId: "t-dm" }], privateChat: { personId: "ana" }, turns: [] },
    { id: "other", members: [{ slug: "diario", threadId: "t-other" }], turns: [{ status: "running" }] },
  ];
  const idle = { activityRunStatus: "idle" };
  let threads: LateThread[] = [thread("main", idle), thread("t-room"), thread("t-talk", idle), thread("t-dm", idle)];
  const origin = createCallOrigin({
    rooms: async () => rooms,
    threads: async () => threads,
    projectOf: async () => "p",
    mainOf: async () => "main",
  });
  const places = async (threadId?: string) =>
    (await origin("notas", threadId)).map(({ threadId: id, rooms: ids, privateChat }) => [id, ids.join(), privateChat]);
  assert.deepEqual(await places(), [["t-room", "finance", false]]);
  // The owner's chat goes on too, by a helper of its own.
  threads.push(
    thread("helper", { projectId: null, lineage: { parentThreadId: "main", relationshipToParent: "subagent" } }),
  );
  assert.deepEqual(await places(), [
    ["t-room", "finance", false],
    ["main", "", false],
  ]);
  assert.deepEqual(await places("helper"), [["main", "", false]], "T3 said which one calls");
  assert.deepEqual(await places("t-talk"), [["t-talk", "talk,finance", false]]);
  assert.deepEqual(await places("t-dm"), [["t-dm", "", true]]);
  assert.deepEqual((await origin("notas", "t-dm"))[0]!.chat, { id: "dm", personId: "ana" }, "and whose it is");
  rooms[1] = { ...rooms[1]!, members: [{ slug: "notas", threadId: null }], turns: [{ status: "running" }] };
  assert.deepEqual(await places(), [], "a conversation that has no name yet: nobody can tell");
  // A conversation going on that isn't in the list: it may be the owner's, so nobody can tell.
  rooms[1] = { ...rooms[1]!, turns: [] };
  assert.equal((await places()).length, 2);
  threads.push(
    thread("lost", { projectId: null, lineage: { parentThreadId: "gone", relationshipToParent: "subagent" } }),
  );
  assert.deepEqual(await places(), []);
  threads = [thread("main", idle), thread("t-talk")];
  assert.deepEqual(await places(), [], "the room's own running conversation isn't in it");
  threads = [thread("t-talk")];
  rooms[0] = { ...rooms[0]!, turns: [] };
  assert.deepEqual(await places(), [], "nor the bot's main one: the list is of another machine");
  assert.deepEqual(await places("t-gone"), []);
});

const dm = (id: string, personId: string): CallPlace => ({
  threadId: `t-${id}`,
  rooms: [],
  privateChat: true,
  chat: { id, personId },
});

const dmLine = (n: number, from: CallPlace[] | null, did: "created" | "deleted" = "created") => ({
  id: `rcp_${String(n).padStart(24, "0")}`,
  at: new Date().toISOString(),
  app: { id: "agenda", name: "Agenda" },
  tool: "x",
  toolTitle: "X",
  what: { kind: "event" as const, did, title: "Terapia", start: null },
  outcome: "done" as const,
  way: "ask" as const,
  from,
});

test("the receipt: people see only what was done in rooms they read, and act only where they may approve", async (t) => {
  const { access, raw, state, keysDir } = await setup(t);
  await access.receipts.store.add("notas", [
    dmLine(1, [own]),
    dmLine(2, [chat]),
    dmLine(3, []),
    dmLine(4, [room("finance")]),
    dmLine(5, [room("finance"), own]),
    dmLine(6, [room("sales")]),
  ]);
  const all = "/api/receipts?bot=notas&since=1970-01-01T00:00:00Z";
  const see = async () =>
    ((await (await raw("GET", all)).json()) as { lines: any[] }).lines.map(
      (one) => `${Number(one.id.slice(4))}${one.what.kind === "hidden" ? " hidden" : ""}`,
    );
  assert.deepEqual(await see(), ["1", "3", "4", "5", "6"], "the server's owner");
  const as = (personId: string) => (state.who = { ...person(membership(ORG_A, "admin")), personId } as Principal);
  as("finance");
  assert.deepEqual(await see(), ["4"]);
  // Who manages the bot still isn't told of the owner's conversations with it, nor of anybody's private chat.
  as("admin");
  assert.deepEqual(await see(), ["4", "6"]);
  PEOPLE.reader = {
    role: "visitor",
    custom: { ...approver({ all: true }).custom!, rooms: { read: { all: true }, post: null, approve: null } },
  };
  t.after(() => delete PEOPLE.reader);
  as("reader");
  assert.deepEqual(await see(), ["4 hidden", "6 hidden"]);
  assert.equal((await raw("POST", `/api/receipts/rcp_${"4".padStart(24, "0")}/undo`, {})).status, 404);
  as("nobody");
  assert.deepEqual(await see(), []);
  state.who = bot;
  assert.deepEqual(await see(), [], "a bot reads none of it");
  assert.ok((await fs.stat(path.join(keysDir, "receipts", "notas.json"))).isFile());
});

test("the receipt of a private chat is its person's: the owner is told only how much was done, by app", async (t) => {
  const { access, raw, state } = await setup(t, { hearsFrom: async () => ({ people: true, channels: [] }) });
  await access.receipts.store.add("notas", [
    dmLine(1, [dm("dm_a", "ana")]),
    dmLine(2, [dm("dm_a", "ana")], "deleted"),
    dmLine(3, [dm("dm_b", "bia")]),
    dmLine(4, [own, dm("dm_a", "ana")]),
    dmLine(5, null),
  ]);
  const see = async (query: string) => (await (await raw("GET", `/api/receipts?${query}`)).json()) as any;
  const day = "bot=notas&since=1970-01-01T00:00:00Z";
  const owner = await see(day);
  // One that may be from a private chat is said, with nothing of what it was.
  assert.deepEqual(
    owner.lines.map((one: any) => [Number(one.id.slice(4)), one.what, one.mayUndo]),
    [[5, { kind: "hidden", of: "event" }, false]],
  );
  assert.deepEqual(owner.elsewhere, [{ app: "Agenda", count: 4 }]);
  assert.ok(!JSON.stringify(owner).includes("Terapia") && !JSON.stringify(owner).includes("dm_a"));
  assert.deepEqual((await see("room=dm_a")).lines, []);
  assert.deepEqual((await see("thread=t-dm_a")).lines, []);
  // Nor by its address: nothing is undone there, nor said to be asked.
  for (const what of ["undo", "asked"])
    for (const n of [1, 4, 5])
      assert.equal((await raw("POST", `/api/receipts/rcp_${String(n).padStart(24, "0")}/${what}`, {})).status, 404);
  const as = (personId: string, held: Held) => {
    PEOPLE[personId] = held;
    t.after(() => delete PEOPLE[personId]);
    state.who = { ...person(membership(ORG_A, "member")), personId } as Principal;
  };
  as("ana", { role: "member" });
  const ana = await see("room=dm_a");
  assert.deepEqual(
    ana.lines.map((one: any) => [Number(one.id.slice(4)), one.what.kind, one.mayUndo, one.threadId]),
    [
      [1, "event", false, null],
      // Whose event it was before isn't hers to be told.
      [2, "hidden", false, null],
    ],
  );
  assert.deepEqual([ana.elsewhere, ana.lost, ana.cut], [[], [], []]);
  as("bia", { role: "admin" });
  assert.deepEqual((await see("room=dm_a")).lines, [], "an admin sees nobody else's");
  assert.equal((await see("room=dm_b")).lines[0].mayUndo, true, "and approves in their own");
});

test("where T3 can't say the conversation, it may be a private chat only if people talk to the bot", async (t) => {
  for (const [people, from] of [
    [true, null],
    [false, []],
  ] as const) {
    const { access, state } = await setup(t, { hearsFrom: async () => ({ people, channels: [] }) });
    state.from = [];
    const sent = { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "make_note", arguments: {} } };
    const watch = await access.receipts.begin("notas", JSON.stringify(sent), { server: "notes" });
    watch!.chunk(JSON.stringify({ jsonrpc: "2.0", id: 1, result: { content: [] } }));
    watch!.over();
    for (let tries = 0; ; tries++) {
      const [line] = (await access.receipts.store.read("notas")).lines;
      if (line?.outcome === "done") {
        assert.deepEqual(line.from, from);
        break;
      }
      assert.ok(tries < 500);
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
  }
});
