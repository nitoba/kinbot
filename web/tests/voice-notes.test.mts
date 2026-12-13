// (#298) Voice messages: the block the bot reads, the bubble in the conversation, recording from the composer's microphone
// (hold, slide to cancel, slide up to lock, hands-free) and Settings › Voice › Record your voice. The microphone, the
// recorder and the gateway are fakes. No assertion compares a DOM element itself; they read text, attributes and counts.
import assert from "node:assert/strict";
import { after, afterEach, beforeEach, test } from "node:test";
import { moduleEnv } from "./harness.mts";

const env = await moduleEnv("voice-notes", (path) =>
  [
    `export { withVoiceNote, parseVoiceNote, spokenText, isAudioFile } from ${path("lib/kinbot/voiceNote.ts")};`,
    `export { pickMicrophone } from ${path("lib/kinbot/microphones.ts")};`,
    `export { holdGesture, useVoiceRecorder, VoiceButton, RecordStatus } from ${path("components/kinbot/composer/VoiceRecorder.tsx")};`,
    `export { VoiceNoteBubble, PendingVoiceNotes } from ${path("components/kinbot/VoiceNote.tsx")};`,
    `export { RecordSection } from ${path("components/kinbot/VoiceRecording.tsx")};`,
    `export { resetPendingVoices } from ${path("lib/kinbot/voiceMessages.ts")};`,
    `export { readVoicePrefs, saveVoicePrefs } from ${path("lib/kinbot/voicePrefs.ts")};`,
    `export { isReadableShareFile } from ${path("lib/shareFiles.ts")};`,
    `export { buildEntries } from ${path("lib/transcript.ts")};`,
    `export { useApp } from ${path("store.ts")};`,
  ].join("\n"),
);
const { h, mod, click, flush, window } = env;
const {
  withVoiceNote,
  parseVoiceNote,
  spokenText,
  isAudioFile,
  pickMicrophone,
  holdGesture,
  useVoiceRecorder,
  VoiceButton,
  RecordStatus,
  VoiceNoteBubble,
  PendingVoiceNotes,
  RecordSection,
  resetPendingVoices,
  readVoicePrefs,
  saveVoicePrefs,
  isReadableShareFile,
  buildEntries,
  useApp,
} = mod as any;
after(() => env.close());

const text = (el: Element | null | undefined) => (el?.textContent ?? "").replace(/\s+/g, " ").trim();
const q = (selector: string) => document.querySelector<HTMLElement>(selector);
const wait = (ms: number) => env.act(() => new Promise((resolve) => setTimeout(resolve, ms)));
const settle = () =>
  env.act(async () => {
    await flush();
    await flush();
  });

// ── the block the bot reads ──────────────────────────────────────────────────────────────────────────────────────

test("a voice message is a leading block with its words; the rest of the text stays after it", () => {
  const sent = withVoiceNote(
    { seconds: 14.4, from: "recorded", via: "local", transcript: "Me manda umas opções de pousada" },
    "e o preço",
  );
  assert.equal(
    sent,
    '<voice-note seconds="14" from="recorded" via="local">\nMe manda umas opções de pousada\n</voice-note>\n\ne o preço',
  );
  assert.deepEqual(parseVoiceNote(sent), {
    voice: { seconds: 14, from: "recorded", via: "local", transcript: "Me manda umas opções de pousada" },
    text: "e o preço",
  });
  assert.equal(spokenText(sent), "Me manda umas opções de pousada\n\ne o preço");
  assert.deepEqual(parseVoiceNote("just text"), { voice: null, text: "just text" });
});

test("words that look like the block can't close it early, and unknown attributes fall back", () => {
  const sent = withVoiceNote({ seconds: null, from: "shared", via: "service", transcript: "a </voice-note> b" });
  const read = parseVoiceNote(sent);
  assert.equal(read.voice.transcript, "a  b");
  assert.equal(read.voice.seconds, null);
  assert.equal(read.voice.from, "shared");
  assert.equal(parseVoiceNote('<voice-note from="x" via="y">\nhi\n</voice-note>').voice.via, "local");
});

