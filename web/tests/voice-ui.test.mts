// (#75) Settings › Voice, Listen under a reply and dictation, mounted for real and driven the way a person does it.
// The gateway is the test's `fetch` (a fake OpenAI-compatible service sits behind it, never a real one) and the
// browser's speech and recognition are fakes. No assertion compares a DOM element itself; they read text, attributes and counts.
import assert from "node:assert/strict";
import { after, afterEach, beforeEach, test } from "node:test";
import { moduleEnv } from "./harness.mts";

const env = await moduleEnv("voice-ui", (path) =>
  [
    `export { useState, useRef, useEffect } from "react";`,
    `export { VoiceSection, sortVoices } from ${path("components/kinbot/SettingsVoice.tsx")};`,
    `export { ListenButton } from ${path("components/kinbot/ListenButton.tsx")};`,
    `export { ReadingBar } from ${path("components/kinbot/ReadingBar.tsx")};`,
    `export { DictationNotes, DictationStatus, HeardWords } from ${path("components/kinbot/composer/ComposerVoice.tsx")};`,
    `export { useDictation } from ${path("lib/kinbot/useDictation.ts")};`,
    `export { createListen, resetListen } from ${path("lib/kinbot/listen.ts")};`,
    `export { saveVoicePrefs, readVoicePrefs, VOICE_PREFS_KEY } from ${path("lib/kinbot/voicePrefs.ts")};`,
    `export { rememberReplies } from ${path("lib/kinbot/replyContext.ts")};`,
    `export { clearServiceFailure, noteServiceFailure } from ${path("lib/kinbot/voiceService.ts")};`,
    `export { useApp } from ${path("store.ts")};`,
  ].join("\n"),
);
const { h, mod, click, typeInto, buttonNamed, flush, window } = env;
const {
  useState,
  useRef,
  useEffect,
  VoiceSection,
  sortVoices,
  ListenButton,
  ReadingBar,
  DictationNotes,
  DictationStatus,
  HeardWords,
  useDictation,
  createListen,
  resetListen,
  saveVoicePrefs,
  readVoicePrefs,
  VOICE_PREFS_KEY,
  rememberReplies,
  clearServiceFailure,
  noteServiceFailure,
  useApp,
} = mod as any;
after(() => env.close());

const realFetch = globalThis.fetch;
const KEY = "sk-fake-voice-0123456789abcdef3f9a";
type Call = { method: string; path: string; body?: any };
let calls: Call[] = [];
let service: any;
/** What the gateway says to Test & save: set per test. */
let tested: any;
const NONE = { configured: false, enabled: false, url: null, host: null, model: null, keyLast4: null, lastTest: null };
const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

// ── the browser's speech ─────────────────────────────────────────────────────────────────────────────────────────
type Spoken = { text: string; voice: any; rate: number };
let spoken: Spoken[] = [];
let voices: any[] = [];
let current: any = null;
const fakeSynth = {
  speak(utterance: any) {
    spoken.push({ text: utterance.text, voice: utterance.voice, rate: utterance.rate });
    current = utterance;
  },
  cancel() {
    const gone = current;
    current = null;
    gone?.onerror?.({ error: "interrupted" });
  },
  getVoices: () => voices,
  addEventListener() {},
  removeEventListener() {},
};
const LUCIANA = { voiceURI: "luciana", name: "Luciana", lang: "pt-BR", default: false };
const SAMANTHA = { voiceURI: "samantha", name: "Samantha", lang: "en-US", default: true };
const engine = () => {
  const made = createListen({
    synth: fakeSynth,
    utterance: (text: string) => {
      // A listener is kept as the `on…` property the test calls.
      const utterance: any = { text, rate: 1, lang: "", voice: null };
      utterance.addEventListener = (type: string, listener: unknown) => {
        utterance[`on${type}`] = listener;
      };
      return utterance;
    },
    settings: () => JSON.parse(window.localStorage.getItem("bot.voice") ?? '{"voice":null,"rate":1,"lang":""}'),
    browserLanguage: () => "pt-BR",
  });
  resetListen(made);
  return made;
};

