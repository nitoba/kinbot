// (#67) Details › Access, the masked secret with Show, and the isolation criteria card, on the rendered components against a
// gateway that answers like the real one (the answers are built by the server's own `buildAccessView` over a real plan).
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { after, afterEach, beforeEach, test } from "node:test";
import { MessageChannel } from "node:worker_threads";
import { Window } from "happy-dom";
import { buildAccessView } from "../../server/access-view.mts";
import { isolationPlan } from "../../server/isolation.mts";
import { evaluateCriteria } from "../../shared/isolation-default.mts";
import { buildOnce, domWindow, entryChunk } from "./support.mts";

const channels = [];
globalThis.MessageChannel = class extends MessageChannel {
  constructor() {
    super();
    channels.push(this);
  }
};
const window = domWindow(new Window({ url: "http://access-tab.test", width: 1024, height: 800 }));
for (const key of [
  "window",
  "document",
  "navigator",
  "HTMLElement",
  "Element",
  "Node",
  "Event",
  "MouseEvent",
  "KeyboardEvent",
  "localStorage",
  "requestAnimationFrame",
  "cancelAnimationFrame",
  "ResizeObserver",
  "IntersectionObserver",
]) {
  Object.defineProperty(globalThis, key, { configurable: true, value: window[key] });
}
globalThis.getComputedStyle = window.getComputedStyle.bind(window);
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
window.HTMLElement.prototype.getClientRects = function (this: HTMLElement) {
  return (this.hidden ? [] : [{ width: 32, height: 32 }]) as unknown as DOMRectList;
};

const src = fileURLToPath(new URL("../src/", import.meta.url));
const bundle = await buildOnce({
  configFile: false,
  logLevel: "silent",
  define: { "process.env.NODE_ENV": '"development"' },
  plugins: [
    {
      name: "access-tab-entry",
      resolveId: (id) => (id.endsWith("virtual:access-tab") ? "\0access-tab" : undefined),
      load: (id) =>
        id === "\0access-tab"
          ? `export { createElement, act } from "react";
             export { createRoot } from "react-dom/client";
             export { AccessTab } from ${JSON.stringify(`${src}components/kinbot/AccessTab.tsx`)};
             export { IsolationCriteria } from ${JSON.stringify(`${src}components/kinbot/IsolationCriteria.tsx`)};
             export { MaskedText } from ${JSON.stringify(`${src}components/kinbot/SecretMark.tsx`)};
             export { RichMarkdown } from ${JSON.stringify(`${src}components/RichMarkdown.tsx`)};
             export { useApp } from ${JSON.stringify(`${src}store.ts`)};`
          : undefined,
    },
  ],
  ssr: { noExternal: true },
  build: { ssr: "virtual:access-tab", write: false },
});
const testDir = await mkdtemp(join(tmpdir(), "access-tab-"));
const testEntry = join(testDir, "components.mjs");
await writeFile(testEntry, entryChunk(bundle).code);
const {
  createElement: h,
  act,
  createRoot,
  AccessTab,
  IsolationCriteria,
  MaskedText,
  RichMarkdown,
  useApp,
} = await import(pathToFileURL(testEntry).href);
after(async () => {
  for (const channel of channels) {
    channel.port1.close();
    channel.port2.close();
  }
  await window.happyDOM.close();
  await rm(testDir, { recursive: true });
});

// The plan is built with the host's own paths, as the gateway builds it (`\` on Windows), so the page shows `~\.kinbot` there.
const HOME = resolve("/home/sam");
const under = (...parts: string[]) => join(HOME, ...parts);
/** `~/a/b` as the page shows it on this host, escaped for a pattern. */
const tilde = (rest: string) => ("~" + rest.split("/").join(sep)).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const SEP = sep === "/" ? "/" : "\\\\";
const plan = isolationPlan({
  home: HOME,
  kinbotHome: under(".kinbot"),
  botsRoot: under(".kinbot", "bots"),
  vaultFile: under(".kinbot", "vault.enc"),
  vaultKeyFile: under(".kinbot", ".vault-key"),
  t3TokenFile: under(".kinbot", "t3-token"),
  runtimeDir: resolve("/run/user/1000"),
});
const bot = { slug: "atlas", name: "Atlas", workspaceRoot: under(".kinbot", "bots", "atlas") };
const facts = { enabled: true, supported: true, active: true, error: null };
const view = (over = {}) =>
  buildAccessView({
    plan,
    bot,
    isolation: facts,
    platform: "linux",
    vault: { logins: 3, tokens: 0 },
    executor: false,
    ...over,
  });
