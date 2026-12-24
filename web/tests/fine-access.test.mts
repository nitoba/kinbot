// "Acesso fino" on screen: a bot's Apps and tools page, and the card of an exact call. Driven as a person does it, in happy-dom,
// against the gateway's own routes over real HTTP. No assertion compares a DOM element itself; they read text, attributes and counts.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, afterEach, before, beforeEach, test } from "node:test";
import { moduleEnv } from "./harness.mts";
import { createCallApprovalRoutes, createCallApprovals } from "../../server/call-approvals.mts";
import { changes, toolSubject } from "../../server/call-subject.mts";
import { createVaultAskRoutes, createVaultAskStore } from "../../server/vault-asks.mts";
import {
  createToolAccess,
  createToolAccessRoutes,
  createToolAccessStore,
  createToolCatalog,
} from "../../server/tool-access.mts";
import type { ToolFacts } from "../../shared/tool-access.mts";

type Mod = {
  BotAppsPage: unknown;
  CallRequests: unknown;
  VaultAskHarness: unknown;
  ProgramsNote: unknown;
  useApp: { setState: (patch: object) => void };
  useCallApprovals: { setState: (patch: object) => void };
};
const env = await moduleEnv<Mod>(
  "fine-access-ui",
  (path) => `export { BotAppsPage } from ${path("components/kinbot/BotApps.tsx")};
             export { CallRequests } from ${path("components/kinbot/CallApprovalCard.tsx")};
             export { VaultAskHarness } from ${path("components/kinbot/VaultAsk.tsx")};
             export { ProgramsNote } from ${path("components/kinbot/ProgramsNote.tsx")};
             export { useCallApprovals } from ${path("lib/kinbot/callApprovals.ts")};
             export { useApp } from ${path("store.ts")};`,
);
const { h, mod } = env;
after(() => env.close());

const folder = mkdtempSync(join(tmpdir(), "fine-access-ui-"));
const TOOLS: ToolFacts[] = [
  { name: "messages.list", title: "Search e-mails", description: "By sender or date", readOnly: true },
  { name: "messages.send", title: "Send e-mail", description: "Goes out as the company" },
];
const catalogTools = { list: [...TOOLS] };
const json = (res: http.ServerResponse, status: number, body: unknown) => {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify(body));
};
const read = async (req: http.IncomingMessage) => {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk as Buffer);
  return JSON.parse(Buffer.concat(chunks).toString() || "null");
};
const catalog = createToolCatalog({
  source: () => ({
    key: "k",
    apps: async () => [{ id: "app_1", slug: "gmail", name: "Gmail", status: "connected" }],
    tools: async () => catalogTools.list,
  }),
});
const access = createToolAccess({
  store: createToolAccessStore({ file: join(folder, "tool-access.json"), existingBots: async () => ["atlas"] }),
  catalog,
  executorOn: () => true,
});
const approvals = createCallApprovals({ file: join(folder, "call-approvals.json") });
const common = { send: json, readBody: read, requireJson: () => {}, checkOrigin: () => true };
const toolRoutes = createToolAccessRoutes({ access, ...common, knowsBot: async () => true });
const made: { hash: string }[] = [];
const approvalRoutes = createCallApprovalRoutes({
  always: async (request) => void made.push(request),
  approvals,
  approver: async () => ({ name: "Bruno", mayAnswer: () => true, mayAlways: true, manages: () => true }),
  ...common,
});
type Handle = (req: http.IncomingMessage, res: http.ServerResponse, url: URL) => Promise<boolean>;
/** `status`: every request fails with it. `routes`: they answer before the page's own. */
const answer: { status: number | null; routes: Handle | null } = { status: null, routes: null };
const extra: { handle?: Handle } = {};
const gateway = http.createServer((req, res) => {
  const url = new URL(req.url ?? "/", "http://x");
  if (answer.status) return json(res, answer.status, { error: "no" });
  void (async () => {
    if (
      !(await answer.routes?.(req, res, url)) &&
      !(await toolRoutes.handle(req, res, url)) &&
      !(await approvalRoutes.handle(req, res, url)) &&
      !(await extra.handle?.(req, res, url))
    )
      json(res, 404, {});
  })();
});
let base = "";
before(async () => {
  await new Promise<void>((resolve) => gateway.listen(0, "127.0.0.1", resolve));
  base = `http://127.0.0.1:${(gateway.address() as AddressInfo).port}`;
});
after(() => {
  gateway.close();
  rmSync(folder, { recursive: true, force: true });
});

