// (#304) The reply voices: which of T3's local voices Settings lists for a language, which one reads a bot's reply (its
// own, the one for all, the first downloaded, the browser's), the saved choice the gateway accepts, and Listen playing a
// local voice and falling back to the browser's when it can't. No assertion compares a DOM element.
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { test } from "node:test";
import { buildOnce, entryChunk } from "./support.mts";
import { readReplyVoices, replyVoicesPatch, chosenVoice } from "../../shared/reply-voices.mts";

async function load(path: string): Promise<any> {
  const bundle = await buildOnce({
    configFile: false,
    logLevel: "silent",
    build: { ssr: fileURLToPath(new URL(path, import.meta.url)), write: false },
    ssr: { noExternal: true },
  });
  const directory = await mkdtemp(join(tmpdir(), "reply-voices-"));
  try {
    const file = join(directory, "module.mjs");
    await writeFile(file, entryChunk(bundle).code);
    return await import(pathToFileURL(file).href);
  } finally {
    await rm(directory, { recursive: true });
  }
}
const { voicesFor, voiceList, preferredLanguages, speaks, pickVoice, findVoice, describeVoice } = await load(
  "../src/lib/kinbot/replyVoices.ts",
);
const { createListen, IDLE, LOCAL_START_WAIT_MS } = await load("../src/lib/kinbot/listen.ts");

const MB = 1_000_000;
const installed = (size: number) => ({ state: "installed", size });
const downloadable = (size: number) => ({ state: "downloadable", size });
const kokoro = (install = downloadable(208 * MB)) => ({
  id: "kokoro-82m",
  name: "Kokoro",
  voices: ["af_heart", "am_adam", "bf_emma", "ef_dora", "pf_dora", "pm_alex", "pm_santa"],
  languages: ["en", "es", "fr", "hi", "it", "pt"],
  install,
});
const pocket = (install = downloadable(182 * MB)) => ({
  id: "pocket-tts-portuguese",
  name: "Pocket TTS Português",
  voices: ["Alba", "Anna", "Charles", "Paul"],
  languages: ["pt"],
  install,
});
const qwen = (install = downloadable(2817 * MB)) => ({
  id: "qwen3-tts-1.7b",
  name: "Qwen3-TTS 1.7B",
  voices: ["Ryan", "Vivian"],
  languages: ["en", "pt", "zh"],
  install,
});

test("Settings lists the small models' voices for the language, Kokoro's Brazilian ones first, downloaded on top", () => {
  const list = voicesFor([qwen(), pocket(), kokoro()], "pt-BR");
  assert.deepEqual(
    list.map((voice: any) => voice.key),
    [
      "kokoro-82m/pf_dora",
      "kokoro-82m/pm_alex",
      "kokoro-82m/pm_santa",
      "pocket-tts-portuguese/Alba",
      "pocket-tts-portuguese/Anna",
      "pocket-tts-portuguese/Charles",
      "pocket-tts-portuguese/Paul",
    ],
    "a big model that isn't on the computer stays out, and Kokoro's voices of other languages too",
  );
  const dora = list[0];
  assert.equal(dora.name, "Dora");
  assert.equal(dora.language, "pt-BR");
  assert.equal(dora.kind, "female");
  assert.equal(list[1].kind, "male");
  assert.equal(list[3].kind, "female", "Pocket TTS's Alba");

  const withQwen = voicesFor([kokoro(), qwen(installed(2817 * MB)), pocket(installed(182 * MB))], "pt");
  assert.deepEqual(
    withQwen.slice(0, 2).map((voice: any) => voice.key),
    ["pocket-tts-portuguese/Alba", "pocket-tts-portuguese/Anna"],
    "what is downloaded comes first",
  );
  assert.ok(
    withQwen.some((voice: any) => voice.key === "qwen3-tts-1.7b/Ryan"),
    "a model the owner got in T3's own window shows once it is on the computer",
  );
  assert.deepEqual(
    voicesFor([kokoro()], "en").map((voice: any) => voice.voice),
    ["af_heart", "am_adam", "bf_emma"],
  );
  assert.equal(describeVoice(kokoro(), "ef_dora", "pt"), null, "Kokoro's Spanish Dora doesn't read Portuguese");
});