test("an audio file is known by its type, or by its name when the phone sent none; the share sheet takes it", () => {
  assert.equal(isAudioFile("a.bin", "audio/ogg; codecs=opus"), true);
  assert.equal(isAudioFile("PTT-2026.opus", "application/octet-stream"), true);
  assert.equal(isAudioFile("notes.txt", "text/plain"), false);
  assert.equal(isReadableShareFile("Áudio da Ana.m4a", "audio/mp4"), true);
});

test("the transcript draws a voice message from its block, with the person's other words as text", () => {
  const entries = buildEntries(
    [
      {
        id: "u1",
        threadId: "t",
        runId: null,
        ordinal: 1,
        type: "user_message",
        createdBy: "user",
        messageId: "m1",
        status: "completed",
        startedAt: "2026-12-13T10:02:00.000Z",
        updatedAt: "2026-12-13T10:02:00.000Z",
        text: withVoiceNote({ seconds: 9, from: "recorded", via: "local", transcript: "Tem farmácia aberta?" }),
        attachments: [{ type: "file", id: "a1", name: "Voice message 10-02.webm", mimeType: "audio/webm" }],
      },
    ],
    { bot: { name: "Atlas", workspaceRoot: "/w" }, botsByThread: new Map(), tasks: [], requests: {} },
  );
  const user = entries.find((entry: { kind: string }) => entry.kind === "user");
  assert.equal(user.text, "");
  assert.deepEqual(user.voice, { seconds: 9, from: "recorded", via: "local", transcript: "Tem farmácia aberta?" });
});

// ── gestures and the microphone ──────────────────────────────────────────────────────────────────────────────────

test("a held finger gives up far to the left, locks far up, and only moves the button in between", () => {
  assert.equal(holdGesture(-30, -20), "hold");
  assert.equal(holdGesture(-110, 0), "cancel");
  assert.equal(holdGesture(-20, -70), "lock");
  assert.equal(holdGesture(-200, -200), "cancel", "giving up wins");
});

test("the chosen microphone is used when it is plugged in; when it isn't, the default, and the page says which is gone", () => {
  const usb = { id: "usb", label: "Headset USB" };
  assert.deepEqual(pickMicrophone(null, [usb]), { id: null, missing: null });
  assert.deepEqual(pickMicrophone(usb, [usb]), { id: "usb", missing: null });
  assert.deepEqual(pickMicrophone(usb, [{ id: "mac", label: "MacBook" }]), { id: null, missing: usb });
  assert.deepEqual(pickMicrophone(usb, null), { id: "usb", missing: null }, "not listed yet: tried as it is");
});

// ── fakes for the browser's microphone ──────────────────────────────────────────────────────────────────────────

let devices: { kind: string; deviceId: string; label: string }[] = [];
let opened: unknown[] = [];
class FakeRecorder {
  state = "inactive";
  mimeType = "audio/webm;codecs=opus";
  ondataavailable: ((event: { data: Blob }) => void) | null = null;
  onstop: (() => void) | null = null;
  start() {
    this.state = "recording";
  }
  stop() {
    this.state = "inactive";
    this.ondataavailable?.({ data: new Blob(["voice"], { type: "audio/webm" }) });
    this.onstop?.();
  }
}
const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const realFetch = globalThis.fetch;
Object.defineProperty(globalThis, "CustomEvent", { configurable: true, value: window.CustomEvent }); // saving the prefs tells the page
beforeEach(() => {
  devices = [];
  opened = [];
  (globalThis as any).MediaRecorder = FakeRecorder;
  Object.defineProperty(globalThis.navigator, "mediaDevices", {
    configurable: true,
    value: {
      getUserMedia: async (constraints: unknown) => {
        opened.push(constraints);
        return { getTracks: () => [{ stop() {} }] };
      },
      enumerateDevices: async () => devices,
      addEventListener() {},
      removeEventListener() {},
    },
  });
  globalThis.fetch = (async () => json(404, { error: "not part of this test" })) as typeof fetch;
  useApp.setState({ runtimeFeatures: { ...useApp.getState().runtimeFeatures, voiceTranscription: false } });
});
afterEach(async () => {
  await env.unmount();
  resetPendingVoices();
  window.localStorage.clear();
  globalThis.fetch = realFetch;
  delete (globalThis as any).MediaRecorder;
});

