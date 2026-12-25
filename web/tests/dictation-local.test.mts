// Local dictation (board "40 · Dictation"): Kinbot's own "Recommended" over T3's speech models, and Settings › Voice's
// "On this computer" mounted for real over a fake T3 (the test's `fetch`). No assertion compares a DOM element itself.
import assert from "node:assert/strict";
import { after, afterEach, beforeEach, test } from "node:test";
import { moduleEnv } from "./harness.mts";

const env = await moduleEnv("dictation-local", (path) =>
  [
    `export { VoiceSection } from ${path("components/kinbot/SettingsVoice.tsx")};`,
    `export { forgetVoiceModels } from ${path("lib/kinbot/useVoiceModels.ts")};`,
    `export * from ${path("lib/kinbot/voiceModels.ts")};`,
    `export { useApp } from ${path("store.ts")};`,
  ].join("\n"),
);
const { h, mod, click, buttonNamed, flush, window } = env;
const {
  VoiceSection,
  forgetVoiceModels,
  recommend,
  isHeavy,
  sortModels,
  matchesModel,
  formatBytes,
  gradeArc,
  tapeFill,
  minutesLeft,
  useApp,
} = mod as any;
after(() => env.close());

const MB = 1_000_000;
const model = (id: string, sizeMb: number, pt: number | null, cpu: number | null, extra: any = {}) => ({
  id,
  name: id.replace(/-/g, " ").replace(/\b\w/g, (c) => c.toUpperCase()),
  description: `${id} words`,
  size: sizeMb * MB,
  languages: pt === null ? ["en"] : ["en", "pt"],
  state: "downloadable",
  benchmark: {
    accuracy: {
      en: { grade: "A", errorPercent: 3.5 },
      ...(pt === null ? {} : { pt: { grade: pt < 5 ? "A-" : pt < 8 ? "B" : "C", errorPercent: pt } }),
    },
    secondsPer30s: { cpu, accelerated: cpu === null ? null : cpu / 3 },
  },
  ...extra,
});
const CATALOG = () => [
  model("parakeet", 740, 4.2, 1.3, { recommended: false }),
  model("whisper-small", 270, 7.7, 2.6),
  model("whisper-large", 1700, 3.9, 15),
  model("voxtral", 5000, 3.5, 27.6),
  model("tiny", 75, 19.4, 0.5),
  model("english-only", 60, null, 0.4),
  model("unmeasured", 8200, 3.0, null),
];

// ── Kinbot's "Recommended" ───────────────────────────────────────────────────────────────────────────────────────

test("the three picks are three models, by the dictation language and this machine's times", () => {
  const picks = recommend(CATALOG(), "pt", "cpu");
  assert.equal(picks.best.id, "parakeet", "the least wrong within 5 s");
  assert.equal(
    picks.lightest.id,
    "whisper-small",
    "the smallest under 10% wrong (tiny is too wrong, English-only says nothing)",
  );
  assert.equal(
    picks.precise.id,
    "whisper-large",
    "the least wrong within 20 s: voxtral is too slow, the unmeasured one can't count",
  );
  // Taken ones are skipped: with parakeet the only fast and good one, the lightest still differs from the best.
  const two = recommend([model("parakeet", 740, 4.2, 1.3), model("big", 900, 4.5, 3)], "pt", "cpu");
  assert.equal(two.best.id, "parakeet");
  assert.equal(two.lightest.id, "big");
  assert.equal(two.precise, undefined, "never the same model twice");
  // On a faster machine the times change and so do the picks.
  assert.equal(recommend(CATALOG(), "pt", "accelerated").best.id, "whisper-large");
  // A language nobody measured: no picks.
  assert.deepEqual(recommend(CATALOG(), "ja", "cpu"), { best: undefined, lightest: undefined, precise: undefined });
});

test("heavy is slower than 20 s for 30 s of speech here, or not measured on this kind of machine", () => {
  const [parakeet, , large, voxtral, , , unmeasured] = CATALOG();
  assert.equal(isHeavy(parakeet, "cpu"), false);
  assert.equal(isHeavy(large, "cpu"), false);
  assert.equal(isHeavy(voxtral, "cpu"), true);
  assert.equal(isHeavy(unmeasured, "cpu"), true);
});

test("the other models sort by grade, speed or size, the ones that speak the language first", () => {
  const ids = (by: string) => sortModels(CATALOG(), by, "pt", "cpu").map((one: any) => one.id);
  assert.deepEqual(ids("grade"), [
    "unmeasured",
    "voxtral",
    "whisper-large",
    "parakeet",
    "whisper-small",
    "tiny",
    "english-only",
  ]);
  assert.equal(ids("speed")[0], "tiny");
  assert.equal(ids("speed").at(-1), "english-only", "a model that doesn't speak it goes last");
  assert.equal(ids("size")[0], "tiny");
  assert.ok(matchesModel(CATALOG()[1], "WHISPER smáll"), "case and accents don't matter");
  assert.ok(!matchesModel(CATALOG()[1], "falcon"));
});

