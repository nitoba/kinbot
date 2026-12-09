// fork (#75): "Listen" and "Read new replies aloud", with a fake speech synthesis standing in for the browser's: the
// states a pill goes through, one reply at a time, a language with no voice, the voice that never starts, the estimate
// of the length, and the queue of new replies. No assertion compares a DOM element.
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { test } from "node:test";
import { buildOnce, entryChunk } from "./support.mts";

async function load(path: string): Promise<any> {
  const bundle = await buildOnce({
    configFile: false,
    logLevel: "silent",
    build: { ssr: fileURLToPath(new URL(path, import.meta.url)), write: false },
    ssr: { noExternal: true },
  });
  const directory = await mkdtemp(join(tmpdir(), "fork-listen-"));
  try {
    const file = join(directory, "module.mjs");
    await writeFile(file, entryChunk(bundle).code);
    return await import(pathToFileURL(file).href);
  } finally {
    await rm(directory, { recursive: true });
  }
}
const {
  clock,
  createListen,
  guessLanguage,
  IDLE,
  languageName,
  replyLanguage,
  voiceFor,
  START_WAIT_MS,
  VOICES_WAIT_MS,
} = await load("../src/lib/fork/listen.ts");
const { createReadAloud } = await load("../src/lib/fork/readAloud.ts");
type ListenDeps = any;

/** The parts of SpeechSynthesisUtterance the engine uses; a listener is kept as the `on…` property a test calls. */
const fakeUtterance = (text: string): any => {
  const utterance: any = { text, rate: 1, lang: "", voice: null };
  utterance.addEventListener = (type: string, listener: unknown) => {
    utterance[`on${type}`] = listener;
  };
  return utterance;
};

type Voice = { voiceURI: string; name: string; lang: string; default: boolean };
const LUCIANA: Voice = { voiceURI: "luciana", name: "Luciana", lang: "pt-BR", default: false };
const SAMANTHA: Voice = { voiceURI: "samantha", name: "Samantha", lang: "en-US", default: true };

/** A browser's speech: speak() starts the utterance on the next `step`, which a test drives; cancel() ends what plays with an error. */
function fakeBrowser(voices: Voice[] = [LUCIANA, SAMANTHA], { late = false }: { late?: boolean } = {}) {
  let list = late ? [] : voices;
  const listeners = new Set<() => void>();
  const spoken: any[] = [];
  let current: any = null;
  let cancels = 0;
  let clockMs = 0;
  const timers: { at: number; run: () => void; id: number }[] = [];
  let nextId = 1;
  const synth = {
    speak(utterance: any) {
      spoken.push(utterance);
      current = utterance;
    },
    cancel() {
      cancels++;
      const gone = current;
      current = null;
      gone?.onerror?.({ error: "interrupted" });
    },
    getVoices: () => list,
    addEventListener: (_: string, listener: () => void) => void listeners.add(listener),
    removeEventListener: (_: string, listener: () => void) => void listeners.delete(listener),
  };
  const deps: ListenDeps = {
    synth,
    utterance: (text) => fakeUtterance(text),
    settings: () => ({ voice: null, rate: 1, lang: "" }),
    browserLanguage: () => "pt-BR",
    now: () => clockMs,
    setTimeout: (run, ms) => {
      const id = nextId++;
      timers.push({ at: clockMs + ms, run, id });
      return id;
    },
    clearTimeout: (id) => {
      const at = timers.findIndex((t) => t.id === id);
      if (at >= 0) timers.splice(at, 1);
    },
    setInterval: (run, ms) => {
      const id = nextId++;
      const again = () => {
        timers.push({
          at: clockMs + ms,
          run: () => {
            run();
            again2();
          },
          id,
        });
      };
      const again2 = again;
      again();
      return id;
    },
    clearInterval: (id) => {
      for (let at = timers.length - 1; at >= 0; at--) if (timers[at]!.id === id) timers.splice(at, 1);
    },
  };
  return {
    synth,
    deps,
    spoken,
    listeners,
    get cancels() {
      return cancels;
    },
    get current() {
      return current;
    },
    voicesArrive() {
      list = voices;
      listeners.forEach((listener) => listener());
    },
    /** Time passes; due timers run. */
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
    start() {
      current?.onstart?.();
    },
    end() {
      const done = current;
      current = null;
      done?.onend?.();
    },
  };
}
const settle = () => new Promise((resolve) => setImmediate(resolve));

const PT =
  "Achei. O commit a3f9c21 reduziu o pool do Postgres de 20 para 5 conexões. Com o tráfego da manhã, as requisições esperam na fila.";
const EN =
  "Found it. Commit a3f9c21 dropped the Postgres pool from 20 to 5 connections. With morning traffic, requests wait in line.";

