// fork: the sidebar's contents (Guide · Sidebar), driven the way a person sees them: the BOTS list with the live line and
// the count bubble of each bot, read from the thread shells the app holds; the section folding; "New bot".
// Never `assert.equal` on a DOM node: a failing one prints the whole tree.
import assert from "node:assert/strict";
import { after, afterEach, test } from "node:test";
import { forkEnv } from "./fork-harness.mts";

type Store = { getState: () => Record<string, unknown>; setState: (patch: object) => void };
const env = await forkEnv<{ BotsSection: unknown; useApp: Store }>(
  "sidebar-ui",
  (path) => `export { BotsSection } from ${path("components/fork/SidebarBots.tsx")};
             export { useApp } from ${path("store.ts")};`,
);
const { h, mod } = env;
after(() => env.close());
afterEach(async () => {
  await env.unmount();
  mod.useApp.setState({ threads: {}, threadData: {}, selected: null, selectedThreadId: null, dialog: null });
});

const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();
const bot = (slug: string, name: string, extra: Record<string, unknown> = {}) => ({
  slug,
  name,
  projectId: `p-${slug}`,
  mainThreadId: `${slug}-main`,
  shape: "ball",
  color: "green",
  ...extra,
});
/** A read chat that finished a few minutes ago; `extra` says what it is doing instead. */
const chat = (id: string, projectId: string, title: string, extra: Record<string, unknown> = {}, main = false) => ({
  id,
  projectId,
  title,
  archivedAt: null,
  pinnedAt: null,
  createdAt: ago(60 * 24),
  updatedAt: ago(5),
  latestUserMessageAt: ago(6),
  latestRunCompletedAt: ago(5),
  lastVisitedAt: ago(1),
  latestVisibleMessage: { id: `${id}-m`, role: "assistant", text: `last words of ${title}`, updatedAt: ago(5) },
  lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: id },
  tags: main ? [] : ["kinbot:chat"],
  status: "completed",
  ...extra,
});
const main = (slug: string, extra: Record<string, unknown> = {}) =>
  chat(`${slug}-main`, `p-${slug}`, slug, extra, true);
const side = (slug: string, id: string, title: string, extra: Record<string, unknown> = {}) =>
  chat(id, `p-${slug}`, title, extra);
const RUNNING = {
  status: "running",
  activityRunStatus: "running",
  activeRunId: "run",
  latestRunCompletedAt: undefined,
};

async function seed(threads: Record<string, unknown>, state: Record<string, unknown> = {}) {
  await env.act(async () => {
    mod.useApp.setState({ threads, ...state });
  });
}
const sections = (bots: unknown[], selected: string | null = null) =>
  h(mod.BotsSection, {
    pinned: [],
    groups: [{ name: "", bots }],
    selected,
    onMenu() {},
    onSectionMenu() {},
  });
const rowOf = (name: string) =>
  [...document.querySelectorAll<HTMLElement>(".kin-bot-row")].find(
    (row) => row.querySelector(".bot-row-name")?.textContent === name,
  )!;
const lineOf = (name: string) => rowOf(name)?.querySelector<HTMLElement>(".kin-bot-line");
const bubbleOf = (name: string) => rowOf(name)?.querySelector<HTMLElement>(".kin-bubble") ?? null;

test("each bot's line says what it is doing, from its own chats", async () => {
  const bots = [
    bot("atlas", "Atlas"),
    bot("dev", "Dev"),
    bot("fin", "Finanças"),
    bot("pesq", "Pesquisa"),
    bot("saude", "Saúde"),
    bot("oops", "Oops"),
  ];
  await seed({
    "atlas-main": main("atlas", RUNNING),
    "dev-main": main("dev", { pendingRuntimeRequest: { id: "r", kind: "user_input", blocking: true } }),
    "fin-main": main("fin"),
    "fin-a": side("fin", "fin-a", "Budget"),
    "fin-b": side("fin", "fin-b", "Taxes"),
    "pesq-main": main("pesq", { latestRunCompletedAt: ago(2), lastVisitedAt: ago(30) }),
    "saude-main": main("saude", {
      createdAt: ago(60 * 24),
      latestUserMessageAt: ago(240),
      latestRunCompletedAt: ago(240),
      lastVisitedAt: ago(200),
      latestVisibleMessage: { id: "m", role: "assistant", text: "x", updatedAt: ago(240) },
    }),
    "oops-main": main("oops", { status: "failed", activityRunStatus: "failed", latestRunCompletedAt: ago(3) }),
  });
  await env.mount(sections(bots));
  const expected: [string, string, string][] = [
    ["Atlas", "Working…", "working"],
    ["Dev", "Waits on your answer", "waiting"],
    ["Finanças", "Ready · 3 chats", "idle"],
    ["Saúde", "Asleep", "sleeping"],
    ["Oops", "Something went wrong", "failed"],
  ];
  for (const [name, text, tone] of expected) {
    assert.equal(lineOf(name)?.textContent, text, name);
    assert.equal(rowOf(name).getAttribute("data-tone"), tone, `${name} tone`);
  }
  assert.ok(lineOf("Atlas")!.querySelector(".kin-shimmer-text"), "live work shimmers");
  assert.ok(!lineOf("Dev")!.querySelector(".kin-shimmer-text"), "a waiting bot does not");
});