// T3 Code's real catalog, as GET /api/voice/synthesis/local/models lists it (T3's server: Kokoro's 31 voices, one Pocket TTS
// model per language with the same eight voices, Supertonic 3 and Qwen3-TTS reading many languages each).
const T3_KOKORO_VOICES = [
  ..."heart alloy aoede bella jessica kore nicole nova river sarah sky".split(" ").map((name) => `af_${name}`),
  ..."adam echo eric fenrir liam michael onyx puck santa".split(" ").map((name) => `am_${name}`),
  ..."bf_alice bf_emma bf_isabella bf_lily bm_daniel bm_fable bm_george bm_lewis".split(" "),
  ..."ef_dora em_alex em_santa ff_siwis hf_alpha hf_beta hm_omega hm_psi if_sara im_nicola".split(" "),
  ..."pf_dora pm_alex pm_santa".split(" "),
];
const POCKET_VOICES = ["Alba", "Anna", "Eve", "Jane", "Charles", "George", "Michael", "Paul"];
const pocketOf = (language: string, code: string, install = downloadable(127 * MB)) => ({
  id: `pocket-tts-${language}`,
  name: `Pocket TTS ${language}`,
  voices: POCKET_VOICES,
  languages: [code],
  install,
});
const t3Catalog = ({ kokoroOnDisk = false, portuguese = true } = {}) => [
  {
    id: "kokoro-82m",
    name: "Kokoro",
    description: "Natural voices, most of them English.",
    voices: portuguese ? T3_KOKORO_VOICES : T3_KOKORO_VOICES.filter((voice) => !voice.startsWith("p")),
    languages: portuguese ? ["en", "es", "fr", "hi", "it", "pt"] : ["en", "es", "fr", "hi", "it"],
    recommended: true,
    install: kokoroOnDisk ? installed(189 * MB) : downloadable(189 * MB),
  },
  { ...qwen(), languages: ["en", "zh", "ja", "ko", "de", "fr", "ru", ...(portuguese ? ["pt"] : []), "es", "it"] },
  {
    id: "supertonic-3",
    name: "Supertonic 3",
    voices: ["F1", "F2", "M1", "M2"],
    languages: ["en", "ko", "ja", "es", ...(portuguese ? ["pt"] : [])],
    install: downloadable(312 * MB),
  },
  pocketOf("english", "en"),
  pocketOf("french", "fr"),
  ...(portuguese ? [pocketOf("portuguese", "pt")] : []),
  pocketOf("spanish", "es"),
];

test("the bug: an English app or browser listed only English voices, though T3 has Brazilian ones", () => {
  const models = t3Catalog({ kokoroOnDisk: true });
  const before = voicesFor(models, "en-US");
  assert.ok(before.length > 30, "many voices…");
  assert.ok(!before.some((voice: any) => speaks(voice, "pt")), "…and not one in Portuguese");

  // Now every language is listed, labelled; for an English owner Portuguese still comes right after English
  const list = voiceList(models, preferredLanguages(["en-US", "en-US"]));
  const keys = list.map((voice: any) => voice.key);
  assert.ok(keys.includes("kokoro-82m/pf_dora") && keys.includes("pocket-tts-portuguese/Alba"));
  const order = [...new Set(list.map((voice: any) => voice.language.split("-")[0]))];
  assert.deepEqual(order.slice(0, 2), ["en", "pt"]);
  assert.equal(new Set(keys).size, keys.length, "each voice once");
  assert.ok(
    list.every((voice: any) => voice.language),
    "every row says its language",
  );
});