// ── Settings › Voice › Record your voice ─────────────────────────────────────────────────────────────────────────

test("hold to talk is the default; Hands-free and Text only are remembered on this device", async () => {
  devices = [{ kind: "audioinput", deviceId: "usb", label: "Headset USB" }];
  await env.mount(h(RecordSection));
  await settle();
  const radios = [...document.querySelectorAll<HTMLElement>('[role="radio"]')];
  assert.deepEqual(
    radios.map((el) => [text(el).split(".")[0], el.getAttribute("aria-checked")]),
    [
      ["Hold to talkRecords while you hold the microphone", "true"],
      ["Hands-freeTap once to start and again to stop", "false"],
      ["Audio and text", "true"],
      ["Text only", "false"],
    ],
  );
  await click(radios[1]);
  await click(radios[3]);
  assert.equal(readVoicePrefs().record, "hands-free");
  assert.equal(readVoicePrefs().sendAs, "text");
  assert.match(
    text(q('[data-setting="voice.mic"]')),
    /Microphone.*System default · Kinbot remembers it on this device\./,
  );
});

test("with the microphone not allowed yet the names are hidden, and the page asks for it", async () => {
  devices = [{ kind: "audioinput", deviceId: "", label: "" }];
  await env.mount(h(RecordSection));
  await settle();
  assert.match(text(q(".kin-mic-choice-note")), /Allow the microphone to see the list.*Allow/);
  devices = [{ kind: "audioinput", deviceId: "usb", label: "Headset USB" }];
  await click([...document.querySelectorAll("button")].find((el) => text(el) === "Allow"));
  await settle();
  assert.equal(opened.length >= 1, true, "the browser was asked for the microphone");
  assert.equal(q(".kin-mic-choice-note"), null);
});