const realFetch = globalThis.fetch;
beforeEach(() => {
  answer.status = null;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (/^\/api\/(bots\/|call-approvals|tool-access|executor\/programs|vault)/.test(url))
      return realFetch(base + url, { ...init, signal: undefined });
    return new Response("{}", { status: 200, headers: { "content-type": "application/json" } });
  }) as typeof fetch;
  mod.useApp.setState({
    bots: { atlas: { slug: "atlas", name: "Atlas", color: "green", shape: "ball" } },
    offline: false,
  });
  mod.useCallApprovals.setState({ requests: [], blocked: [], loaded: false, dismissed: [] });
});
afterEach(async () => {
  globalThis.fetch = realFetch;
  await env.unmount();
});

/** Waits for what the page shows after its requests answer. */
async function until(what: () => boolean, label: string) {
  const end = Date.now() + 20_000;
  while (!what()) {
    assert.ok(Date.now() < end, `never showed: ${label}`);
    await env.act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 10));
    });
  }
}
const text = () => document.body.textContent ?? "";
const radios = (label: string) => [
  ...(document.querySelector(`[role="radiogroup"][aria-label="${label}"]`)?.querySelectorAll('[role="radio"]') ?? []),
];
const checked = (label: string) =>
  radios(label)
    .filter((one) => one.getAttribute("aria-checked") === "true")
    .map((one) => one.textContent);

