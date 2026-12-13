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
const { voicesFor, pickVoice, findVoice, describeVoice } = await load("../src/lib/kinbot/replyVoices.ts");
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
