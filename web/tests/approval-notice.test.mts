// The one-time notice of the bots whose app approval came over as automatic (#197), and what the owner reads when a bot's name is
// Kinbot's own: the rendered components, against a gateway that answers like the real one.
import assert from "node:assert/strict";
import { after, afterEach, beforeEach, test } from "node:test";
import { moduleEnv } from "./harness.mts";

const env = await moduleEnv<any>(
  "approval-notice",
  (path) => `export { ApprovalNoticeCard } from ${path("components/kinbot/ApprovalNotice.tsx")};
             export { useNeedsExtras } from ${path("components/kinbot/NeedsExtras.tsx")};
             export { useNeedsCount } from ${path("components/kinbot/useNeedsYou.ts")};
             export { FaceStep } from ${path("components/kinbot/NewBotFace.tsx")};
             export { RenameBotDialog } from ${path("components/NewBotDialog.tsx")};
             export { initialDraft } from ${path("lib/kinbot/newBot.ts")};
             export { loadApprovalNotice, useApprovalNotice } from ${path("lib/kinbot/approvalNotice.ts")};
             export { setLocale } from ${path("lib/i18n.ts")};
             export { useApp } from ${path("store.ts")};`,
);
const { h, mod, mount, unmount, click, act, buttonNamed } = env;
after(() => env.close());

const bot = (slug: string, executorApproval?: string, name = slug) => ({
  slug,
  name,
  shape: "ball",
  color: "green",
  projectId: null,
  mainThreadId: null,
  ...(executorApproval ? { executorApproval } : {}),
});
let bots: Record<string, unknown>[] = [];
let calls: { url: string; method: string; body: unknown }[] = [];
let fail = false;
beforeEach(() => {
  calls = [];
  fail = false;
  bots = [bot("mail", "automatic", "Mail"), bot("casa", "automatic", "Casa"), bot("ops", "ask", "Ops")];
  mod.useApp.setState({ bots: Object.fromEntries(bots.map((entry) => [entry.slug, entry])) });
  globalThis.fetch = (async (url: string, init: RequestInit = {}) => {
    const method = init.method ?? "GET";
    const body = init.body ? JSON.parse(String(init.body)) : undefined;
    if (method !== "GET") calls.push({ url, method, body });
    if (method !== "GET" && fail) return Response.json({ error: "Gateway is restarting" }, { status: 503 });
    if (url === "/api/approval-notice") return Response.json({ bots: ["mail", "casa", "ops", "gone"] });
    if (url === "/api/approval-notice/keep") return Response.json({ bots: [] });
    const saved = /^\/api\/bots\/(\w+)$/.exec(url);
    if (saved && method === "PUT") {
      bots = bots.map((entry) => (entry.slug === saved[1] ? { ...entry, ...body } : entry));
      return Response.json({});
    }
    if (url === "/api/bots") return Response.json({ bots });
    return Response.json({}, { status: 404 });
  }) as typeof fetch;
});
afterEach(async () => {
  await unmount();
  mod.useApprovalNotice.setState({ bots: [] });
  mod.setLocale("en");
});
const settle = async () => {
  for (let round = 0; round < 4; round++)
    await act(async () => void (await new Promise((done) => setTimeout(done, 0))));
};
const help = () => document.querySelector("#kin-new-bot-name-help")!.textContent!;
const shown = () => [...document.querySelectorAll("[data-bot]")].map((row) => row.getAttribute("data-bot"));
const open = async () => {
  await mod.loadApprovalNotice();
  await mount(h(mod.ApprovalNoticeCard));
  await settle();
};

test("the notice names the bots that are still automatic, by name and folder, and Ask again takes one off", async () => {
  await open();
  assert.deepEqual(shown(), ["mail", "casa"], "not the one that asks, nor the one that is gone");
  assert.match(document.body.textContent!, /2 bots change things in your apps without asking/);
  await click(document.querySelector('[aria-label="Ask again: Mail"]'));
  await settle();
  assert.deepEqual(calls, [{ url: "/api/bots/mail", method: "PUT", body: { executorApproval: "ask" } }]);
  assert.deepEqual(shown(), ["casa"]);
  await click(document.querySelector('[aria-label="Ask again: Casa"]'));
  await settle();
  assert.equal(document.querySelector("[data-kind=approvals]") === null, true, "nothing left to look at");
});

test("Keep leaves them as they are and the notice goes; one that fails stays", async () => {
  fail = true;
  await open();
  await click(buttonNamed("Keep"));
  await settle();
  assert.deepEqual(shown(), ["mail", "casa"]);
  fail = false;
  await click(buttonNamed("Keep"));
  await settle();
  assert.deepEqual(shown(), []);
  assert.equal(calls.at(-1)!.url, "/api/approval-notice/keep");
  assert.equal(mod.useApp.getState().bots.mail.executorApproval, "automatic");
});

test("Needs you lists it as one thing and counts it once; with no bot to show it is nowhere", async () => {
  const seen: { ids: string[]; count: number }[] = [];
  const Probe = () => {
    seen.push({ ids: mod.useNeedsExtras().map((extra: { id: string }) => extra.id), count: mod.useNeedsCount() });
    return null;
  };
  await mount(h(Probe));
  await settle();
  assert.deepEqual(seen.at(-1), { ids: ["extra:approvals"], count: 1 });
  await act(async () => mod.useApp.setState({ bots: { ops: bot("ops", "ask") } }));
  await settle();
  assert.deepEqual(seen.at(-1), { ids: [], count: 0 });
});

test("the notice in Portuguese", async () => {
  mod.setLocale("pt-BR");
  await open();
  assert.match(document.body.textContent!, /2 bots mudam coisas nos seus apps sem perguntar/);
  assert.ok(document.querySelector('[aria-label="Voltar a perguntar: Mail"]'));
  assert.ok(buttonNamed("Manter"));
});

test("the owner may call a bot Kinbot, and reads how it will show; any other name gets the usual hint", async () => {
  const draft = mod.initialDraft(null);
  const step = (name: string) =>
    h(mod.FaceStep, { draft: { ...draft, name }, setDraft: () => {}, error: "", nameRef: null, disabled: false });
  await mount(step("KinbotApp"));
  assert.match(help(), /reads as Kinbot itself.*“bot atlas \(KinbotApp\)”/);
  await env.render(step("Kin Bot"));
  assert.match(help(), /Short and friendly/);
  await unmount();
  await mount(h(mod.RenameBotDialog, { slug: "mail" }));
  assert.doesNotMatch(document.body.textContent!, /reads as Kinbot/);
  await env.typeInto(document.querySelector("#edit-bot-name"), "Kinbot");
  assert.match(document.body.textContent!, /reads as Kinbot itself/);
});