// ── the browser's recogniser ─────────────────────────────────────────────────────────────────────────────────────
class FakeRecognition {
  static last: FakeRecognition | null = null;
  static started = 0;
  listeners: Record<string, ((event: any) => void)[]> = {};
  lang = "";
  maxAlternatives = 1;
  continuous = true;
  interimResults = false;
  addEventListener(type: string, fn: (event: any) => void) {
    (this.listeners[type] ??= []).push(fn);
  }
  start() {
    FakeRecognition.last = this;
    FakeRecognition.started++;
  }
  stop() {
    this.emit("end", {});
  }
  abort() {
    this.emit("end", {});
  }
  emit(type: string, event: any) {
    for (const fn of this.listeners[type] ?? []) fn(event);
  }
}
const heard = (...results: string[][]) => ({
  results: results.map((alternatives) => alternatives.map((transcript) => ({ transcript }))),
});

Object.defineProperty(globalThis, "CustomEvent", { configurable: true, value: window.CustomEvent }); // the page dispatches the settings events on happy-dom
beforeEach(() => {
  calls = [];
  service = { ...NONE };
  tested = { ok: true, ms: 410 };
  spoken = [];
  voices = [LUCIANA, SAMANTHA];
  current = null;
  FakeRecognition.last = null;
  FakeRecognition.started = 0;
  (window as any).SpeechRecognition = FakeRecognition;
  (window as any).speechSynthesis = fakeSynth;
  Object.defineProperty(globalThis.navigator, "language", { configurable: true, value: "pt-BR" });
  globalThis.fetch = (async (url: string, init: RequestInit = {}) => {
    const method = init.method ?? "GET";
    const path = String(url).split("?")[0]!;
    const body = typeof init.body === "string" ? JSON.parse(init.body) : undefined;
    calls.push({ method, path, body });
    if (path === "/api/voice/service" && method === "GET") return json(200, service);
    if (path === "/api/voice/service" && method === "PUT") {
      if (!tested.ok) return json(200, { result: tested, saved: false, service });
      service = {
        configured: true,
        enabled: true,
        url: body.url,
        host: new URL(body.url).host,
        model: body.model || "whisper-1",
        keyLast4: (body.apiKey ?? KEY).slice(-4),
        lastTest: { ms: tested.ms, at: "2026-12-09T10:00:00Z" },
      };
      return json(200, { result: tested, saved: true, service });
    }
    if (path === "/api/voice/service" && method === "PATCH") {
      service = { ...service, enabled: body.enabled };
      return json(200, service);
    }
    if (path === "/api/voice/service" && method === "DELETE") {
      service = { ...NONE };
      return json(200, service);
    }
    if (path === "/api/voice/cloud")
      return json(200, { provider: null, model: null, models: {}, options: {}, hasKey: {} });
    return json(404, { error: "not part of this test" });
  }) as typeof fetch;
  useApp.setState({ connection: "open", page: "chat", settingsSection: null });
});
afterEach(async () => {
  await env.unmount();
  globalThis.fetch = realFetch;
  resetListen(null);
  window.localStorage.clear();
  delete (globalThis as any).MediaRecorder;
  Object.defineProperty(globalThis.navigator, "onLine", { configurable: true, value: true });
  clearServiceFailure();
});

const q = (selector: string, within: ParentNode = document) => within.querySelector<HTMLElement>(selector);
function FakeMediaRecorder() {}
/** The moment what goes away takes to fade out. */
const leave = () =>
  env.act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 220));
  });
const testAndSaveEnabled = () => !buttonNamed("Test & save")!.disabled;
const pill = () => q(".kin-listen")!;
const text = (el: Element | null | undefined) => (el?.textContent ?? "").replace(/\s+/g, " ").trim();
const settle = () =>
  env.act(async () => {
    await flush();
    await flush();
  });
const section = async () => {
  await env.mount(h(VoiceSection));
  await settle();
};
const row = (id: string) => q(`[data-setting="${id}"]`)!;
const radio = (label: string) =>
  [...document.querySelectorAll<HTMLElement>('[role="radio"]')].find((el) => text(el).startsWith(label))!;

// ── Settings › Voice ─────────────────────────────────────────────────────────────────────────────────────────────