test("idle, loading, playing, then idle again: a reply is read a sentence at a time with the voice for its language", async () => {
  const b = fakeBrowser();
  const listen = createListen(b.deps);
  assert.deepEqual(listen.getSnapshot(), IDLE);
  const phases: string[] = [];
  listen.subscribe(() => phases.push(listen.getSnapshot().phase));
  const playing = listen.play({ id: "r1", text: `${PT} ${PT} ${PT}` });
  assert.equal(listen.getSnapshot().phase, "loading");
  assert.equal(listen.getSnapshot().id, "r1");
  await playing;
  assert.equal(b.spoken.length, 1);
  assert.equal(b.spoken[0].voice.voiceURI, "luciana", "a Portuguese reply gets the Portuguese voice");
  assert.equal(b.spoken[0].lang, "pt-BR");
  b.start();
  assert.equal(listen.getSnapshot().phase, "playing");
  assert.ok(listen.getSnapshot().total >= 1, "an estimate of the length");
  b.advance(1000);
  assert.ok(
    listen.getSnapshot().elapsed >= 0.99 && listen.getSnapshot().elapsed <= 1.5,
    `elapsed ${listen.getSnapshot().elapsed}`,
  );
  while (b.current) {
    b.end();
    b.start();
  }
  assert.equal(listen.getSnapshot().phase, "idle");
  assert.equal(listen.getSnapshot().id, null);
  assert.deepEqual(
    phases.filter((phase, i) => phase !== phases[i - 1]),
    ["loading", "playing", "idle"],
  );
  assert.ok(b.spoken.length >= 2, "long replies go in pieces");
});

test("an English reply is read with an English voice even when the saved voice is Portuguese", async () => {
  const b = fakeBrowser();
  b.deps.settings = () => ({ voice: "luciana", rate: 1.2, lang: "" });
  const listen = createListen(b.deps);
  await listen.play({ id: "r1", text: EN });
  assert.equal(b.spoken[0].voice.voiceURI, "samantha");
  assert.equal(b.spoken[0].rate, 1.2, "the speed saved in Settings");
  await listen.play({ id: "r2", text: PT });
  assert.equal(b.spoken.at(-1).voice.voiceURI, "luciana", "and the saved voice reads Portuguese");
});

test("only one reply plays at a time: starting another stops the first", async () => {
  const b = fakeBrowser();
  const listen = createListen(b.deps);
  await listen.play({ id: "r1", text: PT });
  b.start();
  assert.equal(listen.getSnapshot().id, "r1");
  const before = b.cancels;
  await listen.play({ id: "r2", text: EN });
  assert.ok(b.cancels > before, "the first was cancelled");
  assert.equal(listen.getSnapshot().id, "r2");
  assert.equal(listen.getSnapshot().phase, "loading");
  b.start();
  assert.equal(listen.getSnapshot().phase, "playing");
  assert.equal(listen.getSnapshot().id, "r2");
  // The first one's late "end" must not touch the second.
  listen.stop();
  assert.equal(listen.getSnapshot().phase, "idle");
});

test("Stop ends it at once and what was cancelled is no failure", async () => {
  const b = fakeBrowser();
  const listen = createListen(b.deps);
  await listen.play({ id: "r1", text: PT });
  b.start();
  listen.stop();
  assert.equal(listen.getSnapshot().phase, "idle");
  assert.equal(b.current, null);
  listen.stop();
  assert.equal(listen.getSnapshot().phase, "idle", "a second Stop does nothing");
});

test("a language with no voice fails with its name, and points to Settings (the pill shows 'Open Voice')", async () => {
  const b = fakeBrowser([SAMANTHA]);
  const listen = createListen(b.deps);
  await listen.play({ id: "r1", text: PT });
  const state = listen.getSnapshot();
  assert.equal(state.phase, "failed");
  assert.equal(state.failure, "no-voice");
  assert.equal(state.language, "Português");
  assert.equal(b.spoken.length, 0, "nothing was said in the wrong voice");
  listen.clear();
  assert.equal(listen.getSnapshot().phase, "idle");
});

test("a browser with no speech at all says so", async () => {
  const b = fakeBrowser();
  const listen = createListen({ ...b.deps, synth: null });
  await listen.play({ id: "r1", text: PT });
  assert.equal(listen.getSnapshot().failure, "unsupported");
  await listen.play({ id: "r2", text: "```\ncode\n```" });
  assert.equal(listen.getSnapshot().phase, "failed");
});

test("the voices arrive late: it waits for them, and gives up after a moment", async () => {
  const b = fakeBrowser([LUCIANA], { late: true });
  const listen = createListen(b.deps);
  const first = listen.play({ id: "r1", text: PT });
  await settle();
  assert.equal(listen.getSnapshot().phase, "loading");
  b.voicesArrive();
  await first;
  assert.equal(b.spoken.length, 1, "spoken as soon as the voices came");
  const none = fakeBrowser([], { late: true });
  const quiet = createListen(none.deps);
  const waiting = quiet.play({ id: "r1", text: PT });
  none.advance(VOICES_WAIT_MS + 1);
  await waiting;
  assert.equal(quiet.getSnapshot().failure, "no-voice");
});