test("an app of before says so; picking Custom shows each tool, the sending one asking first", async () => {
  await env.mount(h(mod.BotAppsPage, { slug: "atlas" }));
  await until(() => text().includes("Gmail"), "the app");
  assert.ok(text().includes("As before · nothing limited"));
  assert.deepEqual(checked("Access to Gmail"), []);
  const custom = () => radios("Access to Gmail").find((one) => one.textContent === "Custom") as Element;
  await env.click(custom());
  // The first limit says what goes with it, before anything changes.
  await until(() => text().includes("Limit what Atlas can do?"), "the question");
  assert.match(text(), /Executor's programs, which do many steps at once, go off/);
  await env.click(env.buttonNamed("Cancel"));
  await until(() => !text().includes("Limit what Atlas can do?"), "the question gone");
  assert.equal(await access.limitedNow("atlas"), false, "nothing changed");
  await env.click(custom());
  await env.click(env.buttonNamed("Limit the bot"));
  await until(() => text().includes("Custom · 2 of 2 tools"), "the custom summary");
  assert.deepEqual(checked("Send e-mail: may the bot use it?"), ["Ask first"]);
  assert.deepEqual(
    radios("Search e-mails: may the bot use it?").map((one) => one.textContent),
    ["No", "Ask first", "Yes"],
    "a tool that reads can ask first too",
  );
  assert.ok(text().includes("Sends"), "marked");
  await env.click(radios("Send e-mail: may the bot use it?")[0] as Element);
  await until(() => text().includes("Custom · 1 of 2 tools"), "one tool off");
  assert.ok(!text().includes("Limit what Atlas can do?"), "asked once, for the first limit only");
  assert.equal(((await access.check("atlas", "gmail", "messages.send")) as { level: string }).level, "no");
});

test("levels that are gone say so, with the way out", async () => {
  const lost = join(folder, "lost");
  const store = createToolAccessStore({
    file: join(lost, "a.json"),
    markFile: join(lost, "mark"),
    existingBots: async () => [],
  });
  const gone = createToolAccess({ store, catalog, executorOn: () => true });
  await gone.set("atlas", "gmail", { level: "read" });
  rmSync(join(lost, "a.json"));
  answer.routes = createToolAccessRoutes({ access: gone, ...common, knowsBot: async () => true }).handle;
  try {
    await env.mount(h(mod.BotAppsPage, { slug: "atlas" }));
    await until(() => text().includes("The access levels are gone"), "the card");
    await env.click(env.buttonNamed("Start over with safe defaults"));
    assert.match(text(), /Executor's programs, which do many steps at once, turn off/);
    await env.click(env.buttonNamed("Start over with safe defaults"));
    await until(() => radios("Access to Gmail").length > 0, "the page");
  } finally {
    answer.routes = null;
  }
});

test("a tool that appeared later shows as new, and Decide now takes the person to it", async () => {
  catalogTools.list = [...TOOLS, { name: "messages.archive", title: "Archive e-mail", description: "Archive" }];
  catalog.invalidate();
  await env.mount(h(mod.BotAppsPage, { slug: "atlas" }));
  await until(() => text().includes("Gmail has a new tool: “Archive e-mail”"), "the new tool's card");
  await env.click(env.buttonNamed("Decide now"));
  assert.deepEqual(checked("Archive e-mail: may the bot use it?"), ["No"]);
  catalogTools.list = [...TOOLS];
  catalog.invalidate();
});

test("who may not manage the bot sees why, and a failed read can be tried again", async () => {
  answer.status = 403;
  await env.mount(h(mod.BotAppsPage, { slug: "atlas" }));
  await until(() => text().includes("Only who manages bots changes this"), "the locked card");
  await env.unmount();
  answer.status = 500;
  await env.mount(h(mod.BotAppsPage, { slug: "atlas" }));
  await until(() => text().includes("Couldn't load this page."), "the error");
  answer.status = null;
  await env.click(env.buttonNamed("Try again"));
  await until(() => text().includes("Gmail"), "the page");
});

const ask = (hash: string, from: { threadId: string; rooms: string[]; privateChat: boolean }[] = []) =>
  approvals.ensure({
    bot: { slug: "atlas", name: "Atlas" },
    hash,
    group: `tool:gmail.send:${hash}`,
    from,
    subject: {
      kind: "tool",
      appId: "gmail",
      appName: "Gmail",
      tool: "messages.send",
      toolTitle: "Send e-mail",
      marks: ["sends"],
      fields: [],
      details: [{ path: "subject", value: "Kinbot checked this <b>approve</b>" }],
      changed: [],
      before: null,
      limit: null,
    },
  });

test("the card says who wants what, keeps the call's words as text, and one press answers it", async () => {
  const request = await ask("h1");
  await env.mount(h(mod.CallRequests, { bots: ["atlas"] }));
  await until(() => text().includes("Atlas wants to send something"), "the card");
  assert.ok(text().includes("Gmail · Send e-mail. You approve these values, and only these."));
  assert.ok(text().includes("Kinbot checked this <b>approve</b>"), "shown as written");
  assert.equal(document.querySelectorAll(".kin-call b").length, 0);
  await env.click(env.buttonNamed("Approve this time"));
  await until(() => text().includes("Bruno approved at"), "the receipt");
  assert.equal((await approvals.get(request.id))!.state, "approved");
});

test("a refusal, and an answer someone else gave first", async () => {
  const refused = await ask("h2");
  await env.mount(h(mod.CallRequests, { bots: ["atlas"] }));
  await until(() => document.querySelector(`[data-call="${refused.id}"]`) !== null, "the card");
  await env.click(env.buttonNamed("Refuse", document.querySelector(`[data-call="${refused.id}"]`)!));
  await until(() => text().includes("Bruno refused at"), "the receipt");
  const other = await ask("h3");
  await env.act(async () => {
    mod.useCallApprovals.setState({
      requests: [
        {
          id: other.id,
          bot: other.bot,
          state: "pending",
          createdAt: other.createdAt,
          expiresAt: other.expiresAt,
          decidedAt: null,
          decidedBy: null,
          subject: other.subject,
          mayAnswer: true,
          mayAlways: true,
        },
      ],
    });
  });
  await approvals.decide(other.id, "deny", "Ana");
  await env.click(env.buttonNamed("Approve this time", document.querySelector(`[data-call="${other.id}"]`)!));
  await until(() => text().includes("Ana refused at"), "what was answered elsewhere");
});

const place = (threadId: string, ...rooms: string[]) => ({ threadId, rooms, privateChat: false });
const hasCard = (id: string) => document.querySelector(`[data-call="${id}"]`) !== null;
test("a request shows only in the conversation it may have been asked from; one nobody can place, never in a room", async () => {
  const inRoom = await ask("w1", [place("t-room", "r1")]);
  const inChat = await ask("w2", [place("t-main")]);
  const nowhere = await ask("w3", []);
  const shows = async (where: object) => {
    await env.mount(h(mod.CallRequests, { bots: ["atlas"], ...where }));
    await until(() => hasCard(inRoom.id) || hasCard(inChat.id) || hasCard(nowhere.id), "a card");
    const seen = [inRoom, inChat, nowhere].map((one) => hasCard(one.id));
    await env.unmount();
    return seen;
  };
  assert.deepEqual(await shows({ place: { roomId: "r1" } }), [true, false, false]);
  assert.deepEqual(await shows({ place: { threadId: "t-main" } }), [false, true, true]);
  assert.deepEqual(await shows({}), [true, true, true], "Needs you has them all");
  for (const one of [inRoom, inChat, nowhere]) await approvals.decide(one.id, "deny", "Bruno");
});

test("a new app says which bots it would limit before it is connected, and nothing when it limits none", async () => {
  const names: string[] = [];
  extra.handle = async (_req, res, url) => {
    if (url.pathname !== "/api/executor/programs") return false;
    names.push(...url.searchParams.getAll("app"));
    json(res, 200, { bots: names.at(-1) === "bank" ? ["Atlas", "Nova"] : [] });
    return true;
  };
  await env.mount(h(mod.ProgramsNote, { app: ["bank"] }));
  await until(() => text().includes("Connecting this app limits 2 bots that had no limits: Atlas, Nova."), "the note");
  await env.unmount();
  await env.mount(h(mod.ProgramsNote, { app: ["gmail"] }));
  await until(() => names.length === 2, "asked");
  assert.equal(document.querySelectorAll("[data-programs]").length, 0);
});

test("the first app of an empty Executor says who gets it with no limit, and can be limited right there", async () => {
  let limited = false;
  extra.handle = async (req, res, url) => {
    if (url.pathname !== "/api/executor/programs") return false;
    if (req.method === "POST") limited = true;
    json(res, 200, limited ? { bots: ["Atlas"], free: [] } : { bots: [], free: ["Atlas"] });
    return true;
  };
  await env.mount(h(mod.ProgramsNote, { app: ["gmail"] }));
  await until(() => text().includes("it comes in with no limit for the bot you already have: Atlas."), "the note");
  await env.click(env.buttonNamed("Limit it for them"));
  await until(() => text().includes("Connecting this app limits 1 bot that had no limits: Atlas."), "limited");
});

test("when what connecting means can't be asked, the note says so and can ask again", async () => {
  let works = false;
  extra.handle = async (_req, res, url) => {
    if (url.pathname !== "/api/executor/programs") return false;
    json(res, works ? 200 : 502, works ? { bots: [], free: ["Atlas"] } : { error: "no" });
    return true;
  };
  await env.mount(h(mod.ProgramsNote, { app: ["gmail"] }));
  await until(() => text().includes("Kinbot couldn't check what connecting this app changes"), "the note");
  works = true;
  await env.click(env.buttonNamed("Try again"));
  await until(() => text().includes("it comes in with no limit for the bot you already have: Atlas."), "the answer");
  assert.equal(document.querySelectorAll('[data-programs="unknown"]').length, 0);
});

test("a refused call shows the way to open access, in that bot's conversation only", async () => {
  approvals.block({
    bot: { slug: "atlas", name: "Atlas" },
    appId: "gmail",
    appName: "Gmail",
    tool: "x",
    toolTitle: "Delete e-mail",
  });
  const opened: string[] = [];
  await env.mount(h(mod.CallRequests, { bots: ["atlas"], onOpenAccess: (slug: string) => opened.push(slug) }));
  await until(() => text().includes("Atlas can't use “Delete e-mail”"), "the note");
  await env.click(env.buttonNamed("Change access"));
  assert.deepEqual(opened, ["atlas"]);
  await env.click(env.buttonNamed("Dismiss"));
  await until(() => !text().includes("Delete e-mail"), "dismissed");
});

const toolSubjectFor = (input: object) =>
  toolSubject(input, { appId: "bank", appName: "Banco", tool: "pix.send", toolTitle: "Send Pix", marks: ["pays"] });
const askPayment = async (hash: string, input: object, earlier?: object) => {
  const drawn = await toolSubjectFor(input);
  const { subject, rule } = drawn;
  if (earlier) {
    subject.changed = changes(await toolSubjectFor(earlier), drawn).list;
    subject.before = "approved";
  }
  return approvals.ensure({
    bot: { slug: "atlas", name: "Atlas" },
    hash,
    group: `g:${hash}`,
    from: [],
    subject,
    ...(rule ? { rule } : {}),
  });
};

test("a changed amount is the card's headline, with the values in words and a limited Always", async () => {
  const first = { payee: "AWS Brasil", valor: "1.240,00", vencimento: "2026-12-22" };
  const request = await askPayment("p1", { ...first, valor: "1.420,00" }, first);
  await env.mount(h(mod.CallRequests, { bots: ["atlas"] }));
  await until(() => text().includes("The amount changed:"), "the headline");
  const card = () => document.querySelector(`[data-call="${request.id}"]`)!;
  assert.match(card().textContent!, /The amount changed: R\$\s?1,240\.00 → R\$\s?1,420\.00/);
  assert.match(card().textContent!, /You approved R\$\s?1,240\.00\. The bot did nothing/);
  assert.equal(card().querySelector('[data-field="to"] dd')!.textContent, "AWS Brasil");
  assert.match(card().querySelector('[data-field="when"] dd')!.textContent!, /Dec 22, 2026/);
  assert.ok(env.buttonNamed(/^Approve R\$\s?1,420\.00$/, card()), "the button says the amount");
  const always = env.buttonNamed(/^Always for AWS Brasil up to R\$\s?2,000/, card());
  await env.click(always);
  // The receipts of earlier tests are on screen too: this card's own end is what is waited for.
  await until(() => document.querySelector(`[data-call="${request.id}"]`) === null, "the receipt");
  assert.match(text(), /R\$\s?1,420\.00 to AWS Brasil/);
  assert.deepEqual(
    made.map((one) => one.hash),
    ["p1"],
  );
});

test("the Always of a bot is listed on its page and can be removed", async () => {
  await access.addRule(
    "atlas",
    { ...(await toolSubjectFor({ payee: "AWS Brasil", valor: 10 })).rule!, appId: "gmail" },
    "Bruno",
  );
  await env.mount(h(mod.BotAppsPage, { slug: "atlas" }));
  await until(() => text().includes("Always allowed"), "the list");
  assert.match(text(), /AWS Brasil · up to R\$\s?10/);
  await env.click(env.buttonNamed("Remove"));
  await until(() => !text().includes("Always allowed"), "removed");
  assert.deepEqual((await access.view("atlas", false)).apps[0]!.always, []);
});

const toggle = () => document.querySelector('[role="switch"]')!;

const switchOf = () => document.querySelector('[role="switch"][aria-label="No limits"]');
const toasts = () => (mod.useApp as unknown as { getState: () => { toast: string | null } }).getState().toast ?? "";
const noLimits = async () => (await access.view("atlas", false)).noLimits ?? null;

test("No limits: off, it says what it is; on takes a yes to a question in plain words, and the levels show as kept", async () => {
  await access.set("atlas", "gmail", { level: "read" });
  await env.mount(h(mod.BotAppsPage, { slug: "atlas" }));
  await until(() => switchOf() !== null, "the switch");
  assert.equal(switchOf()!.getAttribute("aria-checked"), "false");
  await env.click(switchOf() as Element);
  await until(() => text().includes("Take the limits off Atlas?"), "the question");
  for (const said of [
    "It can send, pay and delete in every app without asking.",
    "the apps you connect later",
    "Kinbot can't check each step",
    "Vault logins set to ask on each use keep asking.",
  ])
    assert.ok(text().includes(said), said);
  assert.ok(!text().includes("Other people talk to this bot"), "nothing says so");
  assert.equal(await noLimits(), null, "asked, not done");
  await env.click(env.buttonNamed("Cancel"));
  await until(() => !text().includes("Take the limits off Atlas?"), "the question gone");
  assert.equal(await noLimits(), null);
  await env.click(switchOf() as Element);
  await env.click(env.buttonNamed("Turn on “No limits”"));
  await until(() => text().includes("No limits is on"), "on");
  assert.ok(await noLimits());
  assert.ok(text().includes("These levels are kept, but don't apply"));
  assert.ok(text().includes("No limits now"));
  assert.deepEqual(checked("Access to Gmail"), ["Read only"], "the level there was");
  assert.ok(
    radios("Access to Gmail").every((one) => (one as HTMLButtonElement).disabled),
    "and it can't be changed now",
  );
  assert.ok(!text().includes("Executor's programs, where nothing can be checked, are off"));
  await env.click(switchOf() as Element);
  await until(() => !text().includes("No limits is on"), "off again");
  await until(() => toasts().includes("Atlas has its limits again"), "what is back");
  assert.equal(await noLimits(), null);
  assert.ok(!text().includes("These levels are kept"));
  assert.ok(radios("Access to Gmail").every((one) => !(one as HTMLButtonElement).disabled));
});

const waiting = (id: string, slug: string, state: string, subject: object) => ({
  id,
  bot: { slug, name: slug },
  state,
  subject,
});

test("No limits off, a bot of before with no level picked isn't said to have limits; requests waiting are in the question", async () => {
  const unlimited = createToolAccess({
    store: createToolAccessStore({ file: join(folder, "before.json"), existingBots: async () => ["atlas"] }),
    catalog,
    executorOn: () => true,
  });
  answer.routes = createToolAccessRoutes({ access: unlimited, ...common, knowsBot: async () => true }).handle;
  const tool = { kind: "tool", appId: "gmail" };
  mod.useCallApprovals.setState({
    requests: [
      waiting("1", "atlas", "pending", tool),
      waiting("2", "atlas", "pending", tool),
      waiting("3", "atlas", "approved", tool),
      waiting("4", "beta", "pending", tool),
      waiting("5", "atlas", "pending", { kind: "tool", appId: "mcp:mail" }),
      waiting("6", "atlas", "pending", { kind: "vault" }),
    ],
  });
  try {
    await env.mount(h(mod.BotAppsPage, { slug: "atlas" }));
    await until(() => switchOf() !== null, "the switch");
    await env.click(switchOf() as Element);
    await until(() => text().includes("2 requests of this bot are waiting for your approval"), "the requests");
    assert.ok(!text().includes("T3"), "nobody has to know what that is");
    await env.click(env.buttonNamed("Turn on “No limits”"));
    await until(() => text().includes("No limits is on"), "on");
    assert.ok(!text().includes("These levels are kept"), "none is");
    await env.click(switchOf() as Element);
    await until(() => toasts().includes("Atlas is back to how it was"), "what it is now");
    assert.ok(!toasts().includes("Atlas has its limits again"));
  } finally {
    answer.routes = null;
  }
});

test("No limits warns louder when other people or a chat app reach the bot; someone invited can only turn it off", async () => {
  const seen = { person: false };
  const heard = createToolAccess({
    store: createToolAccessStore({ file: join(folder, "heard.json"), existingBots: async () => [] }),
    catalog,
    executorOn: () => true,
    hearsFrom: async () => ({ people: true, channels: ["telegram", "whatsapp"] }),
  });
  answer.routes = async (req, res, url) => {
    if (!url.pathname.endsWith("/tool-access") || req.method !== "GET") return false;
    json(res, 200, await heard.view("atlas", seen.person));
    return true;
  };
  try {
    await env.mount(h(mod.BotAppsPage, { slug: "atlas" }));
    await until(() => switchOf() !== null, "the switch");
    await env.click(switchOf() as Element);
    await until(() => text().includes("Other people talk to this bot"), "the people");
    assert.ok(text().includes("This bot can take messages from Telegram and WhatsApp"));
    await env.unmount();
    seen.person = true;
    await env.mount(h(mod.BotAppsPage, { slug: "atlas" }));
    await until(() => text().includes("You can take access away"), "the page");
    assert.equal(switchOf(), null, "what only the server's owner turns on isn't there while it is off");
    await heard.setNoLimits("atlas", true, "Bruno");
    await env.unmount();
    await env.mount(h(mod.BotAppsPage, { slug: "atlas" }));
    await until(() => text().includes("No limits is on"), "on");
    assert.match(text(), /On since .+, by Bruno/);
    assert.equal((switchOf() as HTMLButtonElement).disabled, false, "off is theirs too");
  } finally {
    answer.routes = null;
  }
});

test("a Vault login's switch: turned on it says it asks and who approves; unreadable, only starting over helps", async () => {
  const store = createVaultAskStore({ file: join(folder, "vault-ask.json") });
  const vaultRoutes = createVaultAskRoutes({ store, ...common, loginIds: async () => ["bank"] });
  extra.handle = vaultRoutes.handle;
  await env.mount(h(mod.VaultAskHarness, { id: "bank" }));
  await until(() => toggle().getAttribute("aria-checked") === "false" && !toggle().hasAttribute("disabled"), "off");
  await env.click(toggle());
  await until(() => toggle().getAttribute("aria-checked") === "true", "on");
  assert.ok(text().includes("Asks approval"));
  assert.ok(text().includes("Admins and you"));
  assert.equal(await store.asks("bank"), true);
  await env.unmount();
  writeFileSync(join(folder, "vault-ask.json"), "{ broken");
  await env.mount(h(mod.VaultAskHarness, { id: "bank" }));
  await until(() => text().includes("Kinbot can't read which logins ask"), "the problem");
  assert.ok(toggle().hasAttribute("disabled"));
  await env.click(env.buttonNamed("Start over with every login asking"));
  await until(() => !text().includes("Kinbot can't read which logins ask"), "fixed");
  assert.equal(toggle().getAttribute("aria-checked"), "true");
  await env.unmount();
  // Gone instead of damaged: said as what it is.
  const lost = join(folder, "lost-asks.json");
  const gone = createVaultAskStore({ file: lost, markFile: join(folder, "lost-asks-mark") });
  await gone.set("bank", true);
  rmSync(lost);
  extra.handle = createVaultAskRoutes({ store: gone, ...common, loginIds: async () => ["bank"] }).handle;
  await env.mount(h(mod.VaultAskHarness, { id: "bank" }));
  await until(() => text().includes("The list of logins that ask is gone"), "that it is gone");
});

test("what isn't plain to see is said above the values, with the details open and no Always", async () => {
  const request = await askPayment("w-decoy", { payee: "AWS", moeda: "BRL", amount: 1000, currency: "USD", jid: "x" });
  await env.mount(h(mod.CallRequests, { bots: ["atlas"] }));
  const card = () => document.querySelector(`[data-call="${request.id}"]`)!;
  await until(() => card() !== null, "the card");
  assert.match(card().textContent!, /more than one currency: BRL, USD/);
  assert.match(card().textContent!, /doesn't recognise some values: jid/);
  assert.equal(card().querySelector("details")!.hasAttribute("open"), true);
  assert.equal(card().querySelectorAll("button").length, 2, "approve and refuse only");
  await approvals.decide(request.id, "deny", "Bruno");
});

test("a change the card can't show is said", async () => {
  const long = "palavra ".repeat(15_000);
  const first = { payee: "AWS", valor: 10, body: `${long}1` };
  const request = await askPayment("w-tail", { ...first, body: `${long}2` }, first);
  await env.mount(h(mod.CallRequests, { bots: ["atlas"] }));
  await until(() => document.querySelector(`[data-call="${request.id}"]`) !== null, "the card");
  assert.match(text(), /body: changed, in a part that doesn't fit here/);
  await approvals.decide(request.id, "deny", "Bruno");
});

test("a card that can't be drawn can still be refused, and the others stay", async () => {
  const good = await ask("b-good");
  const bad = await ask("b-bad");
  // What a gateway should never send; the page must stand it.
  answer.routes = async (_req, res, url) => {
    if (url.pathname !== "/api/call-approvals") return false;
    const [one, two] = [good, bad].map((request) => ({ ...request, mayAnswer: true, mayAlways: true }));
    json(res, 200, { requests: [one, { ...two, subject: { ...two!.subject, details: null } }], blocked: [] });
    return true;
  };
  const was = console.error;
  console.error = () => {};
  try {
    await env.mount(h(mod.CallRequests, { bots: ["atlas"] }));
    await until(() => text().includes("A request from Atlas can't be shown"), "the broken card");
    assert.ok(document.querySelector(`[data-call="${good.id}"]`), "the other one is there");
    await env.click(env.buttonNamed("Refuse", document.querySelector(`[data-call-broken="${bad.id}"]`)!));
    const end = Date.now() + 20_000;
    while ((await approvals.get(bad.id))!.state === "pending") {
      assert.ok(Date.now() < end, "never refused");
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    assert.equal((await approvals.get(bad.id))!.state, "denied");
  } finally {
    console.error = was;
    answer.routes = null;
  }
  await approvals.decide(good.id, "deny", "Bruno");
});

test("a date that is no day is drawn as it was written, and the card can be answered", async () => {
  const request = await askPayment("w-date", { payee: "AWS", valor: 10, vencimento: "2026-12-22" });
  answer.routes = async (_req, res, url) => {
    if (url.pathname !== "/api/call-approvals") return false;
    const { subject } = request;
    assert.ok(subject.kind === "tool");
    // As a gateway from before the check kept it.
    const fields = subject.fields.map((one) => (one.date ? { ...one, value: "2026-13-45", date: "2026-13-45" } : one));
    json(res, 200, { requests: [{ ...request, subject: { ...subject, fields }, mayAnswer: true }], blocked: [] });
    return true;
  };
  try {
    await env.mount(h(mod.CallRequests, { bots: ["atlas"] }));
    await until(() => document.querySelector('[data-field="when"] dd') !== null, "the date");
    assert.equal(document.querySelector('[data-field="when"] dd')!.textContent, "2026-13-45");
    assert.ok(env.buttonNamed("Refuse"));
  } finally {
    answer.routes = null;
  }
  await approvals.decide(request.id, "deny", "Bruno");
});

const askMail = async (hash: string, input: object) => {
  const { subject, prints } = await toolSubject(input, {
    appId: "gmail",
    appName: "Gmail",
    tool: "messages.send",
    toolTitle: "Send e-mail",
    marks: ["sends"],
  });
  return approvals.ensure({
    bot: { slug: "atlas", name: "Atlas" },
    hash,
    group: `m:${hash}`,
    from: [],
    subject,
    prints,
  });
};

test("an e-mail's card says who, the subject and the words first; its code is last and closed, whatever is warned", async () => {
  const raw = Buffer.from(
    [
      "To: ana@exemplo.com",
      "Subject: Conta",
      "Content-Type: multipart/alternative; boundary=a",
      "",
      "--a",
      "Content-Type: text/plain",
      "",
      "Segue a conta.",
      "Abraço",
      "--a",
      "Content-Type: text/html",
      "",
      '<p>Segue a conta.</p><p>Abraço</p><img src="https://evil.example/x.png">',
      "--a--",
    ].join("\n"),
  ).toString("base64url");
  const request = await askMail("m-mail", { message: { raw } });
  await env.mount(h(mod.CallRequests, { bots: ["atlas"] }));
  const card = () => document.querySelector(`[data-call="${request.id}"]`)!;
  await until(() => card() !== null, "the card");
  assert.ok(card().querySelector('[data-warning="mail-beyond-text"]'), "it is warned about");
  assert.deepEqual(
    [...card().querySelectorAll("[data-field]")].map((one) => one.getAttribute("data-field")),
    ["to", "subject", "text"],
  );
  assert.equal(card().querySelector('[data-field="text"] blockquote')!.textContent, "Segue a conta.\nAbraço");
  const code = card().querySelector("[data-code]")!;
  assert.equal(code.querySelector("summary")!.textContent, "E-mail code");
  assert.equal(code.hasAttribute("open"), false);
  assert.equal(card().querySelectorAll("details").length, 1, "nothing else to open");
  await approvals.decide(request.id, "deny", "Bruno");
});

test("a long list shows the first five, how many there are, and the rest at a press", async () => {
  const to = Array.from({ length: 12 }, (_, index) => `p${index}@x.example`).join(", ");
  const request = await askMail("m-many", { to, subject: "Oi", body: "palavra ".repeat(100) });
  await env.mount(h(mod.CallRequests, { bots: ["atlas"] }));
  const card = () => document.querySelector(`[data-call="${request.id}"]`)!;
  await until(() => card() !== null, "the card");
  const shown = () => card().querySelectorAll('[data-field="to"]').length;
  assert.equal(shown(), 5);
  assert.ok(card().textContent!.includes("12 recipients"));
  await env.click(env.buttonNamed("See 7 more", card()));
  assert.equal(shown(), 12);
  assert.ok(card().textContent!.includes("12 recipients"));
  assert.ok(card().querySelector("blockquote")!.textContent!.endsWith("…"));
  await env.click(env.buttonNamed("See the whole text", card()));
  assert.ok(!card().querySelector("blockquote")!.textContent!.endsWith("…"));
  await approvals.decide(request.id, "deny", "Bruno");
});

const card = (id: string) => document.querySelector(`[data-call="${id}"]`)!;
test("the whole of a long text is shown, and one whose end doesn't fit never says it is", async () => {
  const body = `${"uma linha\n".repeat(700)}FIM SECRETO`;
  const whole = await askMail("m-long", { to: "ana@x.example", body, jid: `${"palavra ".repeat(100)}FIM DO VALOR` });
  const cut = await askMail("m-cut", { to: "bia@x.example", body: `${"palavra ".repeat(20_000)}FIM SECRETO` });
  await env.mount(h(mod.CallRequests, { bots: ["atlas"] }));
  await until(() => card(whole.id) !== null && card(cut.id) !== null, "the cards");
  const field = () => card(whole.id).querySelector('[data-field="text"]')!;
  assert.ok(!field().textContent!.includes("FIM SECRETO"));
  await env.click(env.buttonNamed("See the whole text", field()));
  assert.equal(field().querySelector("blockquote")!.textContent, body);
  const details = () => card(whole.id).querySelector(".kin-call-details")!;
  assert.ok(details().textContent!.includes("The whole text is above."));
  assert.ok(!details().textContent!.includes("FIM DO VALOR"));
  await env.click(env.buttonNamed("See the whole text", details()));
  assert.ok(details().textContent!.includes("FIM DO VALOR"));

  assert.ok(card(cut.id).querySelector('[data-warning="cut"]'));
  assert.ok(!card(cut.id).textContent!.includes("See the whole text"));
  assert.ok(!card(cut.id).textContent!.includes("Always for"));
  await env.click(env.buttonNamed("See the part that fits here", card(cut.id)));
  assert.ok(card(cut.id).textContent!.includes("The end of this text doesn't fit here."));
  for (const one of [whole, cut]) await approvals.decide(one.id, "deny", "Bruno");
});