test("three cards, as the board draws them, with the copy of each row", async () => {
  await section();
  assert.deepEqual([...document.querySelectorAll("h3")].map(text), [
    "Dictation",
    "Reading replies aloud",
    "Transcription",
  ]);
  assert.match(text(row("voice.language")), /Language.*How the microphone listens\./);
  assert.match(text(row("voice.try")), /Try it.*Say something with English words in it\..*Hold to talk/);
  assert.match(text(row("voice.voice")), /Voice.*From this device\. Other devices pick their own\./);
  assert.match(
    text(row("voice.read-aloud")),
    /Read new replies aloud.*Only while the chat is open and the phone isn't on silent\./,
  );
  assert.match(text(row("voice.preview")), /Preview.*Listen to a sample/);
  assert.match(
    text(q('[data-setting="voice.device"]')),
    /This device.*Free, private, works offline\. Good for most people\./,
  );
  assert.match(
    text(q('[data-setting="voice.service"]')),
    /An OpenAI-compatible service.*Your audio goes to that service\./,
  );
});

test("Language is a segmented control: Português + English terms first for a Portuguese browser, and a pick is remembered on this device", async () => {
  await section();
  const options = [...row("voice.language").querySelectorAll('[role="radio"]')];
  assert.deepEqual(options.map(text), ["Português + English terms", "English", "Português"]);
  assert.deepEqual(
    options.map((el) => el.getAttribute("aria-checked")),
    ["true", "false", "false"],
  );
  await click(options[1]);
  assert.deepEqual(
    [...row("voice.language").querySelectorAll('[role="radio"]')].map((el) => el.getAttribute("aria-checked")),
    ["false", "true", "false"],
  );
  assert.equal(JSON.parse(window.localStorage.getItem(VOICE_PREFS_KEY)!).dictation, "en");
  assert.equal(readVoicePrefs().dictation, "en");
});

test("an older General › Voice language in neither Portuguese nor English still wins, and Voice says so", async () => {
  window.localStorage.setItem("bot.voice", JSON.stringify({ voice: null, rate: 1, lang: "es-ES", t3: false }));
  await section();
  assert.match(
    text(q("[data-voice-override]")),
    /General › Voice language is set to Español de España, so the microphone listens in it\./,
  );
  const button = row("voice.try").querySelector<HTMLButtonElement>('[data-try="hold"]')!;
  await env.act(async () => {
    button.dispatchEvent(new window.PointerEvent("pointerdown", { bubbles: true, button: 0 }));
    await flush();
    await flush();
  });
  assert.equal(FakeRecognition.last!.lang, "es-ES");
  await env.act(async () => {
    FakeRecognition.last!.emit("result", heard(["haz el deploy"]));
    await flush();
  });
  assert.equal(q(".kin-voice-try")!.querySelectorAll("[data-term]").length, 0, "no English terms in another language");
});

test("an English browser starts in English", async () => {
  Object.defineProperty(globalThis.navigator, "language", { configurable: true, value: "en-US" });
  await section();
  assert.equal(row("voice.language").querySelector('[role="radio"][aria-checked="true"]')!.textContent, "English");
});

test("Try it: hold to talk, the words appear with the English terms as chips, and release stops", async () => {
  await section();
  const button = row("voice.try").querySelector<HTMLButtonElement>('[data-try="hold"]')!;
  await env.act(async () => {
    button.dispatchEvent(new window.PointerEvent("pointerdown", { bubbles: true, button: 0 }));
    await flush();
    await flush();
  });
  assert.equal(FakeRecognition.started, 1);
  assert.equal(FakeRecognition.last!.lang, "pt-BR");
  assert.equal(FakeRecognition.last!.maxAlternatives, 3, "mixed speech asks for alternatives");
  assert.match(text(button), /Release to stop/);
  await env.act(async () => {
    FakeRecognition.last!.emit("result", heard(["faz o deploi do brenche mein"]));
    await flush();
  });
  const result = q(".kin-voice-try")!;
  assert.deepEqual([...result.querySelectorAll("[data-term]")].map(text), ["deploy", "branch", "main"]);
  assert.equal(text(result), "faz o deploy do branch main");
  await env.act(async () => {
    button.dispatchEvent(new window.PointerEvent("pointerup", { bubbles: true }));
    await flush();
  });
  assert.match(text(button), /Hold to talk/);
  assert.deepEqual(
    [...q(".kin-voice-try")!.querySelectorAll("[data-term]")].map(text),
    ["deploy", "branch", "main"],
    "the result stays",
  );
});