test("figures as the boards write them", () => {
  assert.equal(formatBytes(740 * MB, "pt-BR"), "740 MB");
  assert.equal(formatBytes(1700 * MB, "pt-BR"), "1,7 GB");
  assert.equal(formatBytes(57_000 * MB, "en"), "57 GB");
  assert.ok(gradeArc("A+") > gradeArc("A") && gradeArc("A") > gradeArc("A-") && gradeArc("A-") > gradeArc("B"));
  assert.equal(gradeArc(null), 0);
  assert.ok(tapeFill(0.5) > tapeFill(2.6) && tapeFill(2.6) > tapeFill(27.6));
  assert.equal(tapeFill(null), 0);
  assert.equal(minutesLeft({ size: 740 * MB, downloaded: 311 * MB }, null), null, "no time before there is a rate");
  assert.equal(minutesLeft({ size: 740 * MB, downloaded: 311 * MB }, 4 * MB), 2);
});

// ── Settings › Voice, "On this computer", over a fake T3 ─────────────────────────────────────────────────────────

const realFetch = globalThis.fetch;
type Call = { method: string; path: string; body?: any };
let calls: Call[] = [];
let models: any[] = [];
let modelsStatus = 200;
/** How the next download ends. */
let downloadAnswer: () => Response;
const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const active = () => models.find((one) => one.active && one.state === "installed");

beforeEach(() => {
  calls = [];
  models = CATALOG();
  modelsStatus = 200;
  downloadAnswer = () => json(200, { modelId: "x" });
  forgetVoiceModels();
  Object.defineProperty(globalThis.navigator, "language", { configurable: true, value: "en-US" });
  window.localStorage.setItem("kinbot.voice", JSON.stringify({ dictation: "pt", readAloud: false }));
  globalThis.fetch = (async (url: string, init: RequestInit = {}) => {
    const method = init.method ?? "GET";
    const path = String(url).split("?")[0]!;
    const body = typeof init.body === "string" ? JSON.parse(init.body) : undefined;
    calls.push({ method, path, body });
    const find = () => models.find((one) => one.id === body?.modelId);
    if (path === "/api/voice/service") return json(200, { configured: false, enabled: false });
    if (path === "/api/voice/cloud") return json(200, { provider: null, models: {}, options: {}, hasKey: {} });
    if (path === "/api/voice/disk") return json(200, { free: 57_000 * MB });
    if (path === "/t3/api/voice/status")
      return modelsStatus === 200
        ? json(200, {
            supported: true,
            benchmarkTier: "cpu",
            modelLoadState: "unloaded",
            modelId: active()?.id ?? null,
          })
        : json(modelsStatus, { error: "no" });
    if (path === "/t3/api/voice/models") return modelsStatus === 200 ? json(200, { models }) : json(modelsStatus, {});
    if (path === "/t3/api/voice/models/download") {
      const answer = downloadAnswer();
      if (answer.ok) Object.assign(find(), { state: "installed" });
      return answer;
    }
    if (path === "/t3/api/voice/models/select") {
      for (const one of models) one.active = one.id === body.modelId;
      return json(200, {});
    }
    if (path === "/t3/api/voice/models/remove") {
      Object.assign(find(), { state: "downloadable", active: false });
      return json(200, {});
    }
    return json(404, { error: "not part of this test" });
  }) as typeof fetch;
  useApp.setState({
    connection: "open",
    page: "settings",
    runtimeFeatures: { ...useApp.getState().runtimeFeatures, voiceTranscription: true },
  });
});
afterEach(async () => {
  await env.unmount();
  globalThis.fetch = realFetch;
  window.localStorage.clear();
});