test("a Brazilian owner gets the Portuguese voices first, labelled, then English, then the rest", () => {
  const models = t3Catalog();
  const preferred = preferredLanguages(["pt-BR", "pt-BR", "en-US"]);
  assert.deepEqual(preferred, ["pt-BR", "en-US"]);
  const list = voiceList(models, preferred);
  assert.deepEqual(
    list.slice(0, 4).map((voice: any) => [voice.key, voice.language]),
    [
      ["kokoro-82m/pf_dora", "pt-BR"],
      ["kokoro-82m/pm_alex", "pt-BR"],
      ["kokoro-82m/pm_santa", "pt-BR"],
      ["pocket-tts-portuguese/Alba", "pt"],
    ],
    "Kokoro's Brazilian voices are the first rows, so the first download offered is Dora",
  );
  const firstEnglish = list.findIndex((voice: any) => speaks(voice, "en"));
  const lastPortuguese = list.findLastIndex((voice: any) => speaks(voice, "pt"));
  assert.ok(lastPortuguese < firstEnglish, "every Portuguese voice before the English ones");
  assert.ok(
    list.some((voice: any) => voice.key === "kokoro-82m/af_heart"),
    "English stays available",
  );
  assert.ok(list.some((voice: any) => voice.key === "kokoro-82m/ef_dora" && voice.language === "es"));
  assert.ok(!list.some((voice: any) => voice.model === "qwen3-tts-1.7b"), "a big model not downloaded stays out");

  // A model of many languages on the computer is listed once, under the owner's language
  const withQwen = voiceList(
    models.map((model: any) => (model.id === "qwen3-tts-1.7b" ? { ...model, install: installed(2817 * MB) } : model)),
    preferred,
  );
  const ryan = withQwen.filter((voice: any) => voice.key === "qwen3-tts-1.7b/Ryan");
  assert.equal(ryan.length, 1);
  assert.equal(ryan[0].language, "pt");

  // Nothing said at all: Portuguese, then English, as the browser's own voices are sorted
  assert.deepEqual(preferredLanguages(["", null, undefined]), ["pt-BR", "en-US"]);
  assert.deepEqual(preferredLanguages(["pt_BR", "en-GB", "pt-PT"]), ["pt-BR", "en-GB"]);
});

test("a T3 without Portuguese voices: none is listed for it and the browser's reads Portuguese replies", () => {
  const models = t3Catalog({ kokoroOnDisk: true, portuguese: false });
  const list = voiceList(models, preferredLanguages(["pt-BR"]));
  assert.ok(list.length > 0, "the other languages are still there");
  assert.ok(!list.some((voice: any) => speaks(voice, "pt-BR")), "so Settings says T3 has no voice in Portuguese");
  assert.deepEqual(pickVoice(models, readReplyVoices(null), "atlas", "pt-BR"), {
    kind: "browser",
    lost: null,
    reason: "none",
  });
  assert.equal(pickVoice(models, readReplyVoices(null), "atlas", "en-US").voice.key, "kokoro-82m/af_heart");
});

test("which voice reads a bot's reply: its own, the one for all, the first downloaded, else the browser's", () => {
  const ready = [kokoro(installed(208 * MB)), pocket(installed(182 * MB))];
  const none = readReplyVoices(null);
  assert.equal(
    pickVoice(ready, none, "atlas", "pt-BR").voice.key,
    "kokoro-82m/pf_dora",
    "no choice: the first downloaded",
  );
  assert.deepEqual(pickVoice([kokoro()], none, "atlas", "pt-BR"), { kind: "browser", lost: null, reason: "none" });
  assert.deepEqual(pickVoice(null, none, "atlas", "pt-BR"), { kind: "browser", lost: null, reason: "none" });

  const choice = readReplyVoices({
    voice: { model: "kokoro-82m", voice: "pm_alex" },
    bots: { saude: { model: "pocket-tts-portuguese", voice: "Anna" }, dev: "browser" },
  });
  assert.equal(pickVoice(ready, choice, "atlas", "pt").voice.key, "kokoro-82m/pm_alex", "the one for all");
  assert.equal(pickVoice(ready, choice, "saude", "pt").voice.key, "pocket-tts-portuguese/Anna", "its own");
  assert.deepEqual(pickVoice(ready, choice, "dev", "pt"), { kind: "browser", lost: null, reason: "chosen" });

  const english = pickVoice([kokoro(installed(208 * MB))], choice, "atlas", "en-US");
  assert.equal(english.voice.key, "kokoro-82m/af_heart", "an English reply isn't read by a Portuguese voice");
  assert.deepEqual(pickVoice([pocket(installed(182 * MB))], choice, "saude", "en"), {
    kind: "browser",
    lost: null,
    reason: "language",
  });

  const gone = pickVoice([kokoro(), pocket(installed(182 * MB))], choice, "atlas", "pt");
  assert.equal(gone.kind, "browser");
  assert.equal(gone.reason, "lost", "the chosen voice was deleted: the browser's reads, and Settings says so");
  assert.equal(gone.lost.name, "Alex");
  assert.equal(findVoice([kokoro()], { model: "kokoro-82m", voice: "nobody" }), null);
});

