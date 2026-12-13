// Small adjustments, second wave (issue #305): text size per device, accent-blind search, a big photo made smaller instead of
// refused, and the warning before a bot changes model. Mounted in happy-dom like the other settings tests; DOM elements are
// never compared with assert.equal (text, attributes and booleans only).
import assert from "node:assert/strict";
import { after, afterEach, beforeEach, test } from "node:test";
import { moduleEnv } from "./harness.mts";

const env = await moduleEnv("wave2-small", (path) =>
  [
    `export { fold, foldIncludes } from ${path("../../shared/fold.mts")};`,
    `export { matchSuggestions } from ${path("components/kinbot/Suggest.tsx")};`,
    `export { matchesSearch } from ${path("lib/projects.ts")};`,
    `export { matchesServer } from ${path("lib/kinbot/connectors.ts")};`,
    `export { TEXT_SCALE, applyTextSize, deviceTextSize, setDeviceTextSize, sizeOfScale, textScale } from ${path("lib/kinbot/textSize.ts")};`,
    `export { MODEL_PHOTO_LIMIT, needsReduction, reduceForModel, reducedFrom } from ${path("lib/photoReduce.ts")};`,
    `export { ReducedNote } from ${path("components/kinbot/ReducedNote.tsx")};`,
    `export { lastAnswer, runSample, sampleKey, startSample } from ${path("lib/kinbot/modelSample.ts")};`,
    `export { useModelChangeStep } from ${path("components/kinbot/ModelChangeWarning.tsx")};`,
    `export { ModelPicker } from ${path("components/ModelPicker.tsx")};`,
    `export { useApp } from ${path("store.ts")};`,
  ].join("\n"),
);
const { h, mount, unmount, click } = env;
const m = env.mod as any;
after(() => env.close());
beforeEach(() => localStorage.clear());
afterEach(() => unmount());

// ---- accent-blind search ----
test("a search ignores accents and case, in either direction", () => {
  assert.ok(m.foldIncludes("Fechar o anúncio da Lídia", "anuncio"));
  assert.ok(m.foldIncludes("Fechar o anuncio da Lidia", "ANÚNCIO"));
  assert.ok(m.foldIncludes("Ação de graças", "acao"));
  assert.ok(m.foldIncludes("anything", "   "), "an empty search keeps everything");
  assert.ok(!m.foldIncludes("anúncio", "anuncios"));
  assert.ok(!m.foldIncludes(null, "x"));
  assert.equal(m.fold("Ñandú Çá"), "nandu ca");
});

test("the lists that filter as you type find 'anuncio' for 'anúncio'", () => {
  assert.deepEqual(m.matchSuggestions(["Anúncio de vagas", "Agenda"], "anuncio"), ["Anúncio de vagas"]);
  const item = { title: "Revisar anúncio", body: "", area: "casa", status: "todo", kind: "task", fields: {} };
  assert.ok(m.matchesSearch(item, "anuncio revisar"));
  assert.ok(!m.matchesSearch(item, "anuncio férias"));
  assert.ok(m.matchesServer("Calendário", { type: "stdio", command: "x" }, "calendario"));
});

// ---- text size ----
test("text size has four steps and an old shared zoom maps to the nearest", () => {
  assert.deepEqual(m.TEXT_SCALE, { s: 90, m: 100, l: 110, xl: 125 });
  assert.equal(m.sizeOfScale(undefined), "m");
  assert.equal(m.sizeOfScale(90), "s");
  assert.equal(m.sizeOfScale(110), "l");
  assert.equal(m.sizeOfScale(125), "xl");
});