test("Try it in English shows no chips, and in Português the words are untouched", async () => {
  saveVoicePrefs({ dictation: "en" });
  await section();
  const button = row("voice.try").querySelector<HTMLButtonElement>('[data-try="hold"]')!;
  await env.act(async () => {
    button.dispatchEvent(new window.PointerEvent("pointerdown", { bubbles: true, button: 0 }));
    await flush();
    await flush();
  });
  assert.equal(FakeRecognition.last!.lang, "en-US");
  assert.equal(FakeRecognition.last!.maxAlternatives, 1);
  await env.act(async () => {
    FakeRecognition.last!.emit("result", heard(["run the deploy on main"]));
    await flush();
  });
  assert.equal(q(".kin-voice-try")!.querySelectorAll("[data-term]").length, 0);
  assert.equal(text(q(".kin-voice-try")), "run the deploy on main");
});

test("the voice list is the device's own, the browser's language first; a pick and the speed are saved", async () => {
  voices = [SAMANTHA, { voiceURI: "kyoko", name: "Kyoko", lang: "ja-JP", default: false }, LUCIANA];
  await section();
  const select = row("voice.voice").querySelector<HTMLElement>('[aria-label="Voice"]')!;
  await click(select);
  const labels = [...document.querySelectorAll('[role="option"]')].map(text);
  assert.deepEqual(labels, [
    "Automatic · by the reply's language",
    "Luciana · Português (Brasil)",
    "Samantha · American English",
    "Kyoko · 日本語 (日本)",
  ]);
  await click([...document.querySelectorAll('[role="option"]')].find((el) => text(el).startsWith("Luciana")));
  assert.equal(JSON.parse(window.localStorage.getItem("bot.voice")!).voice, "luciana");
  assert.deepEqual(
    sortVoices(
      [
        { lang: "en-US", name: "B" },
        { lang: "pt-BR", name: "A" },
      ],
      "pt-BR",
    ).map((v: any) => v.name),
    ["A", "B"],
  );
  const slider = row("voice.speed").querySelector<HTMLInputElement>('input[type="range"]')!;
  await typeInto(slider, "1.1");
  assert.equal(JSON.parse(window.localStorage.getItem("bot.voice")!).rate, 1.1);
  assert.match(text(row("voice.speed")), /1\.1×/);
});

test("Read new replies aloud is off by default and is a saved switch", async () => {
  await section();
  const toggle = row("voice.read-aloud").querySelector<HTMLElement>('[role="switch"]')!;
  assert.equal(toggle.getAttribute("aria-checked"), "false");
  await click(toggle);
  assert.equal(readVoicePrefs().readAloud, true);
  assert.equal(row("voice.read-aloud").querySelector('[role="switch"]')!.getAttribute("aria-checked"), "true");
});

test("the preview reads a sample in the chosen voice's language and Stop ends it", async () => {
  engine();
  window.localStorage.setItem("bot.voice", JSON.stringify({ voice: "luciana", rate: 1.1, lang: "", t3: false }));
  await section();
  await click(buttonNamed("Listen to a sample"));
  await settle();
  assert.equal(spoken.length, 1);
  assert.match(spoken[0]!.text, /commit a3f9c21/);
  assert.equal(spoken[0]!.voice.voiceURI, "luciana");
  assert.equal(spoken[0]!.rate, 1.1);
  current.onstart();
  await settle();
  assert.ok(buttonNamed("Stop", row("voice.preview")), "the button becomes Stop while it plays");
  await click(buttonNamed("Stop", row("voice.preview")));
  assert.ok(buttonNamed("Listen to a sample"));
});

// ── Transcription ────────────────────────────────────────────────────────────────────────────────────────────────