test("the saved choice: the gateway takes a voice, the browser, or nothing, per bot, and refuses anything else", () => {
  assert.deepEqual(readReplyVoices(undefined), { voice: null, bots: {} });
  assert.deepEqual(readReplyVoices({ voice: "robot", bots: { "a b": "browser", ok: "browser", bad: { model: 1 } } }), {
    voice: null,
    bots: { ok: "browser" },
  });
  const good = replyVoicesPatch({ voice: { model: "kokoro-82m", voice: "pf_dora" }, bots: { atlas: "browser" } });
  assert.ok("value" in good);
  assert.deepEqual(chosenVoice(good.value, "atlas"), "browser");
  assert.deepEqual(chosenVoice(good.value, "saude"), { model: "kokoro-82m", voice: "pf_dora" });
  for (const bad of [
    null,
    [],
    { voice: "loud" },
    { voice: { model: "../etc", voice: "x" } },
    { bots: [] },
    { bots: { atlas: { model: "kokoro-82m" } } },
    { bots: { "../x": "browser" } },
  ])
    assert.ok("error" in replyVoicesPatch(bad), JSON.stringify(bad));
});

// ── Listen with a local voice ──────────────────────────────────────────────────────────────────────────────────────

/** The parts of SpeechSynthesisUtterance the engine uses; a listener is kept as its `on…` property. */
const utterance = (text: string): any => {
  const made: any = { text, rate: 1, lang: "", voice: null };
  made.addEventListener = (type: string, listener: unknown) => {
    made[`on${type}`] = listener;
  };
  return made;
};

/** A clock a test drives, and a browser whose speech starts on `start()`. */
function world() {
  let clockMs = 0;
  const timers: { at: number; run: () => void; id: number }[] = [];
  let nextId = 1;
  const spoken: any[] = [];
  let current: any = null;
  const synth = {
    speak(said: any) {
      spoken.push(said);
      current = said;
    },
    cancel() {
      const gone = current;
      current = null;
      gone?.onerror?.({ error: "interrupted" });
    },
    getVoices: () => [{ voiceURI: "luciana", name: "Luciana", lang: "pt-BR", default: true }],
  };
  const deps = {
    synth,
    utterance,
    settings: () => ({ voice: null, rate: 1, lang: "" }),
    browserLanguage: () => "pt-BR",
    now: () => clockMs,
    setTimeout: (run: () => void, ms: number) => {
      const id = nextId++;
      timers.push({ at: clockMs + ms, run, id });
      return id;
    },
    clearTimeout: (id: unknown) => {
      const at = timers.findIndex((timer) => timer.id === id);
      if (at >= 0) timers.splice(at, 1);
    },
    setInterval: (run: () => void, ms: number) => {
      const id = nextId++;
      const again = () => timers.push({ at: clockMs + ms, run: () => (run(), again()), id });
      again();
      return id;
    },
    clearInterval: (id: unknown) => {
      for (let at = timers.length - 1; at >= 0; at--) if (timers[at]!.id === id) timers.splice(at, 1);
    },
  };
  return {
    deps,
    spoken,
    advance(ms: number) {
      const to = clockMs + ms;
      for (;;) {
        timers.sort((a, b) => a.at - b.at);
        const due = timers[0];
        if (!due || due.at > to) break;
        clockMs = due.at;
        timers.shift();
        due.run();
      }
      clockMs = to;
    },
  };
}