test("the bubble is what waits on you, else what is unread, else nothing", async () => {
  await seed({
    "dev-main": main("dev", { pendingRuntimeRequest: { id: "r", kind: "user_input", blocking: true } }),
    "dev-a": side("dev", "dev-a", "Login", { pendingRuntimeRequest: { id: "r2", kind: "command_execution_approval" } }),
    "pesq-main": main("pesq", { latestRunCompletedAt: ago(2), lastVisitedAt: ago(30) }),
    "pesq-a": side("pesq", "pesq-a", "Papers", { latestRunCompletedAt: ago(2), lastVisitedAt: ago(30) }),
    "fin-main": main("fin"),
  });
  await env.mount(sections([bot("dev", "Dev"), bot("pesq", "Pesquisa"), bot("fin", "Finanças")]));
  assert.equal(bubbleOf("Dev")?.textContent, "2");
  assert.equal(bubbleOf("Dev")?.getAttribute("data-tone"), "waiting");
  assert.equal(bubbleOf("Pesquisa")?.textContent, "2");
  assert.equal(bubbleOf("Pesquisa")?.getAttribute("data-tone"), "unread");
  assert.ok(!bubbleOf("Finanças"), "a quiet bot has no bubble");
  assert.ok(rowOf("Dev").querySelector("button")!.getAttribute("aria-label")!.includes("2 waiting"));
});

test("an approval says what it wants to do, in the conversation screen's words", async () => {
  await seed({
    "dev-main": main("dev", { pendingRuntimeRequest: { id: "r", kind: "command_execution_approval", blocking: true } }),
  });
  await env.mount(sections([bot("dev", "Dev")]));
  assert.equal(lineOf("Dev")?.textContent, "Wants to run a command");
});

test("work in one chat names it; in the open chat it says so; in several it counts them", async () => {
  await seed({
    "atlas-main": main("atlas"),
    "atlas-vps": side("atlas", "atlas-vps", "Compare VPS providers", RUNNING),
  });
  await env.mount(sections([bot("atlas", "Atlas")]));
  assert.equal(lineOf("Atlas")?.textContent, "Working on Compare VPS providers");

  await seed(
    { "atlas-vps": side("atlas", "atlas-vps", "Compare VPS providers", RUNNING) },
    { selected: "atlas", selectedThreadId: "atlas-vps" },
  );
  await env.render(sections([bot("atlas", "Atlas")], "atlas"));
  assert.equal(lineOf("Atlas")?.textContent, "Working in this chat");

  await seed(
    {
      "atlas-vps": side("atlas", "atlas-vps", "Compare VPS providers", RUNNING),
      "atlas-prod": side("atlas", "atlas-prod", "Production server", RUNNING),
    },
    { selected: null, selectedThreadId: null },
  );
  await env.render(sections([bot("atlas", "Atlas")]));
  assert.equal(lineOf("Atlas")?.textContent, "Working in 2 chats");
});

test("a changed line and a changed count are new elements, so they cross-fade and pop", async () => {
  await seed({ "dev-main": main("dev", { pendingRuntimeRequest: { id: "r", kind: "user_input", blocking: true } }) });
  await env.mount(sections([bot("dev", "Dev")]));
  const line = lineOf("Dev")!;
  const bubble = bubbleOf("Dev")!;
  assert.ok(line.classList.contains("kin-swap"));
  assert.ok(bubble.classList.contains("kin-count"));
  await seed({ "dev-main": main("dev", RUNNING) });
  assert.ok(lineOf("Dev") !== line, "the line is a new element");
  assert.equal(lineOf("Dev")?.textContent, "Working…");
  assert.ok(!bubbleOf("Dev"), "nothing waits any more");
});

test("the row never invents: a bot with no conversation has no 'Ready'", async () => {
  await seed({});
  await env.mount(sections([bot("new", "Newcomer", { mainThreadId: null })]));
  assert.equal(lineOf("Newcomer")?.textContent, "No chats yet");
});

test("BOTS folds with a count, and New bot opens its dialog", async () => {
  await seed({ "fin-main": main("fin") });
  await env.mount(sections([bot("fin", "Finanças"), bot("dev", "Dev")]));
  const header = document.querySelector<HTMLButtonElement>('[aria-label^="Bots, "]')!;
  const fold = document.querySelector<HTMLElement>(".kin-fold")!;
  assert.equal(fold.getAttribute("data-open"), "true");
  await env.click(header);
  assert.equal(header.getAttribute("aria-expanded"), "false");
  assert.equal(fold.getAttribute("data-open"), "false");
  assert.ok(fold.hasAttribute("inert"), "folded rows cannot be reached");
  assert.equal(header.querySelector(".kin-count")?.textContent, "2", "the folded header counts its bots");
  await env.click(header);
  assert.equal(fold.getAttribute("data-open"), "true");
  await env.click(env.buttonNamed("New bot", fold));
  assert.equal(mod.useApp.getState().dialog, "new-bot");
});

test("the header's + also starts a new bot", async () => {
  await env.mount(sections([]));
  await env.click(document.querySelector('.kin-section-title [aria-label="New bot"]'));
  assert.equal(mod.useApp.getState().dialog, "new-bot");
});