test("This device is the default and shows no form; the service reveals Address, Key and Model", async () => {
  await section();
  assert.equal(radio("This device").getAttribute("aria-checked"), "true");
  assert.equal(radio("An OpenAI-compatible service").getAttribute("aria-checked"), "false");
  assert.ok(!q("[data-voice-service-form]"));
  await click(radio("An OpenAI-compatible service"));
  assert.equal(radio("An OpenAI-compatible service").getAttribute("aria-checked"), "true");
  const form = q("[data-voice-service-form]")!;
  assert.deepEqual(
    [...form.querySelectorAll("label")].map((el) => text(el).replace(/\s+/g, " ")),
    ["Address", "Key", "Model"],
  );
  assert.match(text(form), /The key stays in Kinbot's key folder/);
  assert.match(text(form), /Until it works, dictation keeps using this device\./);
  assert.ok(buttonNamed("Test & save")!.disabled, "nothing to test yet");
  assert.equal(calls.filter((c) => c.method !== "GET").length, 0, "choosing it saves nothing");
});

test("Test & save needs a key unless the address is on this computer or the home network (the gateway's rule); the hint line is there", async () => {
  await section();
  await click(radio("An OpenAI-compatible service"));
  const [address] = [...document.querySelectorAll<HTMLInputElement>("[data-voice-service-form] input")];
  assert.match(
    text(q("[data-voice-hint]")),
    /words from your bot's recent replies go to the service with the audio, as a hint/,
  );
  for (const [url, expected] of [
    ["https://api.example.com/v1", false],
    ["http://192.168.1.5:9000/v1", true],
    ["http://172.20.0.1/v1", true],
    ["http://172.32.0.1/v1", false],
    ["http://localhost:8000/v1", true],
  ] as const) {
    await typeInto(address!, url);
    assert.equal(testAndSaveEnabled(), expected, url);
  }
});

test("Test & save: a refused key says so in plain words and saves nothing; a good one saves, and the key is never on the page again", async () => {
  await section();
  await click(radio("An OpenAI-compatible service"));
  const [address, key, model] = [...document.querySelectorAll<HTMLInputElement>("[data-voice-service-form] input")];
  await typeInto(address!, "https://api.groq.com/openai/v1");
  await typeInto(key!, "sk-the-wrong-key-0000");
  await typeInto(model!, "whisper-large-v3-turbo");
  tested = { ok: false, kind: "key", message: "The service answered 401: the key was refused.", status: 401 };
  await click(buttonNamed("Test & save"));
  await settle();
  const put = calls.find((c) => c.method === "PUT")!;
  assert.deepEqual(put.body, {
    url: "https://api.groq.com/openai/v1",
    model: "whisper-large-v3-turbo",
    apiKey: "sk-the-wrong-key-0000",
  });
  assert.equal(
    text(q("[data-voice-problem]")).replace(/\s+/g, " "),
    "The service answered 401: the key was refused. Nothing was saved. Try again",
  );
  assert.match(text(q("[data-voice-service-form]")), /Until it works, dictation keeps using this device\./);
  assert.equal(service.configured, false);
  // A good key.
  tested = { ok: true, ms: 410 };
  await typeInto(key!, KEY);
  await click(buttonNamed("Test & save"));
  await settle();
  assert.ok(!q("[data-voice-problem]"));
  assert.equal(service.configured, true);
  assert.match(text(q("[data-voice-service-saved]")), /Saved · answered in 410 ms/);
  const keyField = [...document.querySelectorAll<HTMLInputElement>("[data-voice-service-form] input")][1]!;
  assert.equal(keyField.value, "••••••••••••3f9a", "dots and the last four characters");
  assert.ok(
    !document.body.innerHTML.includes(KEY) && !document.body.innerHTML.includes("0123456789abcdef"),
    "the key is nowhere on the page",
  );
  assert.equal(window.localStorage.getItem("bot.voice")?.includes("sk-"), undefined, "nor in the browser's storage");
  assert.equal(radio("An OpenAI-compatible service").getAttribute("aria-checked"), "true");
});

test("editing keeps the saved key unless a new one is typed: the request has none", async () => {
  service = {
    configured: true,
    enabled: true,
    url: "https://api.groq.com/openai/v1",
    host: "api.groq.com",
    model: "whisper-large-v3-turbo",
    keyLast4: "3f9a",
    lastTest: { ms: 300, at: "x" },
  };
  await section();
  assert.equal(radio("An OpenAI-compatible service").getAttribute("aria-checked"), "true");
  const [, key, model] = [...document.querySelectorAll<HTMLInputElement>("[data-voice-service-form] input")];
  assert.equal(key!.value, "••••••••••••3f9a");
  await typeInto(model!, "whisper-1");
  await click(buttonNamed("Test & save"));
  await settle();
  assert.equal(calls.find((c) => c.method === "PUT")!.body.apiKey, undefined);
  assert.equal(service.model, "whisper-1");
});

test("This device switches the service off and keeps its setup; the service comes back with one tap", async () => {
  service = {
    configured: true,
    enabled: true,
    url: "https://api.groq.com/openai/v1",
    host: "api.groq.com",
    model: "m",
    keyLast4: "3f9a",
    lastTest: null,
  };
  await section();
  await click(radio("This device"));
  await settle();
  assert.deepEqual(calls.find((c) => c.method === "PATCH")!.body, { enabled: false });
  assert.equal(service.keyLast4, "3f9a");
  assert.equal(radio("This device").getAttribute("aria-checked"), "true");
  assert.ok(!q("[data-voice-service-form]"));
  await click(radio("An OpenAI-compatible service"));
  await settle();
  assert.deepEqual(calls.filter((c) => c.method === "PATCH").at(-1)!.body, { enabled: true });
  assert.ok(q("[data-voice-service-form]"));
});

test("Remove takes the setup away", async () => {
  service = {
    configured: true,
    enabled: true,
    url: "https://api.groq.com/openai/v1",
    host: "api.groq.com",
    model: "m",
    keyLast4: "3f9a",
    lastTest: { ms: 5, at: "x" },
  };
  await section();
  await click(buttonNamed("Remove"));
  await settle();
  assert.equal(
    calls.some((c) => c.method === "DELETE"),
    true,
  );
  assert.equal(radio("This device").getAttribute("aria-checked"), "true");
});

// ── Listen ───────────────────────────────────────────────────────────────────────────────────────────────────────

const REPLY = "Achei. O commit a3f9c21 reduziu o pool do Postgres de 20 para 5 conexões.";

test("Listen: idle, then Getting ready…, then the player with the clock, then Stop folds it back", async () => {
  engine();
  await env.mount(h(ListenButton, { id: "m1", text: REPLY, label: "Atlas" }));

  assert.equal(pill().getAttribute("data-phase"), "idle");
  assert.equal(text(pill()), "Listen");
  assert.equal(pill().getAttribute("aria-label"), "Listen to this reply");
  await click(pill());
  await settle();
  assert.equal(pill().getAttribute("data-phase"), "loading", "waiting for the first word");
  assert.equal(text(pill()), "Getting ready…");
  assert.equal(pill().getAttribute("aria-busy"), "true");
  await env.act(async () => {
    current.onstart();
    await flush();
  });
  assert.equal(pill().getAttribute("data-phase"), "playing");
  assert.match(text(pill()), /^0:00 \/ 0:\d\d$/);
  assert.equal(pill().querySelectorAll(".kin-listen-wave span").length, 7);
  assert.equal(pill().getAttribute("aria-label"), "Stop listening to this reply");
  await click(pill());
  assert.equal(pill().getAttribute("data-settling"), "true", "the wave settles to flat first");
  await env.act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 230));
  });
  assert.equal(pill().getAttribute("data-phase"), "idle");
  assert.equal(current, null);
});

