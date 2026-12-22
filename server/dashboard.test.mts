// The dashboard (#307): pinning (a routine when kept up to date, none when not, and the pin still made when T3 says no),
// the bot's refresh (only its own card, a bad spec refused, stale with the reason), T3's routines (updating, failed, missed,
// deleted elsewhere), unpin with Undo, order, tabs, Home's three, a "No" remembered, an unreadable file never replaced, the
// tools, and the routes over real HTTP.
import assert from "node:assert/strict";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import {
  createDashboard,
  createDashboardRoutes,
  refreshPrompt,
  UNDO_MS,
  type DashboardRoutines,
} from "./dashboard.mts";
import { createDashboardTools } from "./dashboard-mcp.mts";
import { later } from "./test-cleanup.mts";

function tempFile(t: TestContext) {
  const dir = mkdtempSync(path.join(process.env.TMPDIR ?? tmpdir(), "kinbot-dashboard-"));
  later(t, () => rmSync(dir, { recursive: true, force: true }));
  return path.join(dir, "app", "dashboard.json");
}

const spec = (title = "Spending this month", value = "R$ 3.184") => ({
  root: "c",
  elements: {
    c: { type: "Card", props: { title }, children: ["v"] },
    v: { type: "Text", props: { text: value, variant: "big" } },
  },
});

function fakeRoutines(over: Partial<DashboardRoutines> = {}) {
  const calls: string[] = [];
  let n = 0;
  const routines: DashboardRoutines = {
    save: async (card, time) => {
      calls.push(`save ${card.id} ${time}`);
      return card.routine?.taskId ?? `task-${++n}`;
    },
    setEnabled: async (id, on) => void calls.push(`enabled ${id} ${on}`),
    remove: async (id) => void calls.push(`remove ${id}`),
    runNow: async (id) => void calls.push(`run ${id}`),
    ...over,
  };
  return { routines, calls };
}

function setup(t: TestContext, over: Partial<Parameters<typeof createDashboard>[0]> = {}) {
  let clock = "2026-12-13T08:00:00.000Z";
  let id = 0;
  const { routines, calls } = fakeRoutines();
  const file = tempFile(t);
  const dashboard = createDashboard({
    file,
    now: () => clock,
    newId: (prefix) => `${prefix}_${String(++id).padStart(8, "0")}`,
    routines,
    defaultTab: () => "General",
    ...over,
  });
  return { dashboard, calls, file, tick: (iso: string) => (clock = iso) };
}

const pin = (over: Record<string, unknown> = {}) => ({
  bot: "financas",
  threadId: "thread-fin",
  itemId: "item-1",
  spec: spec(),
  ask: "How much did I spend this month?",
  keep: true,
  ...over,
});

test("a pinned card kept up to date gets a routine at its time; one pinned as it is gets none", async (t) => {
  const { dashboard, calls, file } = setup(t);
  const kept = await dashboard.pin(pin({ time: "07:30", tabName: "Money" }));
  assert.equal(kept.card.title, "Spending this month");
  assert.deepEqual(kept.card.routine, { taskId: "task-1", time: "07:30" });
  assert.equal(kept.view.tabs[0]!.name, "Money");
  const still = await dashboard.pin(pin({ itemId: "item-2", keep: false, spec: spec("Monitor price") }));
  assert.equal(still.card.routine, null);
  assert.equal(still.card.tabId, kept.card.tabId, "no tab given: the first one");
  assert.deepEqual(calls, ["save card_00000002 07:30"]);
  // The same card from the same chat is pinned once.
  const again = await dashboard.pin(pin({ time: "09:00" }));
  assert.equal(again.card.id, kept.card.id);
  assert.equal((await dashboard.view()).cards.length, 2);
  if (process.platform !== "win32") assert.equal(statSync(file).mode & 0o777, 0o600);
});

test("with no tab yet the first one is made in the owner's language; a typed name that exists is that tab", async (t) => {
  const { dashboard } = setup(t);
  const first = await dashboard.pin(pin({ keep: false }));
  assert.deepEqual(
    first.view.tabs.map((tab) => tab.name),
    ["General"],
  );
  const second = await dashboard.pin(pin({ itemId: "x", keep: false, tabName: "general" }));
  assert.equal(second.card.tabId, first.card.tabId);
});

test("a card is pinned even when T3 won't make its routine, and says why", async (t) => {
  const { dashboard } = setup(t, {
    routines: { ...fakeRoutines().routines, save: async () => Promise.reject(new Error("T3 is not running")) },
  });
  const result = await dashboard.pin(pin());
  assert.equal(result.card.routine, null);
  assert.equal(result.routineError, "T3 is not running");
});