test("this device's choice wins over the shared one, and is kept in this browser", () => {
  assert.equal(m.textScale(null, 110), 110, "no choice yet: the old shared zoom stays");
  assert.equal(m.textScale(null, undefined), 100);
  assert.equal(m.deviceTextSize(), null);
  m.setDeviceTextSize("xl");
  assert.equal(localStorage.getItem("kinbot.textSize"), "xl");
  assert.equal(m.deviceTextSize(), "xl");
  assert.equal(m.textScale("xl", 90), 125);
  localStorage.setItem("kinbot.textSize", "huge");
  assert.equal(m.deviceTextSize(), "xl", "a value nobody wrote is ignored (the choice held in memory stands)");
});

test("a device that chose a size wears it before the settings arrive", () => {
  const root = document.createElement("html");
  localStorage.setItem("kinbot.textSize", "l");
  m.applyTextSize(root);
  assert.equal(root.style.getPropertyValue("--kin-zoom"), "1.1");
  assert.equal(root.dataset.zoom, "110");
});

// ---- photos ----
const file = (name: string, type: string, bytes: number) => new File([new Uint8Array(bytes)], name, { type });

test("only a still photo over the limit is redrawn", () => {
  const big = m.MODEL_PHOTO_LIMIT + 1;
  assert.ok(m.needsReduction({ type: "image/jpeg", size: big }));
  assert.ok(m.needsReduction({ type: "image/png", size: big }));
  assert.ok(!m.needsReduction({ type: "image/jpeg", size: m.MODEL_PHOTO_LIMIT }));
  assert.ok(!m.needsReduction({ type: "image/gif", size: big }), "an animation would be lost");
  assert.ok(!m.needsReduction({ type: "application/pdf", size: big }));
});

test("a big photo is made smaller, gets a .jpg name and leaves a note under it", async () => {
  const original = file("IMG_0001.HEIC.png", "image/png", 18 * 1024 * 1024);
  const tries: [number, number][] = [];
  const render = async (_file: File, scale: number, quality: number) => {
    tries.push([scale, quality]);
    return new Blob([new Uint8Array(tries.length < 3 ? 6 * 1024 * 1024 : 3 * 1024 * 1024)], { type: "image/jpeg" });
  };
  const out = await m.reduceForModel(original, render);
  assert.equal(out.reducedFrom, 18 * 1024 * 1024);
  assert.equal(out.file.name, "IMG_0001.HEIC.jpg");
  assert.equal(out.file.type, "image/jpeg");
  assert.equal(out.file.size, 3 * 1024 * 1024);
  assert.equal(tries.length, 3, "it tries smaller until it fits, not further");
  assert.equal(m.reducedFrom(out.file.name, out.file.size), 18 * 1024 * 1024);
  await mount(h(m.ReducedNote, { name: out.file.name, sizeBytes: out.file.size }));
  assert.equal(
    document.querySelector("[data-reduced-note]")!.textContent,
    "I shrank the photo to fit the model (from 18 MB to 3 MB).",
  );
});

test("a photo that fits, or can't be read, goes as it was and has no note", async () => {
  const small = file("a.jpg", "image/jpeg", 1000);
  assert.deepEqual(await m.reduceForModel(small, async () => assert.fail("not asked")), { file: small });
  const big = file("b.jpg", "image/jpeg", m.MODEL_PHOTO_LIMIT + 10);
  assert.deepEqual(await m.reduceForModel(big, async () => null), { file: big }, "the browser can't read it");
  assert.deepEqual(
    await m.reduceForModel(big, async () => new Blob([new Uint8Array(m.MODEL_PHOTO_LIMIT)])),
    { file: big },
    "still too big after every step",
  );
  assert.equal(m.reducedFrom("b.jpg", big.size), null);
  await mount(h(m.ReducedNote, { name: "b.jpg", sizeBytes: big.size }));
  assert.ok(!document.querySelector("[data-reduced-note]"));
});

// ---- the model-change warning ----
const providers = [
  {
    instanceId: "codex",
    driver: "codex",
    displayName: "Codex",
    enabled: true,
    status: "ready",
    models: [
      { slug: "gpt5", name: "GPT-5" },
      { slug: "mini", name: "GPT-5 mini" },
    ],
  },
];
const bot = { slug: "atlas", name: "Atlas", shape: "sphere", color: "teal", projectId: "p1" };
let applied: any[];
let refuse: string | null;