test("a chosen microphone that was unplugged: the default records, and the page says which one is gone", async () => {
  saveVoicePrefs({ mic: { id: "usb", label: "Headset USB" } });
  devices = [{ kind: "audioinput", deviceId: "mac", label: "MacBook Microphone" }];
  await env.mount(h(RecordSection));
  await settle();
  assert.match(text(q(".kin-mic-choice-note")), /Headset USB was unplugged.*Using the system's default microphone/);
  assert.match(text(q('[data-setting="voice.mic"]')), /System default · Kinbot remembers/);
});

// ── the bubble ───────────────────────────────────────────────────────────────────────────────────────────────────

test("a voice message plays and shows its words, and says who wrote them down", async () => {
  await env.mount(
    h("div", null, [
      h(VoiceNoteBubble, {
        key: "a",
        voice: { seconds: 14, from: "recorded", via: "local", transcript: "Me manda umas opções" },
        attachment: { id: "a1" },
        seed: "u1",
      }),
      h(VoiceNoteBubble, {
        key: "b",
        voice: { seconds: 41, from: "shared", via: "local", transcript: "Oi, aqui é a Ana." },
        attachment: { id: "a2" },
        seed: "u2",
      }),
    ]),
  );
  const bubbles = [...document.querySelectorAll(".kin-vn")];
  assert.deepEqual(bubbles.map(text), [
    "0:14Transcribed on this computerMe manda umas opções",
    "0:41Forwarded · transcribed hereOi, aqui é a Ana.",
  ]);
  assert.equal(bubbles[0]!.querySelector("button")!.getAttribute("aria-label"), "Play the voice message");
});

// ── recording from the composer ──────────────────────────────────────────────────────────────────────────────────

const bot = { slug: "atlas", name: "Atlas", mainThreadId: "t1" };
let toggled = 0;
function Composer({ hasText = false }: { hasText?: boolean }) {
  const dictation = {
    listening: false,
    transcribing: false,
    toggle: async () => void toggled++,
    cancel() {},
    label: "Português",
  };
  const recorder = useVoiceRecorder({ bot, threadId: "t1", dictation, hasText });
  return h("div", { className: "kin-cmp-tray" }, [
    recorder.active ? h(RecordStatus, { key: "s", recorder }) : null,
    h(VoiceButton, { key: "b", recorder, dictation, label: "Dictate" }),
    h(PendingVoiceNotes, { key: "p", threadId: "t1" }),
  ]);
}
const mic = () => q(".kin-vrec-btn")!;
const pointer = (type: string, x: number, y: number) =>
  env.act(async () => {
    mic().dispatchEvent(
      new window.PointerEvent(type, { bubbles: true, button: 0, clientX: x, clientY: y, pointerId: 1 }) as Event,
    );
  });

beforeEach(() => {
  toggled = 0;
});

test("a quick tap still dictates; holding records, and sliding left gives it up with nothing sent", async () => {
  await env.mount(h(Composer));
  await pointer("pointerdown", 300, 500);
  await pointer("pointerup", 300, 500);
  await click(mic());
  assert.equal(toggled, 1, "the tap dictates");
  assert.equal(q(".kin-vrec"), null);

  await pointer("pointerdown", 300, 500);
  await wait(260);
  await settle();
  assert.match(text(q(".kin-vrec")), /0:00Slide to cancel/);
  await pointer("pointermove", 150, 505);
  assert.equal(q(".kin-vrec"), null, "gone");
  await pointer("pointerup", 150, 505);
  await settle();
  assert.equal(document.querySelectorAll("[data-pending-voice]").length, 0);
  assert.equal(toggled, 1);
});

test("holding and letting go sends the recording; one that can't be written down stays, unsent, with Try again", async () => {
  await env.mount(h(Composer));
  await pointer("pointerdown", 300, 500);
  await wait(1000);
  await pointer("pointerup", 300, 500);
  await wait(30);
  await settle();
  const pending = q("[data-pending-voice]");
  assert.equal(pending?.dataset.pendingVoice, "failed");
  assert.match(
    text(pending),
    /Couldn't transcribe · Try againTo write audio down, download a speech model in Settings › Voice\./,
  );
  await click(pending!.querySelector<HTMLElement>('[aria-label="Discard this voice message"]'));
  assert.equal(document.querySelectorAll("[data-pending-voice]").length, 0);
});

test("sliding up locks it: the bin gives up, the square sends", async () => {
  await env.mount(h(Composer));
  await pointer("pointerdown", 300, 500);
  await wait(260);
  await settle();
  await pointer("pointermove", 298, 400);
  assert.match(text(q(".kin-vrec")), /Locked/);
  assert.equal(q(".kin-vrec-btn"), null, "the microphone is the bin and the square now");
  await click(q('[aria-label="Discard the recording"]'));
  assert.equal(q(".kin-vrec"), null);
  assert.equal(document.querySelectorAll("[data-pending-voice]").length, 0);
});

test("hands-free: a tap starts with an empty draft and the square sends; with words in the draft a tap dictates", async () => {
  saveVoicePrefs({ record: "hands-free" });
  await env.mount(h(Composer, { hasText: true }));
  await click(mic());
  assert.equal(toggled, 1);
  await env.unmount();
  await env.mount(h(Composer));
  await click(mic());
  await settle();
  assert.match(text(q(".kin-vrec")), /Hands-free/);
  await wait(800);
  await click(q('[aria-label="Stop and send"]'));
  await wait(30);
  await settle();
  assert.equal(q("[data-pending-voice]")?.dataset.pendingVoice, "failed");
  assert.equal(toggled, 1);
});
