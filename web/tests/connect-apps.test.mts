// Connect apps (delivery 8, frame "07 · Modal · Connect apps"). The real dialog mounted in happy-dom with Executor
// answered by the test: the title and sentence for the bot, the search beside the chips, a card per app that says who it
// is signed in as and opens as a whole, or offers Connect or Reconnect, and the foot with Done. Kinbot's tests cover the flows.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { after, afterEach, beforeEach, test } from "node:test";
import { moduleEnv } from "./harness.mts";

const env = await moduleEnv("connect-apps", (path) =>
  [
    `export { ConnectApps } from ${path("components/ConnectApps.tsx")};`,
    `export { appTone, appLine, appAction, loginsNote } from ${path("lib/kinbot/connectApps.ts")};`,
    `export { useApp } from ${path("store.ts")};`,
  ].join("\n"),
);
const { h, click, buttonNamed } = env;
const { ConnectApps, appTone, appLine, appAction, loginsNote, useApp } = env.mod as any;
const css = await readFile(new URL("../src/foundations.css", import.meta.url), "utf8");
after(() => env.close());

const account = (name: string, extra: Record<string, unknown> = {}) => ({
  id: name,
  name,
  linked: true,
  signIn: "saved",
  ...extra,
});
const app = (id: string, name: string, status: string, accounts: unknown[] = []) => ({
  id,
  slug: id,
  name,
  status,
  requirements: [{ id: "service", scope: "user", name: `${name} account`, cardinality: "many", accounts }],
});
const gmail = app("gmail", "Gmail", "connected", [account("nito@example.com")]);
const linear = app("linear", "Linear", "needs-connection", [account("Work", { signIn: "reconnect" })]);
const notion = app("notion", "Notion", "ready");
let backend: string;
beforeEach(() => {
  backend = "self-hosted";
  globalThis.fetch = (async (url: string) => {
    if (url === "/api/executor")
      return Response.json({
        configured: true,
        hasToken: true,
        backend,
        backupAvailable: false,
        connections: [gmail, linear, notion],
      });
    if (url.startsWith("/api/executor/catalog?"))
      return Response.json({
        entries: [
          { id: "slack", name: "Slack", description: "Team chat", icon: null, auth: ["oauth"], category: "chat" },
          { id: "gmail", name: "Gmail", description: "Email", icon: null, auth: ["oauth"], category: "email" },
        ],
      });
    throw new Error(`Unexpected request ${url}`);
  }) as typeof fetch;
  useApp.setState({
    bots: { atlas: { slug: "atlas", name: "Atlas", workspaceRoot: "/atlas", mainThreadId: "atlas-main" } },
    selected: "atlas",
    historicalBots: {},
    threads: {},
    dialog: null,
  });
});
afterEach(() => env.unmount());

const settle = () => env.act(async () => void (await new Promise((resolve) => setTimeout(resolve, 260))));
const open = async (onClose = () => {}) => {
  await env.mount(h(ConnectApps, { onClose }));
  await settle();
};
const card = (name: string) =>
  [...document.querySelectorAll<HTMLElement>(".apps-row")].find(
    (row) => row.querySelector(".apps-row-copy > span")!.textContent === name,
  )!;

test("the dialog is for this bot, in a sentence", async () => {
  await open();
  const title = document.querySelector(".bot-modal-title")!;
  assert.match(title.textContent!, /Connect apps/);
  assert.ok(title.querySelector(".kin-apps-to")!.textContent === " to Atlas");
  assert.match(
    document.querySelector(".kin-apps-note")!.textContent!,
    /Atlas can read and act in these apps\. If one asks you to sign in, you do it once\./,
  );
});

test("the search sits before the chips, in one bar", async () => {
  await open();
  const bar = document.querySelector(".kin-apps-bar")!;
  assert.deepEqual(
    [...bar.children].map((el) => el.className.split(" ")[0]),
    ["apps-search", "kin-strip"],
  );
  assert.ok(bar.querySelector('input[aria-label="Search apps"]'));
  assert.ok(bar.querySelector('[role="tab"]'), "the category chips are in it");
});

test("a connected app says who it is signed in as and is one card to open, with no button of its own", async () => {
  await open();
  const gmailCard = card("Gmail");
  assert.ok(gmailCard.dataset.tone === "connected");
  assert.ok(gmailCard.querySelector("small")!.textContent === "nito@example.com");
  assert.ok(!buttonNamed("Manage", gmailCard), "no Manage button: the card opens it");
  assert.ok(gmailCard.querySelector('button[aria-label="Open Gmail"]'));
  assert.match(document.querySelector(".connected-count")!.textContent!, /1 connected/);
});

test("an app whose sign-in ran out says so and offers Reconnect", async () => {
  await open();
  const linearCard = card("Linear");
  assert.ok(linearCard.dataset.tone === "reconnect");
  assert.ok(linearCard.querySelector("small")!.textContent === "Sign-in expired");
  assert.ok(buttonNamed("Reconnect", linearCard));
});