const rules = {
  atlas: [
    { id: "r1", effect: "never", scope: { type: "command", prefix: "rm -rf" }, createdAt: "2026-12-09T00:00:00.000Z" },
    {
      id: "r2",
      effect: "allow",
      scope: { type: "command", prefix: "git status" },
      createdAt: "2026-12-09T00:00:00.000Z",
    },
  ],
};
const ID = "0123456789ab";
const mark = `⟦••••••••·${ID}⟧`;

let root,
  host,
  answers: unknown[],
  calls: { url: string; init?: RequestInit }[],
  reveal: () => Response | Promise<Response>,
  criteria: unknown,
  sessions: unknown;
beforeEach(() => {
  sessions = { checked: true, sessions: [] };
  answers = [view()];
  calls = [];
  criteria = evaluateCriteria({
    platform: "linux",
    supported: true,
    enabled: false,
    active: false,
    error: null,
    since: null,
    now: Date.now(),
    masking: { running: true, known: 4 },
  });
  reveal = () => Response.json({ value: "hunter2-secret", ttlMs: 10_000 });
  globalThis.fetch = async (url, init: RequestInit = {}) => {
    calls.push({ url: String(url), init });
    if (url === "/api/bots/atlas/access") return Response.json(answers.length > 1 ? answers.shift() : answers[0]);
    if (url === "/api/approval-rules") return Response.json({ rules });
    if (url === "/api/approval-decisions") return Response.json({ decisions: {} });
    if (url === "/api/secrets/reveal") return reveal();
    if (url === "/api/isolation/sessions") return Response.json(sessions);
    if (url === "/api/isolation/criteria") return Response.json(criteria);
    return Response.json({});
  };
  useApp.setState({
    bots: {},
    machines: [{ environmentId: "here", label: "This computer", local: true, status: "online" }],
    settings: { autoReview: true, rules: { alwaysAsk: [] } },
    executorUrl: null,
    toast: null,
    detailsTab: "access",
  });
  host = document.createElement("main");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.replaceChildren();
});
const render = (element) => act(async () => root.render(element));
const settle = () =>
  act(async () => {
    await new Promise((done) => setTimeout(done, 20));
  });
const text = () => host.textContent.replace(/​/g, "");
const button = (label: string) =>
  [...host.querySelectorAll("button")].find((el) =>
    (el.textContent + (el.getAttribute("aria-label") ?? "")).includes(label),
  );
const click = async (el) => {
  assert.ok(el, "the control exists");
  await act(async () => el.click());
};