test("a spec that isn't a card, or a secret in it, never gets in", async (t) => {
  const { dashboard } = setup(t, {
    mask: (value) => JSON.parse(JSON.stringify(value).replaceAll("sk-live-123", "[secret]")),
  });
  await assert.rejects(dashboard.pin(pin({ spec: { root: "x", elements: {} } })), /can't be pinned/);
  const masked = await dashboard.pin(pin({ spec: spec("Keys", "sk-live-123") }));
  assert.equal(masked.card.spec.elements.v!.props.text, "[secret]");
});

test("the bot redraws only its own card; nothing new and a failure say so; a bad spec is refused with its problems", async (t) => {
  const { dashboard, tick } = setup(t);
  const { card } = await dashboard.pin(pin());
  tick("2026-12-14T08:00:30.000Z");
  await assert.rejects(dashboard.botUpdate(card.id, "atlas", { spec: spec() }), /No card of yours/);
  await assert.rejects(dashboard.botUpdate(card.id, "financas", { spec: { root: "c" } }), /Fix these/);
  const fresh = await dashboard.botUpdate(card.id, "financas", { spec: spec("Spending this month", "R$ 3.402") });
  assert.equal(fresh.spec.elements.v!.props.text, "R$ 3.402");
  assert.equal(fresh.updatedAt, "2026-12-14T08:00:30.000Z");
  const app = await dashboard.botUpdate(card.id, "financas", {
    failed: { reason: "app", app: "Nubank", why: "signed out" },
  });
  assert.deepEqual(app.stale, { reason: "app", at: "2026-12-14T08:00:30.000Z", why: "signed out", app: "Nubank" });
  assert.equal(app.spec.elements.v!.props.text, "R$ 3.402", "a failure keeps the last card");
  tick("2026-12-15T08:01:00.000Z");
  const same = await dashboard.botUpdate(card.id, "financas", { unchanged: true });
  assert.equal(same.stale, null);
  assert.equal(same.updatedAt, "2026-12-15T08:01:00.000Z");
});

test("T3's routines: a run on its way is updating, a failed run is stale, a missed one says the computer was off", async (t) => {
  const { dashboard, tick } = setup(t);
  const { card } = await dashboard.pin(pin());
  const task = { id: "task-1", lastRunStatus: "running", lastRunAt: "2026-12-14T08:00:00.000Z" };
  tick("2026-12-14T08:00:05.000Z");
  await dashboard.noticeTasks([task]);
  assert.equal((await dashboard.view()).cards[0]!.refreshing, "2026-12-14T08:00:05.000Z");
  await dashboard.noticeTasks([{ ...task, lastRunStatus: "failed", lastRunError: "Model overloaded" }]);
  let now = (await dashboard.view()).cards[0]!;
  assert.equal(now.refreshing, null);
  assert.deepEqual(now.stale, { reason: "failed", at: "2026-12-14T08:00:00.000Z", why: "Model overloaded" });
  await dashboard.noticeMissed("task-1", "2026-12-15T08:00:00.000Z");
  now = (await dashboard.view()).cards[0]!;
  assert.equal(now.stale?.reason, "off");
  // An old miss doesn't make a fresher card stale.
  await dashboard.botUpdate(card.id, "financas", { unchanged: true });
  await dashboard.noticeMissed("task-1", "2026-12-14T07:00:00.000Z");
  assert.equal((await dashboard.view()).cards[0]!.stale, null);
  // Deleted in the Routines page: the card stays, pinned as it is. An empty list (T3 starting) says nothing.
  await dashboard.noticeTasks([]);
  assert.ok((await dashboard.view()).cards[0]!.routine);
  await dashboard.noticeTasks([{ id: "someone-else" }]);
  assert.equal((await dashboard.view()).cards[0]!.routine, null);
});

test("Refresh now runs the routine and the card is updating; a card with no routine can't", async (t) => {
  const { dashboard, calls } = setup(t);
  const kept = await dashboard.pin(pin());
  const still = await dashboard.pin(pin({ itemId: "b", keep: false, spec: spec("Packages") }));
  const { view } = await dashboard.refresh(kept.card.id);
  assert.ok(view.cards.find((card) => card.id === kept.card.id)!.refreshing);
  assert.ok(calls.includes("run task-1"));
  await assert.rejects(dashboard.refresh(still.card.id), /isn't kept up to date/);
});

test("unpin pauses the routine and Undo puts the card back where it was; after the window the routine goes", async (t) => {
  const { dashboard, calls, tick } = setup(t);
  const a = await dashboard.pin(pin({ itemId: "a" }));
  const b = await dashboard.pin(pin({ itemId: "b", keep: false, spec: spec("Packages") }));
  await dashboard.unpin(a.card.id);
  assert.deepEqual(
    (await dashboard.view()).cards.map((card) => card.id),
    [b.card.id],
  );
  assert.ok(calls.includes("enabled task-1 false"));
  const { view } = await dashboard.restore(a.card.id);
  assert.deepEqual(
    view.cards.map((card) => card.id),
    [a.card.id, b.card.id],
  );
  assert.ok(calls.includes("enabled task-1 true"));
  await dashboard.unpin(a.card.id);
  tick(new Date(Date.parse("2026-12-13T08:00:00.000Z") + UNDO_MS + 1).toISOString());
  await assert.rejects(dashboard.restore(a.card.id), /too late/);
  await dashboard.change(b.card.id, { size: "wide" }); // any save sweeps
  assert.ok(calls.includes("remove task-1"));
  assert.equal(await dashboard.owns("task-1"), false);
});

test("order, move to a tab, size, Home's three, time and keep", async (t) => {
  const { dashboard, calls } = setup(t);
  const ids: string[] = [];
  for (const item of ["a", "b", "c", "d"])
    ids.push((await dashboard.pin(pin({ itemId: item, keep: false, spec: spec(`Card ${item}`) }))).card.id);
  const tabId = (await dashboard.view()).tabs[0]!.id;
  let { view } = await dashboard.order(tabId, [ids[2], ids[0]]);
  assert.deepEqual(
    view.cards.map((card) => card.id),
    [ids[2], ids[0], ids[1], ids[3]],
  );
  const { tab } = await dashboard.addTab("Health");
  ({ view } = await dashboard.change(ids[0]!, { tabId: tab.id, size: "wide" }));
  const moved = view.cards.find((card) => card.id === ids[0])!;
  assert.equal(moved.tabId, tab.id);
  assert.equal(moved.size, "wide");
  for (const id of ids.slice(0, 3)) await dashboard.change(id, { home: true });
  await assert.rejects(dashboard.change(ids[3]!, { home: true }), /at most 3/);
  await assert.rejects(dashboard.change(ids[1]!, { time: "25:00", keep: true }), /HH:MM/);
  ({ view } = await dashboard.change(ids[1]!, { keep: true, time: "06:45" }));
  assert.deepEqual(view.cards.find((card) => card.id === ids[1])!.routine, { taskId: "task-1", time: "06:45" });
  await dashboard.change(ids[1]!, { time: "07:00" });
  assert.ok(calls.includes(`save ${ids[1]} 07:00`));
  ({ view } = await dashboard.change(ids[1]!, { keep: false }));
  assert.equal(view.cards.find((card) => card.id === ids[1])!.routine, null);
  assert.ok(calls.includes("remove task-1"));
});

test("tabs: rename, reorder, a tab with cards can't go, an empty one can", async (t) => {
  const { dashboard } = setup(t);
  const { card } = await dashboard.pin(pin({ keep: false, tabName: "Home" }));
  const { tab } = await dashboard.addTab("Money");
  await assert.rejects(dashboard.addTab("   "), /needs a name/);
  let { view } = await dashboard.renameTab(tab.id, "Money & bills");
  ({ view } = await dashboard.orderTabs([tab.id]));
  assert.deepEqual(
    view.tabs.map((entry) => entry.name),
    ["Money & bills", "Home"],
  );
  await assert.rejects(dashboard.removeTab(card.tabId), /Move or unpin/);
  ({ view } = await dashboard.removeTab(tab.id));
  assert.deepEqual(
    view.tabs.map((entry) => entry.name),
    ["Home"],
  );
});

test("a No to a suggestion is remembered for that card, by its title, whatever its accents and case", async (t) => {
  const { dashboard } = setup(t);
  await dashboard.decline("financas", "Gastos do mês");
  assert.equal(await dashboard.declined("financas", "gastos do MES"), true);
  assert.equal(await dashboard.declined("financas", "Contas em aberto"), false);
  assert.equal(await dashboard.declined("atlas", "Gastos do mês"), false);
  assert.deepEqual((await dashboard.view()).declined, ["financas:gastos do mes"]);
});

test("a file that can't be read is never replaced; damaged cards are dropped, not repaired", async (t) => {
  const file = tempFile(t);
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, "{ not json");
  const broken = createDashboard({ file });
  await assert.rejects(broken.view(), /can't be read/);
  await assert.rejects(broken.addTab("Money"), /can't be read/);
  assert.equal(readFileSync(file, "utf8"), "{ not json");
  writeFileSync(
    file,
    JSON.stringify({
      version: 1,
      tabs: [{ id: "tab_00000001", name: "Home" }],
      cards: [
        {
          id: "card_00000001",
          tabId: "tab_00000001",
          bot: "financas",
          threadId: "t",
          spec: spec(),
          pinnedAt: "2026-12-13T08:00:00.000Z",
          updatedAt: "2026-12-13T08:00:00.000Z",
        },
        {
          id: "card_00000002",
          tabId: "tab_00000001",
          bot: "financas",
          threadId: "t",
          spec: { root: "x" },
          pinnedAt: "2026-12-13T08:00:00.000Z",
          updatedAt: "2026-12-13T08:00:00.000Z",
        },
        {
          id: "card_00000003",
          tabId: "tab_missing",
          bot: "financas",
          threadId: "t",
          spec: spec(),
          pinnedAt: "2026-12-13T08:00:00.000Z",
          updatedAt: "2026-12-13T08:00:00.000Z",
        },
      ],
    }),
  );
  const view = await createDashboard({ file }).view();
  assert.deepEqual(
    view.cards.map((card) => card.id),
    ["card_00000001"],
  );
  assert.equal(view.cards[0]!.size, "small");
});

test("the refresh prompt names the card, the question and the tools; the spec isn't in it", () => {
  const prompt = refreshPrompt({ id: "card_00000001", title: "Spending", ask: "How much this month?" });
  assert.match(prompt, /dashboard_card_read \(cardId "card_00000001"\)/);
  assert.match(prompt, /How much this month\?/);
  assert.match(prompt, /unchanged: true/);
  assert.match(prompt, /routine_check_set/);
});

const context = (slug: string) => ({
  auth: { botSlug: slug },
  botFor: async (threadId: unknown) => {
    if (threadId === "main-fin") return { slug: "financas" };
    throw new Error("That threadId isn't a Bot's main conversation.");
  },
});
const text = (result: unknown) => (result as { content: { text: string }[] }).content[0]!.text;
const isError = (result: unknown) => (result as { isError?: boolean }).isError === true;

test("tools: the bot pins when asked, a suggestion after a No is refused, the routine reads and updates only its own card", async (t) => {
  const { dashboard } = setup(t);
  const tools = createDashboardTools({ dashboard });
  const pinned = await tools.call(
    "dashboard_pin",
    { threadId: "main-fin", spec: JSON.stringify(spec()), ask: "Spending?" },
    context("financas"),
  );
  assert.equal(isError(pinned), false, text(pinned));
  const { cardId, keptUpToDate } = JSON.parse(text(pinned));
  assert.equal(keptUpToDate, true);
  const already = await tools.call(
    "dashboard_suggest",
    { threadId: "main-fin", spec: spec(), ask: "x" },
    context("financas"),
  );
  assert.match(text(already), /already on the dashboard/);
  await dashboard.decline("financas", "Bills due");
  const declined = await tools.call(
    "dashboard_suggest",
    { threadId: "main-fin", spec: spec("Bills due"), ask: "x" },
    context("financas"),
  );
  assert.match(text(declined), /said no/);
  const offered = await tools.call(
    "dashboard_suggest",
    { threadId: "main-fin", spec: spec("Packages"), ask: "x" },
    context("financas"),
  );
  assert.match(text(offered), /"shown":true/);
  // The routine's run: the bot's own key says who it is.
  const read = await tools.call("dashboard_card_read", { cardId }, context("financas"));
  assert.equal(JSON.parse(text(read)).title, "Spending this month");
  // Its routine's id, for routine_check_set (#296).
  assert.match(JSON.parse(text(read)).routineId, /\S/);
  assert.equal(isError(await tools.call("dashboard_card_read", { cardId }, context("atlas"))), true);
  const updated = await tools.call(
    "dashboard_card_update",
    { cardId, spec: spec("Spending this month", "R$ 1") },
    context("financas"),
  );
  assert.match(text(updated), /"updated":true/);
  assert.equal(isError(await tools.call("dashboard_card_update", { cardId }, context("financas"))), true);
  // A thread id, when given, must be one of the caller's own conversations.
  assert.equal(
    isError(await tools.call("dashboard_card_read", { cardId, threadId: "other" }, context("financas"))),
    true,
  );
  assert.equal(
    isError(await tools.call("dashboard_card_read", { cardId, threadId: "main-fin" }, context("financas"))),
    false,
  );
});

test("the same chat card is pinned once, whoever pins it: the person, the bot when asked, or a suggestion; unpin lets it back", async (t) => {
  const { dashboard } = setup(t);
  const tools = createDashboardTools({ dashboard });
  const count = async () => (await dashboard.view()).cards.length;

  // The bot pins it (its tool has no call id), then the person taps "Pin to dashboard" on the card above, and accepts the offer.
  const byBot = JSON.parse(
    text(
      await tools.call("dashboard_pin", { threadId: "main-fin", spec: spec(), ask: "Spending?" }, context("financas")),
    ),
  );
  const botThread = "main-fin";
  const byHand = await dashboard.pin(pin({ threadId: botThread, itemId: "item-card" }));
  assert.equal(byHand.already, true, "the person's pin of the card the bot pinned is the same card");
  assert.equal(byHand.card.id, byBot.cardId);
  const bySuggestion = await dashboard.pin(pin({ threadId: botThread, itemId: "item-offer" }));
  assert.equal(bySuggestion.card.id, byBot.cardId);
  assert.equal(await count(), 1);

  // The person pins first; the bot asked to pin the same card is told it is there, and nothing doubles.
  const first = await dashboard.pin(pin({ threadId: "thread-other", itemId: "item-9", spec: spec("Bills due") }));
  assert.equal(first.already, false);
  assert.equal(await count(), 2);
  const again = await dashboard.pin(pin({ threadId: "thread-other", itemId: null, spec: spec("Bills due") }));
  assert.equal(again.card.id, first.card.id);
  assert.equal(await count(), 2);

  // The same title in another chat, or another card in the same chat, is another card.
  assert.equal((await dashboard.pin(pin({ threadId: "thread-third", itemId: "item-1" }))).already, false);
  assert.equal((await dashboard.pin(pin({ itemId: "item-2", spec: spec("Packages") }))).already, false);
  assert.equal(await count(), 4);

  // The tool says so instead of "Pinned".
  const told = JSON.parse(
    text(
      await tools.call("dashboard_pin", { threadId: "main-fin", spec: spec(), ask: "Spending?" }, context("financas")),
    ),
  );
  assert.equal(told.already, true);
  assert.equal(told.cardId, byBot.cardId);
  assert.equal(await count(), 4);

  // Unpinned, the card can be pinned again (the chat's button is back).
  await dashboard.unpin(byBot.cardId);
  assert.equal(await count(), 3);
  const back = await dashboard.pin(pin({ threadId: botThread, itemId: "item-card" }));
  assert.equal(back.already, false);
  assert.notEqual(back.card.id, byBot.cardId);
});

test("routes: the view, a pin, a change, unpin and Undo, a foreign origin refused, an unknown bot refused", async (t) => {
  const { dashboard } = setup(t);
  const routes = createDashboardRoutes({
    dashboard,
    botExists: async (slug) => slug === "financas",
    send: (res, status, body, headers = {}) => {
      res.writeHead(status, { "content-type": "application/json", ...headers });
      res.end(JSON.stringify(body));
    },
    readBody: async (req) => {
      let raw = "";
      for await (const chunk of req) raw += chunk;
      return raw ? JSON.parse(raw) : null;
    },
    requireJson: () => {},
    checkOrigin: (req) => req.headers.origin !== "https://evil.example",
  });
  const server = http.createServer(async (req, res) => {
    if (!(await routes.handle(req, res, new URL(req.url!, "http://x")))) res.writeHead(404).end();
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  later(t, () => new Promise((resolve) => server.close(resolve)));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const call = (method: string, url: string, body?: unknown, origin?: string) =>
    fetch(base + url, {
      method,
      headers: { "content-type": "application/json", ...(origin ? { origin } : {}) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  assert.deepEqual(await (await call("GET", "/api/dashboard")).json(), { tabs: [], cards: [], declined: [] });
  assert.equal((await call("POST", "/api/dashboard/cards", pin({ bot: "ghost" }))).status, 400);
  assert.equal((await call("POST", "/api/dashboard/cards", pin(), "https://evil.example")).status, 403);
  const made = await (await call("POST", "/api/dashboard/cards", pin({ tabName: "Money" }))).json();
  const id = made.card.id;
  const changed = await call("PATCH", `/api/dashboard/cards/${id}`, { size: "wide" });
  assert.equal((await changed.json()).view.cards[0].size, "wide");
  assert.equal((await (await call("DELETE", `/api/dashboard/cards/${id}`)).json()).view.cards.length, 0);
  assert.equal((await (await call("POST", `/api/dashboard/cards/${id}/restore`)).json()).view.cards.length, 1);
  const missing = await call("PATCH", "/api/dashboard/cards/card_99999999", { size: "wide" });
  assert.equal(missing.status, 404);
  assert.equal((await missing.json()).code, "no-card");
  assert.equal((await call("GET", "/api/dashboard/nope")).status, 404);
});