const q = (selector: string) => document.querySelector<HTMLElement>(selector);
const text = (el: Element | null) => (el?.textContent ?? "").replace(/\s+/g, " ").trim();
const settle = () =>
  env.act(async () => {
    for (let i = 0; i < 6; i++) {
      await flush();
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
  });
const section = async () => {
  await env.mount(h(VoiceSection));
  await settle();
  // The loading gate waits a moment before it shows anything.
  await env.act(() => new Promise((resolve) => setTimeout(resolve, 500)));
  await settle();
};
const radio = (label: string) =>
  [...document.querySelectorAll<HTMLElement>('[role="radio"]')].find((el) => text(el).startsWith(label));
const posts = (route: string) =>
  calls.filter((call) => call.method === "POST" && call.path === `/t3/api/voice/models/${route}`);

test("nothing chosen yet, T3 has models: this computer is the way, and the first time offers the recommended", async () => {
  await section();
  assert.equal(radio("On this computer")?.getAttribute("aria-checked"), "true");
  assert.equal(radio("Browser")?.getAttribute("aria-checked"), "false");
  assert.match(text(q("[data-dm-local]")), /Dictate without sending your voice to the internet/);
  await click(buttonNamed("Download the recommended · 740 MB"));
  await settle();
  assert.deepEqual(
    posts("download").map((call) => call.body),
    [{ modelId: "parakeet" }],
  );
  assert.deepEqual(
    posts("select").map((call) => call.body),
    [{ modelId: "parakeet" }],
    "the very first one is used by itself",
  );
  assert.match(text(q("[data-dm-hero]")), /Parakeet.*In use.*95\.8%.*1\.3 s.*740 MB.*57 GB free on the disk/);
});

test("a model in use: its figures, and the dialog's three picks with what each one offers", async () => {
  Object.assign(models[0], { state: "installed", active: true });
  Object.assign(models[1], { state: "installed" });
  await section();
  assert.match(text(q("[data-dm-hero]")), /Grade A- in Portuguese/);
  await click(buttonNamed("Change model"));
  await settle();
  const cards = [...document.querySelectorAll("[data-dm-card]")];
  assert.deepEqual(
    cards.map((card) => card.getAttribute("data-dm-card")),
    ["parakeet", "whisper-small", "whisper-large"],
  );
  assert.deepEqual(
    cards.map((card) => card.getAttribute("data-dm-state")),
    ["in-use", "use", "download"],
  );
  assert.match(text(cards[0]!), /Best for you/);
  assert.match(text(q('[data-dm-row="voxtral"]')), /Heavy/);
  await click(buttonNamed("Use this", cards[1] as HTMLElement));
  await settle();
  assert.deepEqual(
    posts("select").map((call) => call.body),
    [{ modelId: "whisper-small" }],
  );
  assert.equal(q('[data-dm-card="whisper-small"]')?.getAttribute("data-dm-state"), "in-use");
});

test("delete asks first, says what dictation does after, and frees the model", async () => {
  Object.assign(models[0], { state: "installed", active: true });
  await section();
  await click(buttonNamed("Change model"));
  await settle();
  await click(q('[data-dm-card="parakeet"] [aria-label="Delete Parakeet"]'));
  await settle();
  const dialog = [...document.querySelectorAll('[role="dialog"]')].at(-1)!;
  assert.match(
    text(dialog),
    /Delete Parakeet\?.*Frees 740 MB on the disk\. It's the model in use: dictation goes back to the browser\./,
  );
  await click(buttonNamed("Delete", dialog as HTMLElement));
  await settle();
  assert.deepEqual(
    posts("remove").map((call) => call.body),
    [{ modelId: "parakeet" }],
  );
  assert.equal(q('[data-dm-card="parakeet"]')?.getAttribute("data-dm-state"), "download");
});

test("a download with no room says how much is missing and offers to check again", async () => {
  downloadAnswer = () => json(507, { error: "Not enough disk space.", reason: "insufficient_disk_space" });
  await section();
  await click(buttonNamed("Download the recommended · 740 MB"));
  await settle();
  const bar = q('[data-dm-download="parakeet"]');
  assert.equal(bar?.getAttribute("data-dm-state"), "check-again");
  assert.match(text(bar), /free space/);
  assert.ok(buttonNamed("Check again", bar!));
  assert.equal(posts("select").length, 0);
});

test("a download whose request is lost (a long one the gateway gave up on) is followed to its end by the reads", async () => {
  downloadAnswer = () => {
    Object.assign(models[0], { state: "downloading", downloaded: 300 * MB });
    return json(502, { error: "upstream timed out" });
  };
  await section();
  await click(buttonNamed("Download the recommended · 740 MB"));
  await settle();
  assert.equal(
    q('[data-dm-download="parakeet"]')?.getAttribute("data-dm-state"),
    "stop",
    "still downloading, not failed",
  );
  assert.equal(posts("select").length, 0);
  Object.assign(models[0], { state: "installed", downloaded: undefined });
  await env.act(() => new Promise((resolve) => setTimeout(resolve, 900)));
  await settle();
  assert.deepEqual(
    posts("select").map((call) => call.body),
    [{ modelId: "parakeet" }],
    "the first one is used by itself",
  );
  assert.match(text(q("[data-dm-hero]")), /Parakeet.*In use/);
});

test("a T3 without local models (older than 0.1.16) says to update it, and nothing breaks", async () => {
  modelsStatus = 404;
  await section();
  assert.match(text(q("[data-dm-local]")), /Update T3 Code to choose and download dictation models here/);
  assert.equal(posts("download").length, 0);
});

test("T3 not answering: the sleeping scene, with Try again", async () => {
  modelsStatus = 503;
  await section();
  assert.match(
    text(q("[data-dm-local]")),
    /Kinbot's engine is off.*Meanwhile, dictation uses the browser\..*Try again/,
  );
});