test("isolation on: the sandbox card, the folders with their tags, what is locked and hidden, network, vault, and the level with its rules", async () => {
  useApp.setState({ executorUrl: "https://executor.test" });
  answers = [view({ executor: true })];
  await render(h(AccessTab, { bot }));
  await settle();
  const t = text();
  assert.match(t, /Atlas runs in its own sandbox/);
  assert.match(t, /Its commands write only where listed here and can't read what's hidden/);
  assert.match(t, /It can still read the rest of your files/);
  assert.doesNotMatch(t, /reaches only|its own folder/i, "no promise of 'only'");
  assert.match(t, /Reads: the rest of your files, except what's hidden/);
  assert.match(t, new RegExp(tilde("/.kinbot/bots/atlas")));
  assert.match(
    t,
    new RegExp(tilde("/.kinbot/bots/.botapp")),
    "the one shared folder in the bots' folder, not the folder itself",
  );
  assert.doesNotMatch(t, new RegExp(`${tilde("/.kinbot/bots")}(?!${SEP})`));
  assert.equal([...host.querySelectorAll(".kin-acc-tag")].filter((el) => el.textContent === "read & write").length, 1);
  assert.match(t, /Hidden: your keys, the engine's data, other bots, and 8 more/);
  assert.match(t, /This bot can read your SSH keys \(~\/\.ssh\)/);
  assert.match(t, /Conversations: its own, and it can message another bot\s*own/);
  assert.doesNotMatch(t, /Git over SSH|Your own T3 sessions/);
  assert.match(t, /Read-only: your settings, shell start-up and \d+ more places/);
  assert.match(t, /Any website/);
  assert.match(t, /Connected apps · through Kinbot/);
  assert.match(t, /Vault · 3 logins it can fill/);
  assert.match(t, /Auto-review: asks before risky things/);
  assert.match(t, /Never: rm -rf/);
  assert.match(t, /Always: git status/);
  assert.ok(!t.includes(HOME), "no absolute home path reaches the page");
});

test("(#306) the Vault row opens the items the bot may use; turning one off saves the others, and the row counts them", async () => {
  const items: Record<string, unknown>[] = [
    { id: "id-a", type: "login", title: "Bank", domain: "bank.example", username: "me", hasPassword: true },
    { id: "id-b", type: "login", title: "API", domain: "api.example", hasPassword: true, botCanRead: true },
    { id: "id-c", type: "contact", title: "Sam" },
  ];
  const fallback = globalThis.fetch;
  const puts: unknown[] = [];
  globalThis.fetch = async (url, init: RequestInit = {}) => {
    if (url === "/api/vault") return Response.json({ items });
    if (url === "/api/bots/atlas/vault" && init.method === "PUT") {
      const sent = JSON.parse(String(init.body));
      puts.push(sent);
      // The bot saved a login while the dialog was open: the gateway keeps it, the dialog never listed it.
      items.push({ id: "id-d", type: "login", title: "Shop", domain: "shop.example", hasPassword: true });
      return Response.json({ items: [...sent.items, "id-d"] });
    }
    if (url === "/api/bots/atlas/vault") return Response.json({ items: "all" });
    return fallback(url, init);
  };
  await render(h(AccessTab, { bot }));
  await settle();
  await click(button("Vault · 3 logins it can fill"));
  await settle();
  const dialog = document.querySelector("[data-vault-choice]")!;
  assert.ok(dialog, "the choice opens");
  assert.match(dialog.textContent!, /Every item, new ones too/);
  assert.match(dialog.textContent!, /Bank.*bank\.example · me/);
  assert.match(dialog.textContent!, /API.*token/);
  assert.match(dialog.textContent!, /Sam\s*Contact/);
  const switches = [...dialog.querySelectorAll('[role="switch"]')];
  assert.deepEqual(
    switches.map((el) => el.getAttribute("aria-checked")),
    ["true", "true", "true", "true"],
    "every item, from the gateway's 'all'",
  );
  await click(dialog.querySelector('[data-item="id-a"] [role="switch"]'));
  assert.equal(switches[0]!.getAttribute("aria-checked"), "false", "no longer every item");
  await click([...dialog.querySelectorAll("button")].find((el) => el.textContent === "Save"));
  await settle();
  assert.deepEqual(puts, [{ items: ["id-b", "id-c"], shown: ["id-a", "id-b", "id-c"] }], "with the items it listed");
  assert.equal(document.querySelector("[data-vault-choice]"), null, "closed once saved");
  assert.match(text(), /Vault · 2 logins it can fill · 1 token it can read/, "the one it saved meanwhile counts");
});

test("the hidden line opens in place into the groups the plan makes, and closes again", async () => {
  await render(h(AccessTab, { bot }));
  await settle();
  const head = button("Hidden:");
  assert.equal(head.getAttribute("aria-expanded"), "false");
  const body = host.querySelector(".kin-acc-fold[data-open], .kin-acc-fold")!;
  assert.ok(!body.hasAttribute("data-open"));
  await click(head);
  assert.equal(head.getAttribute("aria-expanded"), "true");
  assert.ok(host.querySelector(".kin-acc-fold[data-open]"));
  for (const label of [
    "Kinbot's keys and settings",
    "The engine's data and transcripts",
    "Other bots' folders",
    "Kinbot's database, logs and deleted bots",
    "Browser cookies and passwords",
    "Your GPG keys and AWS sign-in",
    "Your own Claude and Codex history",
  ])
    assert.match(text(), new RegExp(label.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
  await click(head);
  assert.equal(head.getAttribute("aria-expanded"), "false");
});

test("a bot made from a project: the owner's own sessions there lose the GPG keys and the AWS sign-in too, and the tab says so", async () => {
  answers = [view({ bot: { ...bot, workspaceRoot: under("site"), adopted: true } })];
  await render(h(AccessTab, { bot }));
  await settle();
  assert.match(
    text(),
    /Your own sessions in this project, outside Kinbot, can't use your GPG keys or AWS sign-in either/,
  );
});

test("#306: a bot made from a project reaches only the conversation it runs in, and the tab says so", async () => {
  answers = [view({ bot: { ...bot, workspaceRoot: under("site"), adopted: true }, conversations: "thread" })];
  await render(h(AccessTab, { bot }));
  await settle();
  assert.match(text(), /Conversations: only the one it runs in\s*this one/);
});

test("#167, #164: a bot whose settings Kinbot couldn't harden says so, and the profiles kept elsewhere are named", async () => {
  answers = [view()];
  await render(h(AccessTab, { bot }));
  await settle();
  assert.doesNotMatch(text(), /Claude's own sandbox isn't set up/);
  assert.match(text(), /one kept somewhere else \(--user-data-dir\) or more than two folders deep stays readable/);
  await act(async () => root.unmount());
  root = createRoot(host);
  answers = [view({ hardened: false })];
  await render(h(AccessTab, { bot }));
  await settle();
  assert.match(text(), /Claude's own sandbox isn't set up for this bot/);
});

const sent = () =>
  calls.filter(({ url }) => url === "/api/bots/atlas/containers").map(({ init }) => JSON.parse(String(init.body)));
const toggle = () => host.querySelector('[data-containers] [role="switch"]')!;
const inDialog = (label: string) =>
  [...document.querySelectorAll('[role="dialog"] button')].find((el) => el.textContent.trim() === label);

test("Podman and Docker: hidden, allowed after a question that says what it gives, and hidden again", async () => {
  const base = globalThis.fetch;
  let refuse = true;
  globalThis.fetch = async (url, init: RequestInit = {}) => {
    if (url !== "/api/bots/atlas/containers") return base(url, init);
    calls.push({ url: String(url), init });
    if (refuse) return Response.json({ error: "Not now" }, { status: 500 });
    return Response.json({ allowed: JSON.parse(String(init.body)).allowed });
  };
  await render(h(AccessTab, { bot }));
  await settle();
  assert.match(text(), /Podman and DockerHidden from this bot\./);
  assert.equal(toggle().getAttribute("aria-checked"), "false");
  await click(toggle());
  assert.match(document.querySelector('[role="dialog"]')!.textContent, /Atlas will be able to leave the sandbox/);
  await click(inDialog("Cancel"));
  assert.deepEqual(sent(), [], "nothing is sent until it is confirmed");
  await click(toggle());
  await click(inDialog("Let it leave the sandbox"));
  await settle();
  assert.equal(useApp.getState().toast !== null, true, "a failure says so");
  assert.equal(toggle().getAttribute("aria-checked"), "false");
  refuse = false;
  await click(toggle());
  await click(inDialog("Let it leave the sandbox"));
  await settle();
  assert.equal(document.querySelector('[role="dialog"]') === null, true);
  assert.match(text(), /Allowed: Atlas can leave the sandbox from its next session/);
  assert.equal(toggle().getAttribute("aria-checked"), "true");
  await click(toggle());
  await settle();
  assert.equal(toggle().getAttribute("aria-checked"), "false", "hiding them again asks nothing");
  assert.deepEqual(sent(), [
    { allowed: true, confirmed: true },
    { allowed: true, confirmed: true },
    { allowed: false },
  ]);
});

test("Podman and Docker: the tab follows the gateway, and has no switch for a bot that isn't isolated", async () => {
  answers = [view({ containers: true })];
  await render(h(AccessTab, { bot }));
  await settle();
  assert.equal(host.querySelector('[data-containers="allowed"]') !== null, true);
  assert.match(text(), /and 6 more/, "they leave the hidden list");
  for (const over of [
    { isolation: { supported: true, enabled: false, active: false, error: null } },
    { bot: { ...bot, uncovered: "codex" } },
  ]) {
    await act(async () => root.unmount());
    root = createRoot(host);
    answers = [view(over)];
    await render(h(AccessTab, { bot }));
    await settle();
    assert.equal(host.querySelector("[data-containers]") === null, true);
  }
});

test("a bot on Codex isn't shown as sandboxed", async () => {
  answers = [view({ bot: { ...bot, uncovered: "codex" } })];
  await render(h(AccessTab, { bot }));
  await settle();
  assert.match(text(), /Not isolated/);
  assert.match(text(), /Bots on Codex aren't covered yet\. Atlas runs as you here/);
  assert.match(text(), /Everything you can open/);
  assert.match(text(), /Nothing is hidden(?! while)/);
  assert.doesNotMatch(text(), /in its own sandbox|GPG keys/);
});

test("isolation off: 'Atlas runs as you' in amber with Turn on isolation, which opens Settings › Permissions", async () => {
  answers = [view({ isolation: { supported: true, enabled: false, active: false, error: null } })];
  await render(h(AccessTab, { bot }));
  await settle();
  const card = host.querySelector(".kin-acc-card")!;
  assert.equal(card.getAttribute("data-tone"), "warn");
  assert.match(card.textContent, /Atlas runs as you/);
  assert.match(card.textContent, /It can read and change what you can, your other bots' folders included/);
  assert.match(
    card.textContent,
    /Turn on isolation to hide Kinbot's secrets from it and limit where its commands write/,
  );
  assert.doesNotMatch(card.textContent, /its own folder/);
  assert.doesNotMatch(text(), /Reads: the rest of your files/, "off: it isn't a sandboxed read");
  assert.match(text(), /Everything you can open/);
  assert.match(text(), /Nothing is hidden while isolation is off/);
  assert.match(text(), /This bot can read your SSH keys/, "off: it reads them too");
  assert.match(text(), /Reaches every conversation on this computer/);
  await click(button("Turn on isolation"));
  assert.equal(useApp.getState().page, "settings");
  assert.equal(useApp.getState().settingsSection, "permissions");
});

test("isolation on but T3 not launching the sandbox yet: the hidden and read-only lists say they are not in force yet", async () => {
  answers = [view({ isolation: { supported: true, enabled: true, active: false, error: null } })];
  await render(h(AccessTab, { bot }));
  await settle();
  assert.match(text(), /Isolation is on, but Kinbot's engine isn't using it yet/);
  assert.match(text(), /Hidden once Kinbot's engine uses the sandbox: your keys/);
  assert.match(text(), /Read-only once Kinbot's engine uses the sandbox/);
  assert.match(text(), /except what's to be hidden/);
  assert.equal(host.querySelectorAll(".kin-acc-fold[data-pending]").length, 2);
  assert.doesNotMatch(text(), /can't read what's hidden/);
});

test("a computer that can't isolate says so with the reason: a Mac whose sandbox-exec won't start, and a Linux without bubblewrap", async () => {
  answers = [
    view({
      platform: "darwin",
      isolation: {
        supported: false,
        reason: "sandbox-exec cannot start here.",
        enabled: false,
        active: false,
        error: null,
      },
    }),
  ];
  await render(h(AccessTab, { bot }));
  await settle();
  assert.match(text(), /Isolation isn't available here/);
  assert.match(text(), /sandbox-exec cannot start here\./);
  assert.doesNotMatch(text(), /macOS yet/);
  await act(async () => root.unmount());
  root = createRoot(host);
  answers = [
    view({
      isolation: { supported: false, reason: "Install bubblewrap.", enabled: false, active: false, error: null },
    }),
  ];
  await render(h(AccessTab, { bot }));
  await settle();
  assert.match(text(), /Isolation isn't available here/);
  assert.match(text(), /Install bubblewrap/);
});

test("a bot on another computer: 'Access is set on <computer>', and the gateway isn't asked", async () => {
  useApp.setState({
    machines: [
      { environmentId: "here", label: "This computer", local: true, status: "online" },
      { environmentId: "srv", label: "nitoba-server", local: false, status: "online" },
    ],
  });
  await render(h(AccessTab, { bot: { ...bot, activeEnvironmentId: "srv" } }));
  await settle();
  assert.match(text(), /Access is set on nitoba-server/);
  assert.match(text(), /Open Kinbot there to see and change what Atlas can reach/);
  assert.ok(!calls.some((call) => call.url.endsWith("/access")), "nothing was asked of this gateway");
});

test("before the first answer the tab shows placeholders, and a read that fails says so", async () => {
  const held: { release: (value: Response) => void } = { release: () => {} };
  globalThis.fetch = (url) =>
    url === "/api/bots/atlas/access"
      ? new Promise<Response>((answer) => {
          held.release = answer;
        })
      : Promise.resolve(Response.json({ rules: {} }));
  await render(h(AccessTab, { bot }));
  assert.ok(host.querySelector("[role=status][aria-label^='Loading']"), "the shimmer is there");
  await act(async () => held.release(Response.json({ error: "T3 isn't answering" }, { status: 502 })));
  await settle();
  assert.match(host.querySelector("[role=alert]")!.textContent, /T3 isn't answering/);
});

test("a folder that appeared elsewhere comes in marked new on the next read, and an unchanged read marks nothing", async () => {
  answers = [view(), view({ plan: { ...plan, writableDirs: [...plan.writableDirs, under("Documents", "clientes")] } })];
  await render(h(AccessTab, { bot }));
  await settle();
  assert.equal(host.querySelectorAll("[data-new]").length, 0, "the first read marks nothing");
  await act(async () => {
    window.dispatchEvent(new window.Event("focus"));
  });
  await settle();
  const fresh = [...host.querySelectorAll("[data-new]")];
  assert.equal(fresh.length, 1);
  assert.match(fresh[0]!.textContent.replace(/\u200b/g, ""), new RegExp(tilde("/Documents/clientes")));
  assert.match(fresh[0]!.textContent, /new · read only$/);
});

test("the level row goes to the Details tab, where the level is changed", async () => {
  useApp.setState({ detailsTab: "access" });
  await render(h(AccessTab, { bot }));
  await settle();
  await click(button("Auto-review"));
  assert.equal(useApp.getState().detailsTab, "details");
});

// ---- the masked secret ----

test("a masked secret draws as dots with an eye, never the value, and a text with no mark comes back as it is", async () => {
  await render(h(MaskedText, { text: `Logged in with the password ${mark}` }));
  assert.match(host.textContent, /Logged in with the password/);
  const secret = host.querySelector("[data-testid=secret-mark]")!;
  assert.equal(secret.getAttribute("data-state"), "hidden");
  assert.equal(secret.querySelector(".kin-secret-dots")!.textContent, "••••••••");
  assert.ok(!secret.querySelector("[data-testid=secret-value]"));
  await render(h("p", null, h(MaskedText, { text: "plain" })));
  assert.equal(host.textContent, "plain");
  assert.equal(host.querySelectorAll("[data-testid=secret-mark]").length, 0);
});

test("Show asks the gateway for that mark's value, shows it, and hides it again when the 10 seconds are up", async () => {
  const waits: { fn: () => void; ms: number }[] = [];
  const real = window.setTimeout;
  window.setTimeout = ((fn: () => void, ms: number) => {
    waits.push({ fn, ms });
    return waits.length;
  }) as typeof window.setTimeout;
  try {
    await render(h(MaskedText, { text: `pw ${mark}` }));
    await click(host.querySelector(".kin-secret-eye"));
    await act(async () => {
      await Promise.resolve();
    });
    const ask = calls.find((call) => call.url === "/api/secrets/reveal")!;
    assert.equal(ask.init!.method, "POST");
    assert.deepEqual(JSON.parse(String(ask.init!.body)), { id: ID });
    assert.equal(host.querySelector("[data-testid=secret-value]")!.textContent, "hunter2-secret");
    assert.equal(host.querySelector("[data-testid=secret-mark]")!.getAttribute("data-state"), "shown");
    const hide = waits.find((wait) => wait.ms === 10_000);
    assert.ok(hide, "it hides after 10 seconds");
    await act(async () => hide.fn());
    assert.equal(host.querySelector("[data-testid=secret-mark]")!.getAttribute("data-state"), "leaving");
    const fade = waits.filter((wait) => wait.ms === 160).at(-1)!;
    await act(async () => fade.fn());
    assert.ok(!host.querySelector("[data-testid=secret-value]"), "the value is gone from the page");
    assert.ok(!host.textContent.includes("hunter2-secret"));
  } finally {
    window.setTimeout = real;
  }
});

test("a value the gateway can't show any more says so and stays hidden; one inside a button has no Show", async () => {
  reveal = () => Response.json({ error: "Kinbot can't show this one any more.", code: "gone" }, { status: 404 });
  await render(h(MaskedText, { text: mark }));
  await click(host.querySelector(".kin-secret-eye"));
  await settle();
  assert.match(host.querySelector("[role=status]")!.textContent, /can't show this one any more/);
  assert.ok(!host.querySelector("[data-testid=secret-value]"));
  await render(h(MaskedText, { text: mark, interactive: false }));
  assert.ok(!host.querySelector(".kin-secret-eye"));
  assert.equal(host.querySelector(".kin-secret-dots")!.textContent, "••••••••");
});

test("leaving the page drops the value: unmounting while it is shown leaves nothing behind", async () => {
  await render(h(MaskedText, { text: mark }));
  await click(host.querySelector(".kin-secret-eye"));
  await settle();
  assert.ok(host.textContent.includes("hunter2-secret"));
  await act(async () => root.unmount());
  assert.equal(host.textContent, "");
  root = createRoot(host);
});

test("a chat message's text and inline code draw their marks as secrets", async () => {
  await render(
    h(
      RichMarkdown,
      null,
      `Logged in with the password ${mark} today.\n\nRun \`echo ${mark}\` now.\n\n\`\`\`sh\ncurl -H "Authorization: ${mark}"\n\`\`\``,
    ),
  );
  await settle();
  const inParagraph = host.querySelectorAll("p [data-testid=secret-mark]");
  assert.equal(inParagraph.length, 2, "the sentence and the inline code each get theirs");
  assert.ok(!host.textContent.includes("hunter2"));
  assert.match(host.textContent, /Logged in with the password/);
  assert.ok(!host.textContent.includes(mark.slice(0, 6) + "x"), "no stray text of the plugin's");
});

// ---- Settings: when it turns on by default ----

test("the criteria card: each criterion with its state and what the gateway read, and the count under it", async () => {
  await render(h(IsolationCriteria, { key: "a" }));
  await settle();
  const rows = [...host.querySelectorAll(".kin-crit-row")];
  assert.equal(rows.length, 5);
  assert.deepEqual(
    rows.map((row) => row.getAttribute("data-state")),
    ["met", "met", "met", "pending", "met"],
  );
  assert.match(rows[0]!.textContent, /Every gap in ISOLATION\.md closed or tracked/);
  assert.match(rows[3]!.textContent, /Two weeks on with no broken bot on Linux/);
  assert.match(rows[3]!.textContent, /Off here: turn isolation on to start the count/);
  assert.match(rows[4]!.textContent, /macOS has its own sandbox/);
  assert.match(
    host.querySelector(".kin-crit-foot")!.textContent,
    /4 of 5 · new installs still start with isolation off/,
  );
  // Read again when the switch changes.
  criteria = evaluateCriteria({
    platform: "linux",
    supported: true,
    enabled: true,
    active: true,
    error: null,
    since: new Date(Date.now() - 3 * 86_400_000).toISOString(),
    now: Date.now(),
    masking: { running: true, known: 4 },
  });
  await render(h(IsolationCriteria, { key: "b" }));
  await settle();
  assert.match(host.querySelectorAll(".kin-crit-row")[3]!.textContent, /On for 3 days of 14/);
});

test("on a Mac the isolated bot's tab says its SSH keys are hidden, and ssh still works through the agent", async () => {
  answers = [view({ platform: "darwin" })];
  await render(h(AccessTab, { bot }));
  await settle();
  assert.match(text(), /On a Mac this bot can't read your SSH keys/);
  assert.doesNotMatch(text(), /This bot can read your SSH keys/);
});

test("Vault items: a bot that goes without one only still takes in the new ones, unless the owner says otherwise", async () => {
  const items = ["a", "b"].map((id) => ({ id, type: "login", title: id, domain: `${id}.test`, hasPassword: true }));
  const fallback = globalThis.fetch;
  const puts: unknown[] = [];
  globalThis.fetch = async (url, init: RequestInit = {}) => {
    if (url === "/api/vault") return Response.json({ items });
    if (url !== "/api/bots/atlas/vault") return fallback(url, init);
    if (init.method !== "PUT") return Response.json({ items: ["b"], later: true });
    puts.push(JSON.parse(String(init.body)));
    return Response.json({ items: ["b"] });
  };
  await render(h(AccessTab, { bot }));
  await settle();
  for (const off of [false, true]) {
    await click(button("Vault · "));
    await settle();
    const dialog = document.querySelector("[data-vault-choice]")!;
    assert.match(dialog.textContent!, /New items too/);
    if (off) await click(dialog.querySelectorAll('[role="switch"]')[1]);
    await click([...dialog.querySelectorAll("button")].find((el) => el.textContent === "Save"));
    await settle();
  }
  assert.deepEqual(puts, [
    { items: ["b"], shown: ["a", "b"], later: true },
    { items: ["b"], shown: ["a", "b"] },
  ]);
});