test("a voice that never starts fails instead of staying on 'Getting ready…'", async () => {
  const b = fakeBrowser();
  const listen = createListen(b.deps);
  await listen.play({ id: "r1", text: PT });
  assert.equal(listen.getSnapshot().phase, "loading");
  b.advance(START_WAIT_MS + 1);
  assert.equal(listen.getSnapshot().phase, "failed");
  assert.equal(listen.getSnapshot().failure, "error");
  assert.equal(b.current, null, "and what was queued is cancelled");
});

test("an error while speaking is a failure; an interruption is not", async () => {
  const b = fakeBrowser();
  const listen = createListen(b.deps);
  await listen.play({ id: "r1", text: PT });
  b.start();
  b.current.onerror({ error: "synthesis-failed" });
  assert.equal(listen.getSnapshot().phase, "failed");
});

test("the length is an estimate that sharpens as words are spoken", async () => {
  const b = fakeBrowser();
  const listen = createListen(b.deps);
  await listen.play({ id: "r1", text: PT });
  b.start();
  const guess = listen.getSnapshot().total;
  b.advance(3000);
  b.current.onboundary({ charIndex: 70 });
  const after = listen.getSnapshot();
  assert.notEqual(after.total, guess);
  assert.ok(after.total > after.elapsed, "never shorter than what was already spoken");
  assert.equal(clock(12), "0:12");
  assert.equal(clock(41.9), "0:41");
  assert.equal(clock(75), "1:15");
  assert.equal(clock(-3), "0:00");
});

test("which language a reply is in: clear when it is, unsure for code and names", () => {
  assert.equal(guessLanguage(PT), "pt");
  assert.equal(guessLanguage(EN), "en");
  assert.equal(guessLanguage("a3f9c21 main.ts"), null);
  assert.equal(guessLanguage(""), null);
  assert.equal(replyLanguage(PT, { lang: "" }, "en-US"), "pt-BR");
  assert.equal(replyLanguage(EN, { lang: "" }, "pt-BR"), "en-US");
  assert.equal(replyLanguage("ok", { lang: "es-ES" }, "pt-BR"), "es-ES", "when unsure, the saved language");
  assert.equal(languageName("pt-BR"), "Português");
  assert.equal(languageName("en-US"), "English");
});

test("the voice for a language: the saved one only if it speaks it, else the device's own for it, else none", () => {
  const all = [SAMANTHA, LUCIANA, { voiceURI: "joana", name: "Joana", lang: "pt_PT", default: false }];
  assert.equal(voiceFor(all, "joana", "pt-BR")?.voiceURI, "joana");
  assert.equal(voiceFor(all, "joana", "en-US")?.voiceURI, "samantha");
  assert.equal(voiceFor([SAMANTHA], null, "pt-BR"), null);
  assert.equal(voiceFor([], null, "en-US"), null);
});

// ── Read new replies aloud ───────────────────────────────────────────────────────────────────────────────────────

const bot = (id: string, text: string, streaming = false) => ({ kind: "bot", id, text, streaming });
const user = (id: string) => ({ kind: "user", id, text: "oi" });

test("new replies are read; what was there when the chat opened is history, and the setting off reads nothing", async () => {
  const b = fakeBrowser();
  const listen = createListen(b.deps);
  const reader = createReadAloud(listen);
  reader.feed([user("u1"), bot("b1", PT)], { enabled: true, label: "Atlas" });
  await settle();
  assert.equal(b.spoken.length, 0, "history is not read");
  reader.feed([user("u1"), bot("b1", PT), user("u2"), bot("b2", EN, true)], { enabled: true, label: "Atlas" });
  await settle();
  assert.equal(b.spoken.length, 0, "a reply still being written is not read yet");
  reader.feed([user("u1"), bot("b1", PT), user("u2"), bot("b2", EN)], { enabled: true, label: "Atlas" });
  await settle();
  assert.equal(listen.getSnapshot().id, "b2");
  assert.equal(listen.getSnapshot().auto, true, "it gets the bar above the composer");
  assert.equal(listen.getSnapshot().label, "Atlas");
  assert.equal(b.spoken[0].voice.voiceURI, "samantha");
  listen.stop();
  // Off: new replies are noted and never read.
  reader.feed([bot("b1", PT), bot("b2", EN), bot("b3", PT)], { enabled: false, label: "Atlas" });
  await settle();
  assert.equal(listen.getSnapshot().phase, "idle");
  reader.feed([bot("b1", PT), bot("b2", EN), bot("b3", PT)], { enabled: true, label: "Atlas" });
  await settle();
  assert.equal(listen.getSnapshot().phase, "idle", "b3 was seen while off: it isn't read when turned on");
  reader.dispose();
});

