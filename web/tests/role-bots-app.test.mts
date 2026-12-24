// Settings › Bots of somebody whose role manages bots, through the whole app: only the bots it manages, only what it may change.
import assert from "node:assert/strict";
import { test } from "node:test";
import { asked, button, changeRole, click, O, open, page, permits, text, type } from "./role-app.mts";

const bot = (slug: string, extra: object = {}) => ({
  slug,
  name: slug === "fin" ? "Fin" : "Ops",
  color: "teal",
  shape: "sphere",
  material: null,
  avatarImage: null,
  label: "Contas",
  accessLevel: null,
  ownersLevel: "auto-review",
  rooms: ["Financeiro"],
  primary: false,
  mayDelete: false,
  ...extra,
});
let bots: object[] = [];
let executor = "ok";
let apps: object[] = [];
const sent: { method: string; path: string; body: any }[] = [];
function serve() {
  sent.length = 0;
  page.answer = (call) => {
    if (call.path === `${O}/bots`) return Response.json({ bots, defaultLevel: "auto-review", hidden: 1 });
    if (call.path.endsWith("/tool-access") && call.method === "GET")
      return Response.json({ unreadable: false, executor, limited: true, apps, tightenOnly: true });
    if (call.path.endsWith("/approval-rules")) return Response.json({ rules: [] });
    if (call.path.startsWith("/api/bots/")) {
      sent.push(call);
      return Response.json({ ok: true });
    }
    return undefined;
  };
}
const MANAGE = permits([], { bots: { manage: { only: ["fin", "ops"] } } });
const row = (slug: string) => document.querySelector<HTMLElement>(`[data-bot="${slug}"]`);

test("Settings has Bots only for a role that manages bots", async () => {
  page.permissions = permits(["usage"]);
  await open("?page=settings&section=bots");
  assert.ok(document.querySelector("[data-testid=not-found]"));
  assert.deepEqual(asked(), []);
});

test("the list is the bots managed and a number; one opens on who it is, its level and its apps, and has no Delete", async () => {
  page.permissions = MANAGE;
  bots = [bot("fin"), bot("ops")];
  serve();
  await open("?page=settings&section=bots");
  assert.match(text(), /There is 1 more bot your role doesn't manage/);
  await click(row("fin"));
  const levels = [...document.querySelectorAll<HTMLButtonElement>("[role=radiogroup] button")];
  assert.deepEqual(
    levels.map((one) => [one.dataset.id, one.disabled, one.getAttribute("aria-checked")]),
    [
      ["ask-first", false, "false"],
      ["auto-review", false, "true"],
    ],
    "the default it follows; full access, the owner's to give, isn't offered",
  );
  assert.equal(button(/Delete/), undefined);
  for (const absent of ["T3", "Model", "Instructions", "Memory", "New bot", "Import"])
    assert.ok(!document.querySelector(".people-set")!.textContent!.includes(absent), absent);
  await click(levels[0]);
  assert.deepEqual([sent[0]!.path, sent[0]!.body.level], ["/api/bots/fin/access", "ask-first"]);
  await type(document.querySelector(".people-set input"), "Financeiro");
  await click(button("Save"));
  assert.deepEqual([sent[1]!.method, sent[1]!.path, sent[1]!.body], ["PUT", "/api/bots/fin", { name: "Financeiro" }]);
  await click(
    [...document.querySelectorAll(".people-set button")].find((one) => /Apps and tools/.test(one.textContent!)),
  );
  assert.match(text(), /An admin or the server owner connects the apps/);
  assert.doesNotMatch(text(), /No limits/);
  assert.equal(button(/Connect an app/), undefined);
});

test("a role that also deletes has to type the name, and isn't offered to archive it", async () => {
  page.permissions = permits([], { bots: { manage: { only: ["fin"] }, delete: { only: ["fin"] } } });
  bots = [bot("fin", { mayDelete: true })];
  serve();
  await open("?page=settings&section=bots");
  await click(row("fin"));
  await click([...document.querySelectorAll("button")].find((one) => one.textContent!.trim() === "Delete"));
  assert.match(text(), /Delete Fin\?/);
  assert.equal(
    document.querySelector("[role=dialog]")!.textContent!.match(/chats, memory and routines/g)?.length,
    1,
    "what goes is said once",
  );
  assert.equal(button(/Archive/), undefined);
  const go = [...document.querySelectorAll<HTMLButtonElement>("[role=dialog] button[type=submit]")].at(-1)!;
  assert.equal(go.disabled, true);
  await type(document.querySelector("[role=dialog] input"), "Fin");
  bots = [];
  await click(go);
  assert.deepEqual([sent[0]!.method, sent[0]!.path], ["DELETE", "/api/bots/fin"]);
  assert.match(text(), /No bot to manage right now/);
});

test("the bot open taken from the role: it says so; the whole right taken: the page says so", async () => {
  page.permissions = MANAGE;
  bots = [bot("fin"), bot("ops")];
  serve();
  await open("?page=settings&section=bots");
  await click(row("fin"));
  bots = [bot("ops")];
  await changeRole(permits([], { bots: { manage: { only: ["ops"] } } }));
  assert.match(text(), /This bot isn't here any more, or your role no longer manages it/);
  await changeRole(permits(["usage"]));
  assert.ok(document.querySelector("[data-testid=right-gone]"));
  assert.equal(row("ops"), null);
});

test("a bot the owner has asking first can't be made to ask less", async () => {
  page.permissions = MANAGE;
  bots = [bot("fin", { accessLevel: "ask-first", ownersLevel: "ask-first" })];
  serve();
  await open("?page=settings&section=bots");
  await click(row("fin"));
  assert.deepEqual(
    [...document.querySelectorAll<HTMLButtonElement>("[role=radiogroup] button")].map((one) => one.dataset.id),
    ["ask-first"],
  );
});

test("a bot's apps are told without the server's own machinery", async () => {
  page.permissions = MANAGE;
  bots = [bot("fin")];
  apps = [
    {
      id: "mail",
      name: "Mail",
      kind: "app",
      connected: true,
      limitable: true,
      wasHere: true,
      level: null,
      tools: [],
      always: [],
    },
  ];
  for (const [state, words] of [
    ["off", /The server owner turns apps on/],
    ["unreachable", /The apps didn't answer/],
  ] as const) {
    executor = state;
    serve();
    await open("?page=settings&section=bots");
    await click(row("fin"));
    await click(
      [...document.querySelectorAll(".people-set button")].find((one) => /Apps and tools/.test(one.textContent!)),
    );
    assert.match(text(), words);
    assert.match(text(), /each one goes by its level/);
    assert.doesNotMatch(document.querySelector("main main")!.textContent!, /Executor|no limit/, state);
    await click(document.querySelector(".kin-ta-crumbs button"));
    await click(document.querySelector(".kin-ta-crumbs button"));
  }
  [executor, apps] = ["ok", []];
});