/** A local voice: `open` gives a track a test drives (start, end, error), and records what it was asked. */
function localVoice({ none = false } = {}) {
  const asked: any[] = [];
  const tracks: any[] = [];
  const speech = {
    async open(request: any) {
      asked.push(request);
      if (none) return null;
      const track: any = {
        name: "Dora",
        at: 0,
        stopped: false,
        on: null as null | ((event: string) => void),
        start(on: (event: string) => void) {
          track.on = on;
        },
        position: () => track.at,
        duration: () => 9,
        stop() {
          track.stopped = true;
        },
      };
      tracks.push(track);
      return track;
    },
  };
  return { speech, asked, tracks };
}
const settle = () => new Promise((resolve) => setImmediate(resolve));
const PT =
  "Achei. O commit reduziu o pool do Postgres de 20 para 5 conexões. Com o tráfego da manhã, as requisições esperam.";

test("Listen plays the bot's local voice: its name, its clock, its end; the browser stays quiet", async () => {
  const w = world();
  const voice = localVoice();
  const listen = createListen({ ...w.deps, local: () => voice.speech });
  const done = listen.play({ id: "r1", text: PT, bot: "atlas", label: "Atlas" });
  await settle();
  assert.equal(voice.asked[0].bot, "atlas");
  assert.equal(voice.asked[0].lang, "pt-BR");
  assert.equal(listen.getSnapshot().phase, "loading");
  assert.equal(listen.getSnapshot().voice, "Dora");
  const track = voice.tracks[0];
  track.on("start");
  await done;
  assert.equal(listen.getSnapshot().phase, "playing");
  assert.equal(listen.getSnapshot().total, 9, "T3's length once the audio knows it");
  track.at = 3;
  w.advance(300);
  assert.equal(listen.getSnapshot().elapsed, 3);
  assert.equal(w.spoken.length, 0, "the browser never spoke");
  track.on("end");
  assert.deepEqual(listen.getSnapshot(), IDLE);
});

test("no local voice, or one that never starts: the browser's reads the reply instead", async () => {
  const w = world();
  const none = localVoice({ none: true });
  const listen = createListen({ ...w.deps, local: () => none.speech });
  await listen.play({ id: "r1", text: PT, bot: "atlas" });
  assert.equal(w.spoken.length, 1, "nothing local for this bot: the browser's voice");
  assert.equal(listen.getSnapshot().voice, null);

  const w2 = world();
  const slow = localVoice();
  const listen2 = createListen({ ...w2.deps, local: () => slow.speech });
  const done = listen2.play({ id: "r2", text: PT, bot: "atlas" });
  await settle();
  w2.advance(LOCAL_START_WAIT_MS + 10);
  await done;
  assert.equal(slow.tracks[0].stopped, true, "the silent track is stopped");
  assert.equal(w2.spoken.length, 1, "and the browser reads");
  assert.equal(listen2.getSnapshot().voice, null);

  const w3 = world();
  const broken = localVoice();
  const listen3 = createListen({ ...w3.deps, local: () => broken.speech });
  const done3 = listen3.play({ id: "r3", text: PT });
  await settle();
  broken.tracks[0].on("error");
  await done3;
  assert.equal(w3.spoken.length, 1, "an error before the first sound: the browser reads");
});

test("Stop, or another reply, silences the local voice; an error after it started is a failure", async () => {
  const w = world();
  const voice = localVoice();
  const listen = createListen({ ...w.deps, local: () => voice.speech });
  const first = listen.play({ id: "r1", text: PT });
  await settle();
  voice.tracks[0].on("start");
  await first;
  const second = listen.play({ id: "r2", text: PT });
  assert.equal(voice.tracks[0].stopped, true, "the first stops when another starts");
  await settle();
  voice.tracks[1].on("start");
  await second;
  voice.tracks[1].on("error");
  assert.equal(listen.getSnapshot().phase, "failed");
  assert.equal(listen.getSnapshot().failure, "error");
  assert.equal(voice.tracks[1].stopped, true);

  const third = listen.play({ id: "r3", text: PT, preview: { model: "kokoro-82m", voice: "pm_alex" } });
  await settle();
  assert.deepEqual(voice.asked[2].voice, { model: "kokoro-82m", voice: "pm_alex" }, "a preview names its voice");
  listen.stop();
  await third;
  assert.equal(voice.tracks[2].stopped, true);
  assert.deepEqual(listen.getSnapshot(), IDLE);
});