test("an app that is not connected is a plain Connect card", async () => {
  await open();
  const notionCard = card("Notion");
  assert.ok(notionCard.dataset.tone === "idle");
  assert.ok(buttonNamed("Connect", notionCard));
});

test("the card opens the app's page, as the row always did", async () => {
  await open();
  await click(card("Gmail").querySelector('button[aria-label="Open Gmail"]'));
  assert.ok(!document.querySelector(".kin-apps-bar"), "the list is replaced by the app");
});

test("the foot says where sign-ins are kept and Done closes", async () => {
  let closed = 0;
  await open(() => closed++);
  const foot = document.querySelector(".kin-apps-foot")!;
  assert.match(foot.textContent!, /Sign-ins stay on this machine/);
  await click(buttonNamed("Done", foot));
  assert.ok(closed === 1);
});

test("the foot is honest about a cloud Executor", async () => {
  backend = "cloud";
  await open();
  assert.match(document.querySelector(".kin-apps-foot")!.textContent!, /Sign-ins are kept by Executor/);
});

test("what a card says follows the app's accounts", () => {
  assert.ok(appTone(gmail) === "connected" && appTone(linear) === "reconnect" && appTone(notion) === "idle");
  assert.ok(appLine(gmail, "x") === "nito@example.com");
  assert.ok(appLine({ ...gmail, requirements: [] }, "x") === "Connected");
  assert.ok(appLine(notion, "Notes and docs") === "Notes and docs");
  assert.ok(appAction(gmail) === "Manage" && appAction(linear) === "Reconnect" && appAction(notion) === "Connect");
  assert.ok(loginsNote("cloud") !== loginsNote("self-hosted"));
});

test("the stylesheet makes cards on a desktop and leaves a phone's page alone", () => {
  for (const rule of [".kin-apps-bar", ".apps-row[data-tone=", ".kin-apps-foot"])
    assert.ok(css.includes(rule), `${rule} is styled`);
  assert.match(css, /\.kin-apps-bar \{\s*display: contents;/);
});

const indexCss = await readFile(new URL("../src/index.css", import.meta.url), "utf8");
/** The `order` a stylesheet gives the elements `selector` names exactly, or 0 (flex's own default) when it gives none. */
const orderOf = (sheet: string, selector: string) => {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const match = new RegExp(`(?:^|[\\s,}])${escaped}\\s*\\{[^}]*?\\border:\\s*(\\d+)`, "m").exec(sheet);
  return match ? Number(match[1]) : 0;
};

test("the foot is the last part of the dialog: its order is after the list the stylesheet puts third", async () => {
  // The dialog is a flex column whose parts are ordered by index.css; a foot with no order drew right under the search.
  const list = orderOf(indexCss, ".connect-apps-sheet .apps-catalog");
  const foot = orderOf(css, ".connect-apps-sheet > .kin-apps-foot");
  assert.ok(list > 0, `the list is ordered (${list})`);
  assert.ok(foot > list, `the foot (order ${foot}) comes after the list (order ${list})`);
  await open();
  const sheet = document.querySelector(".connect-apps-sheet")!;
  const parts = [...sheet.children].map((child) => child.className.split(/\s+/)[0]);
  assert.ok(
    parts.indexOf("kin-modal-foot") > parts.indexOf("apps-catalog"),
    "and it is after the list in the markup too",
  );
});

const buttonNames = (header: Element) =>
  [...header.querySelectorAll("button")].map((button) => button.getAttribute("aria-label"));

test("at the root there is one way out: the × on the right, and Back, when a caller has somewhere to go back to, is a chevron, not a second ×", async () => {
  await env.mount(h(ConnectApps, { onClose() {} }));
  await settle();
  assert.deepEqual(
    buttonNames(document.querySelector(".connect-apps-sheet .bot-modal-header")!).filter(
      (name) => name === "Close" || name === "Back",
    ),
    ["Close"],
    "Kinbot's Settings page passes no onBack: one ×",
  );
  await env.unmount();
  await env.mount(h(ConnectApps, { onClose() {}, onBack() {} }));
  await settle();
  const back = document.querySelector('.connect-apps-sheet .bot-modal-header button[aria-label="Back"]');
  assert.ok(back, "a caller with somewhere to go back to keeps its Back");
  assert.ok(back.querySelector("svg[data-icon=chevron-left]"), "drawn as a chevron");
});

test("Kinbot's Settings page opens Connect apps without a Back that would only close it", async () => {
  const source = await readFile(new URL("../src/components/kinbot/SettingsAccess.tsx", import.meta.url), "utf8");
  assert.match(source, /<ConnectApps onClose=\{\(\) => setApps\(false\)\} \/>/);
  assert.doesNotMatch(source, /<ConnectApps[^>]*onBack/);
});
