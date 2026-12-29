// "The answer stopped here" (section 54) in the app: when the gateway is asked, what the card says and sends, and that the chat doesn't
// tell the same stop twice.
import assert from "node:assert/strict";
import { after, afterEach, test } from "node:test";
import type { CutAnswer } from "../../shared/cut-answer.mts";
import { moduleEnv } from "./harness.mts";

const env = await moduleEnv("cut-answer", (path) =>
  [
    `export { CutAnswerCard } from ${path("components/kinbot/CutAnswerCard.tsx")};`,
    `export { maybeCut, useCuts } from ${path("lib/kinbot/cutAnswer.ts")};`,
    `export { buildEntries } from ${path("lib/transcript.ts")};`,
    `export { QueuedMessage } from ${path("components/kinbot/QueuedButtons.tsx")};`,
    `export { ComposerStatus } from ${path("components/kinbot/ComposerStatus.tsx")};`,
    `export { queueActions } from ${path("lib/kinbot/queueT3.ts")};`,
    `export { useApp } from ${path("store.ts")};`,
    `export { useReserve } from ${path("lib/kinbot/reserve.ts")};`,
    `export { usePauses } from ${path("lib/kinbot/pauseStore.ts")};`,
    `export { ComposerBots } from ${path("components/kinbot/composer/ComposerBots.tsx")};`,
    `export { setLocale } from ${path("lib/i18n.ts")};`,
  ].join("\n"),
);
const { h, mod, click } = env;
const m = mod as any;
m.setLocale("pt-BR");
const real = globalThis.fetch;
let posted: { url: string; body: unknown }[] = [];
let fails: string | null = null;
/** What the gateway answers a press with, beside `ok`. */
let answers: object = {};
globalThis.fetch = (async (url: string, init?: RequestInit) => {
  posted.push({ url: String(url), body: JSON.parse(String(init?.body ?? "null")) });
  return fails
    ? new Response(JSON.stringify({ error: "x", code: fails }), { status: 409 })
    : new Response(JSON.stringify({ ok: true, ...answers }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
}) as typeof fetch;
after(async () => {
  globalThis.fetch = real;
  await env.close();
});
afterEach(async () => {
  await env.unmount();
  posted = [];
  fails = null;
  answers = {};
  m.usePauses.setState({ bots: {}, notices: {} });
  m.useReserve.setState({ view: null });
});

const show = async (cut: Partial<CutAnswer>) => {
  m.useCuts.setState({ cuts: { t1: { runId: "r1", why: "you", at: null, calls: [], ...cut } } });
  await env.mount(h(m.CutAnswerCard, { threadId: "t1", bot: { slug: "atlas", name: "Atlas" } }));
};
const text = () => document.querySelector("main")?.textContent ?? "";
const buttons = () => [...document.querySelectorAll<HTMLElement>(".kin-cut-actions > *")];
const press = async (words: string) => {
  await click(buttons().find((one) => one.textContent === words)!);
  await env.act(() => new Promise<void>((resolve) => setTimeout(resolve, 30)));
};
const labels = () => buttons().map((one) => one.textContent);

test("one that was simply stopped has one way on", async () => {
  await show({});
  assert.match(text(), /Você parou esta resposta.*Atlas continua do ponto em que estava/u);
  assert.deepEqual(labels(), ["Continuar daqui"]);
  await press("Continuar daqui");
  await press(labels()[0]!);
  assert.deepEqual(posted, [{ url: "/api/cut-answers/t1/go-on", body: { runId: "r1", said: null } }]);
});

test("an e-mail nobody knows the end of is looked for first, and the answer says what the person found", async () => {
  await show({
    why: "restart",
    open: { kind: "mail", app: "gmail", action: "send_email", to: ["ana@example.com"] },
  });
  assert.match(text(), /A resposta parou aqui.*enviando um e-mail para ana@example\.com, e não dá para saber se saiu/u);
  assert.deepEqual(labels(), ["Conferir no Gmail", "Não saiu, enviar", "Saiu, continuar"]);
  await press("Saiu, continuar");
  assert.deepEqual(posted[0]?.body, { runId: "r1", said: "went" });
});

test("several calls: they are named, and going on repeats none", async () => {
  await show({
    why: "connection",
    calls: [
      { kind: "mail", app: "gmail", action: "send_email", to: ["ana@example.com"], more: 2 },
      { kind: "program", app: "executor", action: "execute" },
      { kind: "command", action: "python send.py ”now”" },
      { kind: "tool", app: "crm", action: "update_customer", helper: true },
    ],
  });
  const lines = [...document.querySelectorAll("li")].map((one) => one.textContent!.replaceAll("\u00a0", " "));
  assert.deepEqual(lines, [
    "um e-mail para ana@example.com e mais 2",
    "“executor · execute”, que pode ter feito várias coisas",
    'o comando “python send.py "now"”',
    "“crm · update customer” (de um ajudante)",
  ]);
  assert.match(text(), /nada disso é repetido\. Confira antes/u);
  assert.deepEqual(labels(), ["Continuar sem repetir", "Deixar assim"]);
  await press("Deixar assim");
  assert.equal(posted[0]?.url, "/api/cut-answers/t1/leave");
  assert.equal(text(), "", "and it is gone");
});

test("asked for again and cut once more: the card says so, with the same buttons", async () => {
  await show({ again: true, open: { kind: "mail", app: "gmail", action: "send_email", to: ["ana@example.com"] } });
  assert.match(
    text(),
    /Você pediu para enviar de novo o e-mail para ana.*parou outra vez, e nada mostra que ele saiu/u,
  );
  assert.deepEqual(labels(), ["Conferir no Gmail", "Não saiu, enviar", "Saiu, continuar"]);
});

test("an event of Outlook's is looked for in its calendar", async () => {
  await show({ open: { kind: "tool", app: "outlook", action: "create_event" } });
  assert.match(document.querySelector<HTMLAnchorElement>(".kin-cut-look")!.href, /outlook\.live\.com\/calendar/u);
});

test("another message went first: the person reads that this wasn't sent", async () => {
  await show({ open: { kind: "mail", app: "gmail", action: "send_email", to: ["ana@example.com"] } });
  fails = "overtaken";
  await press("Não saiu, enviar");
  assert.match(m.useApp.getState().toast, /Outra mensagem foi na frente, e isto não foi enviado/u);
});

const paused = (until: string | null) =>
  m.usePauses.setState({
    bots: { atlas: { slug: "atlas", until, phase: "paused", finishing: [], kept: [], missed: [], held: [] } },
    notices: { atlas: { until } },
  });
const MAIL = {
  kind: "mail" as const,
  app: "gmail",
  action: "send_email",
  to: ["ana@example.com"],
} satisfies CutAnswer["open"];
test("said while the bot is paused: the same card says it is kept, until when and what will be done", async () => {
  const soon = new Date();
  soon.setDate(soon.getDate() + 1);
  soon.setHours(8, 0, 0, 0);
  paused(soon.toISOString());
  await show({ open: MAIL });
  answers = { code: "kept-for-pause" };
  await press("Não saiu, enviar");
  assert.equal(document.querySelectorAll(".kin-cut").length, 1);
  assert.match(
    text(),
    /guardada.*Atlas está em pausa e continua daqui amanhã, 8:00.*ana@example\.com vai ser enviado/u,
  );
  assert.doesNotMatch(text(), /na frente|não foi enviado/u);
  assert.deepEqual(labels(), ["Mudar a resposta"], "what was pressed can't be pressed again");
  answers = {};
  await press("Mudar a resposta");
  assert.deepEqual(
    posted.map(({ url }) => url.split("/").at(-1)),
    ["go-on", "take-back"],
  );
  assert.deepEqual(labels(), ["Conferir no Gmail", "Não saiu, enviar", "Saiu, continuar"]);
});

test("what was kept is said in the terms of what the person answered, and with no date when there is none", async () => {
  paused(null);
  for (const [cut, words] of [
    [{ open: MAIL, kept: { said: "went" } }, /quando você encerrar a pausa.*não vai ser enviado de novo/u],
    [{ open: { kind: "tool", app: "crm", action: "create_event" }, kept: { said: "not" } }, /crm.*vai ser refeito/u],
    [{ calls: [MAIL, MAIL], kept: { said: null } }, /Nada do que ficou no meio é repetido.*Não continuar/u],
  ] as const) {
    await show(cut as never);
    assert.match(text(), words);
    await env.unmount();
  }
});

test("one card for one answer: when the reserve's asks about it, this one isn't there", async () => {
  m.useReserve.setState({
    view: { threads: { t1: { waiting: { runId: "r1", until: null, ask: "stuck" }, events: [] } } },
  });
  await show({ open: MAIL });
  assert.equal(text(), "");
});

test("an address may break before its @ and dots, with nothing hidden in it", async () => {
  await show({ open: MAIL });
  const line = document.querySelector(".kin-cut-open > span")!;
  assert.equal(line.querySelectorAll("wbr").length, 2);
  assert.match(line.textContent!, /para ana@example\.com, e/u);
});

test("a paused bot is asleep behind the composer too, and awake while it still finishes", async () => {
  const life = {
    up: true,
    hops: 0,
    hopping: false,
    dropping: false,
    tab: null,
    gaze: { read: () => null, subscribe: () => () => {} },
  };
  const faces = [{ slug: "atlas", shape: "sphere", color: "teal" }];
  const state = async () => {
    await env.mount(h(m.ComposerBots, { faces, life, dictating: false, working: false }));
    const found = document.querySelector(".kin-cmp-peek-body > *")!.outerHTML;
    await env.unmount();
    return /sleeping/u.test(found);
  };
  assert.equal(await state(), false);
  paused(null);
  assert.equal(await state(), true);
  m.usePauses.setState((now: any) => ({
    bots: { atlas: { ...now.bots.atlas, finishing: [{ threadId: "t1", title: "" }] } },
  }));
  assert.equal(await state(), false);
});

const button = (words: string) =>
  [...document.querySelectorAll<HTMLButtonElement>("button")].find((one) => one.textContent === words)!;
const off = (one: HTMLButtonElement) => one.disabled || one.getAttribute("aria-disabled") === "true";
test("while one of the two answers, the other waits: 'Go on' and 'Send now' stand together", async () => {
  m.useCuts.setState({ cuts: { t1: { runId: "r1", why: "you", at: null, calls: [] } } });
  const line = { threadId: "t1", runId: "q1", messageId: "m1", text: "And the backup?", label: "", editable: true };
  await env.mount(
    h(
      "div",
      null,
      h(m.CutAnswerCard, { threadId: "t1", bot: { slug: "atlas", name: "Atlas" } }),
      h(m.QueuedMessage, line),
    ),
  );
  let sent = 0;
  const waiting: ((value: string) => void)[] = [];
  const before = m.queueActions.sendNow;
  m.queueActions.sendNow = () => (sent++, new Promise((resolve) => waiting.push(resolve)));
  await click(button("Enviar agora"));
  assert.equal(off(button("Continuar daqui")), true);
  await press("Continuar daqui");
  assert.equal(posted.length, 0);
  await env.act(async () => waiting[0]!("refused"));
  assert.equal(off(button("Continuar daqui")), false);

  const held: (() => void)[] = [];
  const quick = globalThis.fetch;
  globalThis.fetch = (async (...given: Parameters<typeof fetch>) => {
    await new Promise<void>((resolve) => held.push(resolve));
    return quick(...given);
  }) as typeof fetch;
  await click(button("Continuar daqui"));
  assert.equal(off(button("Enviar agora")), true);
  await click(button("Enviar agora"));
  assert.equal(sent, 1);
  globalThis.fetch = quick;
  await env.act(async () => held[0]!());
  m.queueActions.sendNow = before;
});

test("a task the cut answer left behind isn't told as the bot at work", async () => {
  const bot = { slug: "atlas", name: "Atlas", mainThreadId: "t1" };
  m.useApp.setState({ threads: { t1: { id: "t1", activeRunId: null, activityRunStatus: "running" } } });
  const bar = async (cut: object | null) => {
    m.useCuts.setState({ cuts: { t1: cut } });
    await env.mount(h(m.ComposerStatus, { bot, threadId: "t1", working: false }));
    return text();
  };
  assert.match(await bar(null), /Atlas está trabalhando/u);
  await env.unmount();
  const words = await bar({ runId: "r1", why: "connection", at: null, calls: [] });
  assert.match(words, /Uma tarefa que ficou pode ainda estar em andamento/u);
  assert.doesNotMatch(words, /trabalhando/u);
});

test("a failure leaves the buttons ready", async () => {
  await show({});
  fails = "moved";
  await press("Continuar daqui");
  assert.deepEqual(labels(), ["Continuar daqui"]);
  assert.equal(buttons()[0]!.hasAttribute("disabled"), false);
});

const run = (id: string, ordinal: number, status: string) => ({ id, ordinal, status });
const says = (value: string) => [{ type: "assistant_message", runId: "r1", text: value }];
test("the gateway is asked only of an answer that may have been cut", () => {
  assert.equal(m.maybeCut([run("r1", 1, "interrupted"), run("r2", 2, "queued")], []), "r1");
  assert.equal(m.maybeCut([run("r1", 1, "interrupted"), run("r2", 2, "completed")], []), null);
  assert.equal(m.maybeCut([run("r1", 1, "running")], []), null);
  assert.equal(m.maybeCut([run("r1", 1, "completed")], says("Done.")), null);
  assert.equal(m.maybeCut([run("r1", 1, "completed")], says("API Error: Connection error.")), "r1");
});

test("the card tells the stop, so the chat's own line doesn't", () => {
  const items = [{ id: "i1", ordinal: 1, runId: "r1", type: "run_interrupt_result", status: "interrupted" }];
  const ctx = { bot: { slug: "atlas", name: "Atlas" }, botsByThread: new Map(), tasks: [], requests: {} };
  const kinds = (more: object) =>
    m.buildEntries(items, { ...ctx, ...more }).flatMap(({ kind }: { kind: string }) => (kind === "date" ? [] : [kind]));
  assert.deepEqual(kinds({}), ["event"]);
  assert.deepEqual(kinds({ cut: "r1" }), []);
  assert.deepEqual(kinds({ cut: "r2" }), ["event"]);
});