test("replies queue and play one after another; a tap on Listen takes over and drops the queue; leaving the chat stops it", async () => {
  const b = fakeBrowser();
  const listen = createListen(b.deps);
  const reader = createReadAloud(listen);
  reader.feed([bot("b0", "x")], { enabled: true, label: "Atlas" });
  reader.feed([bot("b0", "x"), bot("b1", PT), bot("b2", EN)], { enabled: true, label: "Atlas" });
  await settle();
  assert.equal(listen.getSnapshot().id, "b1");
  b.start();
  while (b.current && listen.getSnapshot().id === "b1") {
    b.end();
    b.start();
  }
  await settle();
  assert.equal(listen.getSnapshot().id, "b2", "the second starts when the first ends");
  listen.stop();
  reader.feed([bot("b0", "x"), bot("b1", PT), bot("b2", EN), bot("b3", PT), bot("b4", EN)], {
    enabled: true,
    label: "Atlas",
  });
  await settle();
  assert.equal(listen.getSnapshot().id, "b3");
  await listen.play({ id: "tapped", text: PT });
  assert.equal(listen.getSnapshot().id, "tapped");
  b.start();
  while (b.current && listen.getSnapshot().id === "tapped") {
    b.end();
    b.start();
  }
  await settle();
  assert.equal(listen.getSnapshot().phase, "idle", "b4 was dropped: they chose something else to hear");
  // Leaving the chat stops what the setting started, and only that.
  reader.feed([bot("b0", "x"), bot("b1", PT), bot("b2", EN), bot("b3", PT), bot("b4", EN), bot("b5", EN)], {
    enabled: true,
    label: "Atlas",
  });
  await settle();
  assert.equal(listen.getSnapshot().id, "b5");
  reader.dispose();
  assert.equal(listen.getSnapshot().phase, "idle");
  await listen.play({ id: "tapped2", text: PT });
  const other = createReadAloud(listen);
  other.dispose();
  assert.equal(listen.getSnapshot().id, "tapped2", "a reply the person started is not the chat's to stop");
});

test("a reply that fails to play doesn't stop the ones behind it, and a reply with nothing to say is skipped", async () => {
  const b = fakeBrowser([SAMANTHA]); // no Portuguese voice: b1 fails, b2 is read
  const listen = createListen(b.deps);
  const reader = createReadAloud(listen);
  reader.feed([bot("b0", "x")], { enabled: true, label: "Atlas" });
  reader.feed([bot("b0", "x"), bot("b1", PT), bot("b2", "![a chart](chart.png)"), bot("b3", EN)], {
    enabled: true,
    label: "Atlas",
  });
  await settle();
  await settle();
  assert.equal(listen.getSnapshot().id, "b3", "b1 failed and b3 went on; the image-only b2 was never tried");
  assert.equal(listen.getSnapshot().phase, "loading");
  assert.equal(b.spoken.length, 1);
  assert.match(b.spoken[0].text, /^Found it/);
  reader.dispose();
});

test("leaving the chat stops a Listen started under one of its replies, and only those", async () => {
  const b = fakeBrowser();
  const listen = createListen(b.deps);
  const reader = createReadAloud(listen);
  reader.feed([bot("b1", PT)], { enabled: false, label: "Atlas", live: false });
  await listen.play({ id: "b1", text: PT });
  b.start();
  assert.equal(listen.getSnapshot().phase, "playing");
  reader.dispose();
  assert.equal(listen.getSnapshot().phase, "idle", "this chat's reply stops when the chat is left");
  const other = createReadAloud(listen);
  other.feed([bot("b9", PT)], { enabled: false, label: "Atlas" });
  await listen.play({ id: "settings-preview", text: PT });
  b.start();
  other.dispose();
  assert.equal(listen.getSnapshot().id, "settings-preview", "a preview in Settings is not a chat's");
  listen.stop();
});

test("the whole reply is read, in pieces, not just its first 2000 characters", async () => {
  const b = fakeBrowser();
  const listen = createListen(b.deps);
  const long = Array.from(
    { length: 80 },
    (_, i) => `Esta é a frase número ${i} da resposta, que continua por bastante tempo.`,
  ).join(" ");
  assert.ok(long.length > 4500);
  await listen.play({ id: "r1", text: long });
  for (let guard = 0; b.current && guard < 200; guard++) {
    b.start();
    b.end();
  }
  const said = b.spoken
    .map((u: any) => u.text)
    .join(" ")
    .replace(/\s+/g, " ")
    .trim();
  assert.ok(said.endsWith("número 79 da resposta, que continua por bastante tempo."), "the last sentence was read");
  assert.ok(said.length > 4500);
});