test("only one reply plays at a time: a second Listen takes over and the first folds back", async () => {
  engine();
  await env.mount(
    h("div", null, h(ListenButton, { id: "m1", text: REPLY }), h(ListenButton, { id: "m2", text: REPLY })),
  );
  const [first] = [...document.querySelectorAll<HTMLElement>(".kin-listen")];
  await click(first);
  await settle();
  await env.act(async () => {
    current.onstart();
    await flush();
  });
  assert.equal(document.querySelectorAll('.kin-listen[data-phase="playing"]').length, 1);
  await click(document.querySelectorAll<HTMLElement>(".kin-listen")[1]);
  await settle();
  const [folding, taking] = [...document.querySelectorAll<HTMLElement>(".kin-listen")];
  assert.equal(taking!.getAttribute("data-phase"), "loading", "the second one is getting ready");
  assert.equal(folding!.getAttribute("data-settling"), "true", "the first settles its wave and folds back");
  await env.act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 230));
  });
  assert.equal(document.querySelectorAll<HTMLElement>(".kin-listen")[0]!.getAttribute("data-phase"), "idle");
});

test("no voice for the language: 'Couldn't play this reply', why, and Open Voice goes to Settings › Voice", async () => {
  voices = [SAMANTHA];
  engine();
  await env.mount(h(ListenButton, { id: "m1", text: REPLY }));
  await click(q(".kin-listen"));
  await settle();
  assert.equal(q(".kin-listen")!.getAttribute("data-phase"), "failed");
  assert.equal(text(q(".kin-listen")), "Couldn't play this reply");
  assert.equal(
    text(q(".kin-listen-note")).replace(/\s+/g, " "),
    "This browser has no voice for Português. Pick another in Settings › Voice.Open Voice",
  );
  await click(buttonNamed("Open Voice"));
  assert.equal(useApp.getState().page, "settings");
  assert.equal(useApp.getState().settingsSection, "voice");
});