function Warned({ current }: { current: any }) {
  const step = m.useModelChangeStep(bot, current, async (selection: any) => {
    if (refuse) throw new Error(refuse);
    applied.push(selection);
  });
  return h(m.ModelPicker, {
    value: current,
    onChange: () => assert.fail("a pick waits for Change"),
    confirmStep: step,
  });
}
const row = (name: string) =>
  [...document.querySelectorAll<HTMLElement>(".model-row")].find(
    (el) => el.querySelector(".model-name")!.textContent === name,
  );
async function pickMini(current: any = { instanceId: "codex", model: "gpt5", options: [] }) {
  await mount(h(Warned, { current }));
  await click(document.querySelector(".model-trigger"));
  await click(row("GPT-5 mini"));
}
beforeEach(() => {
  applied = [];
  refuse = null;
  m.useApp.setState({ providers, runtimeFeatures: { ...m.useApp.getState().runtimeFeatures, sideChats: true } });
});

test("picking another model warns first and changes nothing until Change", async () => {
  await pickMini();
  const dialog = document.querySelector("[data-bot-modal]")!.textContent!;
  assert.match(dialog, /Atlas's way of talking may change/);
  assert.match(dialog, /Switching to GPT-5 mini may change how Atlas talks\. Instructions and memory stay the same\./);
  assert.deepEqual(applied, []);
  assert.ok(env.buttonNamed("See an example"), "an example can be asked for");
  await click(env.buttonNamed("Change"));
  assert.deepEqual(applied, [{ instanceId: "codex", model: "mini", options: [] }]);
  assert.ok(!document.querySelector("[data-bot-modal]"), "it closes once T3 has the change");
});

test("Cancel leaves the model as it was", async () => {
  await pickMini();
  await click(env.buttonNamed("Cancel"));
  assert.deepEqual(applied, []);
  assert.ok(!document.querySelector("[data-bot-modal]"));
});

test("a refusal shows in the warning and keeps the pick", async () => {
  refuse = "T3 said no";
  await pickMini();
  await click(env.buttonNamed("Change"));
  assert.match(document.querySelector('[role="alert"]')!.textContent!, /T3 said no/);
  assert.ok(env.buttonNamed("Change"), "it can be tried again");
});

test("with no side chats there is no example to ask for, but the warning stands", async () => {
  m.useApp.setState({ runtimeFeatures: { ...m.useApp.getState().runtimeFeatures, sideChats: false } });
  await pickMini();
  assert.ok(!env.buttonNamed("See an example"));
  assert.ok(env.buttonNamed("Change"));
});

test("a bot with no model yet has nothing to warn about", async () => {
  await mount(h(Warned, { current: null }));
  await click(document.querySelector(".model-trigger"));
  assert.ok(!document.querySelector("[data-bot-modal]")?.textContent?.includes("way of talking"));
});

test("the example is the model's last answer, trimmed and kept short", () => {
  const items = [
    { type: "assistant_message", text: "first" },
    { type: "tool_call", text: "ignored" },
    { type: "assistant_message", text: "  Good morning!\n\n\n\nGo for a walk.  " },
  ];
  assert.equal(m.lastAnswer(items), "Good morning!\n\nGo for a walk.");
  assert.equal(m.lastAnswer([{ type: "assistant_message", text: "   " }]), null);
  assert.equal(m.lastAnswer([]), null);
  assert.equal(m.lastAnswer([{ type: "assistant_message", text: "x".repeat(900) }])!.length, 700);
  assert.equal(m.sampleKey("atlas", { instanceId: "codex", model: "mini" }), "atlas|codex|mini");
});

const fakeSteps = (overrides: Record<string, unknown> = {}) => {
  const log: string[] = [];
  let ids = 0;
  const steps = {
    log,
    dispatch: async (command: any) => void log.push(`${command.type}:${command.threadId ?? command.targetThreadId}`),
    send: async (_slug: string, text: string, threadId: string) =>
      void log.push(`send:${threadId}:${text.slice(0, 20)}`),
    waitUntilDone: async () => void log.push("done"),
    isSideChat: () => true,
    turnItems: async () => [{ type: "assistant_message", text: "Bom dia! Vá caminhar." }],
    stopIfRunning: async () => void log.push("stop?"),
    newId: () => `id${++ids}`,
    ...overrides,
  };
  return steps;
};

test("the example runs in a hidden side chat of an empty archived job, then both are deleted", async () => {
  const steps = fakeSteps();
  const text = await m.runSample(bot, { instanceId: "codex", model: "mini" }, steps);
  assert.equal(text, "Bom dia! Vá caminhar.");
  assert.deepEqual(
    steps.log.map((line: string) => line.replace(/:.*/, "")),
    ["thread.create", "thread.archive", "thread.fork", "send", "done", "stop?", "thread.delete", "thread.delete"],
  );
  assert.equal(steps.log[0], "thread.create:id1");
  assert.equal(steps.log[2], "thread.fork:id2", "the question goes to the side chat, never the bot's own chat");
  assert.deepEqual(steps.log.slice(-2), ["thread.delete:id2", "thread.delete:id1"]);
});

test("an example that fails still cleans up, and says nothing was read", async () => {
  for (const [name, overrides] of [
    [
      "fork refused",
      {
        dispatch: async (c: any) => {
          if (c.type === "thread.fork") throw new Error("no");
        },
      },
    ],
    ["no answer", { turnItems: async () => [] }],
    [
      "too slow",
      {
        waitUntilDone: async () => {
          throw new Error("timeout");
        },
      },
    ],
  ] as const) {
    const deleted: string[] = [];
    const steps = fakeSteps({
      ...overrides,
      dispatch: async (c: any) => {
        if (c.type === "thread.delete") deleted.push(c.threadId);
        else if ((overrides as any).dispatch) await (overrides as any).dispatch(c);
      },
    });
    await assert.rejects(() => m.runSample(bot, { instanceId: "codex", model: "mini" }, steps), undefined, name);
    assert.deepEqual(deleted.toSorted(), ["id1", "id2"], `${name}: both threads are removed`);
  }
});

test("the warning shows the example while it is written, the answer when it comes, and a plain failure when it does not", async () => {
  await pickMini();
  const selection = { instanceId: "codex", model: "mini", options: [] };
  let release: () => void = () => {};
  const gate = new Promise<void>((resolve) => (release = resolve));
  const steps = fakeSteps({ waitUntilDone: () => gate });
  let started: Promise<void> = Promise.resolve();
  await env.act(async () => {
    started = m.startSample(bot, selection, steps);
  });
  assert.match(document.querySelector("[data-bot-modal]")!.textContent!, /GPT-5 mini is writing an example…/);
  assert.ok(env.buttonNamed("See an example")!.hasAttribute("disabled"), "one at a time");
  await env.act(async () => {
    release();
    await started;
  });
  const dialog = document.querySelector("[data-bot-modal]")!.textContent!;
  assert.match(dialog, /How GPT-5 mini would say it/);
  assert.match(dialog, /Bom dia! Vá caminhar\./);
  await click(env.buttonNamed("Change"));
  assert.equal(applied.length, 1, "the example never changed anything by itself");

  await unmount();
  await pickMini();
  const failing = fakeSteps({ turnItems: async () => [] });
  await env.act(async () => {
    await m.startSample(bot, { instanceId: "codex", model: "mini", options: [] }, failing).catch(() => {});
  });
  assert.match(
    document.querySelector('[role="alert"]')!.textContent!,
    /Couldn't write an example\. Nothing was changed\./,
  );
  assert.ok(env.buttonNamed("Try again"), "the same button asks again");
});