test("a browser that can't speak says so and offers no Settings", async () => {
  resetListen(
    createListen({
      synth: null,
      utterance: () => ({ addEventListener() {} }) as any,
      settings: () => ({ voice: null, rate: 1, lang: "" }),
      browserLanguage: () => "pt-BR",
    }),
  );
  await env.mount(h(ListenButton, { id: "m1", text: REPLY }));
  await click(q(".kin-listen"));
  await settle();
  assert.match(text(q(".kin-listen-note")), /This browser can't read aloud\./);
  assert.equal(buttonNamed("Open Voice"), undefined);
});

test("the reading bar shows only for a reply the setting started, with Stop", async () => {
  const made = engine();
  await env.mount(h("div", null, h(ReadingBar)));
  assert.ok(!q(".kin-reading"));
  await env.act(async () => {
    void made.play({ id: "m1", text: REPLY, auto: false, label: "Atlas" });
    await flush();
    await flush();
  });
  assert.ok(!q(".kin-reading"), "a tap on Listen has its own pill");
  await env.act(async () => {
    void made.play({ id: "m2", text: REPLY, auto: true, label: "Atlas" });
    await flush();
    await flush();
  });
  assert.equal(text(q(".kin-reading")!).replace(/\s+/g, " "), "Reading Atlas's reply aloudStop");
  await click(buttonNamed("Stop"));
  assert.equal(q(".kin-reading")?.getAttribute("data-leaving"), "true", "it fades out");
  await leave();
  assert.ok(!q(".kin-reading"));
});

// ── dictation in a composer ──────────────────────────────────────────────────────────────────────────────────────

function Composer() {
  const [value, setValue] = useState("");
  const ref = useRef(value);
  useEffect(() => {
    ref.current = value;
  });
  const dictation = useDictation({
    getText: () => ref.current,
    setText: (next: string) => {
      ref.current = next;
      setValue(next);
    },
    threadId: "t1",
  });
  return h(
    "div",
    null,
    h("button", { id: "mic", onClick: () => void dictation.toggle() }, dictation.listening ? "stop" : "mic"),
    h("p", { id: "draft" }, value),
    h(DictationNotes, { dictation }),
    h(HeardWords, { text: value, dictation }),
    (dictation.listening || dictation.transcribing) && h(DictationStatus, { dictation }),
    dictation.listening && h("button", { onClick: () => void dictation.toggle() }, "Done"),
  );
}
const mic = () => document.getElementById("mic")!;
const startDictation = async () => {
  await click(mic());
  await settle();
};

test("dictating: the live text has red dot, clock and language; English terms become chips; Done stops", async () => {
  await env.mount(h(Composer));
  await startDictation();
  const panel = q('[aria-label="Dictating"]')!;
  assert.ok(panel, "the live panel opens");
  assert.equal(panel.querySelectorAll(".kin-rec-dot").length, 1);
  assert.match(text(panel), /0:00Listening… · Português \+ English/);
  await env.act(async () => {
    FakeRecognition.last!.emit("result", heard(["faz o dê ploi do brenche", "faz o deploy do branch"], ["main"]));
    await flush();
  });
  assert.deepEqual([...document.querySelectorAll(".kin-cmp-heard [data-term]")].map(text), [
    "deploy",
    "branch",
    "main",
  ]);
  assert.equal(
    text(document.getElementById("draft")),
    "faz o deploy do branch main",
    "the draft has the words, put right",
  );
  await click(buttonNamed("Done"));
  await leave();
  assert.ok(!q('[aria-label="Dictating"]'));
  assert.equal(text(document.getElementById("draft")), "faz o deploy do branch main");
});

test("words from the bot's recent replies are kept as the bot spelled them", async () => {
  rememberReplies("t1", ["Rode `run_quality` e depois o `deployCheck`."]);
  await env.mount(h(Composer));
  await startDictation();
  await env.act(async () => {
    FakeRecognition.last!.emit("result", heard(["roda o run_quality e o deploycheck"]));
    await flush();
  });
  assert.deepEqual([...document.querySelectorAll("[data-term]")].map(text), ["run_quality", "deployCheck"]);
  assert.equal(text(document.getElementById("draft")), "roda o run_quality e o deployCheck");
  rememberReplies("t1", []);
});

test("typing while it listens wins: the draft is never overwritten", async () => {
  await env.mount(h(Composer));
  await startDictation();
  await env.act(async () => {
    FakeRecognition.last!.emit("result", heard(["faz o deploy"]));
    await flush();
  });
  await env.act(async () => {
    FakeRecognition.last!.emit("result", heard(["faz o deploy do branch"]));
    await flush();
  });
  assert.equal(text(document.getElementById("draft")), "faz o deploy do branch");
});

test("no microphone permission: a notice with How to allow, not a toast, and nothing starts", async () => {
  Object.defineProperty(globalThis.navigator, "permissions", {
    configurable: true,
    value: { query: async () => ({ state: "denied" }) },
  });
  try {
    await env.mount(h(Composer));
    await startDictation();
    assert.equal(FakeRecognition.started, 0);
    const notice = q('[data-kind="no-mic"]')!;
    assert.equal(
      text(notice)
        .replace(/\s+/g, " ")
        .replace(/How to allow.*$/, ""),
      "Kinbot can't use the microphone. Allow it for this site in the browser's settings.",
    );
    assert.doesNotMatch(text(notice), /Site settings/, "the steps wait for the button");
    await click(buttonNamed("How to allow"));
    assert.match(text(q('[data-kind="no-mic"]')), /Microphone to Allow/);
    await click(q('[data-kind="no-mic"] [aria-label="Dismiss"]'));
    await leave();
    assert.ok(!q('[data-kind="no-mic"]'));
  } finally {
    delete (globalThis.navigator as any).permissions;
  }
});

test("a recogniser that is refused at start gives the same notice; the network error says it needs a connection", async () => {
  await env.mount(h(Composer));
  await startDictation();
  await env.act(async () => {
    FakeRecognition.last!.emit("error", { error: "not-allowed" });
    await flush();
  });
  assert.ok(q('[data-kind="no-mic"]'));
  await env.act(async () => {
    FakeRecognition.last!.emit("error", { error: "network" });
    await flush();
  });
  assert.match(text(q('[data-kind="error"]')), /needs a connection/);
});

test("with the service on but the device offline, dictation uses this device and says so", async () => {
  service = {
    configured: true,
    enabled: true,
    url: "https://api.groq.com/openai/v1",
    host: "api.groq.com",
    model: "m",
    keyLast4: "3f9a",
    lastTest: { ms: 5, at: "x" },
  };
  (globalThis as any).MediaRecorder = FakeMediaRecorder;
  Object.defineProperty(globalThis.navigator, "onLine", { configurable: true, value: false });
  await env.mount(h(Composer));
  await startDictation();
  assert.equal(FakeRecognition.started, 1, "the device's own recognition ran");
  assert.equal(
    text(q('[data-kind="fallback"]'))
      .replace(/\s+/g, " ")
      .replace(/ Dismiss$/, ""),
    "You're offline, so the transcription service isn't used. Dictating on this device.",
  );
  assert.equal(
    calls.some((c) => c.path.includes("/transcribe")),
    false,
    "no audio was sent",
  );
});

test("a service that failed a moment ago is not tried again: this device, with the reason in the note", async () => {
  service = {
    configured: true,
    enabled: true,
    url: "https://api.groq.com/openai/v1",
    host: "api.groq.com",
    model: "m",
    keyLast4: "3f9a",
    lastTest: { ms: 5, at: "x" },
  };
  (globalThis as any).MediaRecorder = FakeMediaRecorder;
  noteServiceFailure("The service answered 401: the key was refused.");
  await env.mount(h(Composer));
  await startDictation();
  assert.equal(FakeRecognition.started, 1);
  assert.match(
    text(q('[data-kind="fallback"]')),
    /The transcription service didn't work: The service answered 401: the key was refused\. Dictating on this device until it does\./,
  );
});

test("a service that isn't set up is no note at all", async () => {
  (globalThis as any).MediaRecorder = FakeMediaRecorder;
  await env.mount(h(Composer));
  await startDictation();
  assert.equal(FakeRecognition.started, 1);
  assert.ok(!q('[data-kind="fallback"]'));
});
