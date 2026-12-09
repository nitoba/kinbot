// The Bot's computer screen against a fake T3 stream that paces frames the way T3 does
// (issue #119). T3 sends an empty binary message before a frame whenever nothing is in
// flight, to time the link, and sends nothing more until every binary message is acked.
import assert from "node:assert/strict";
import { after, afterEach, beforeEach, test } from "node:test";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { MessageChannel } from "node:worker_threads";
import { Window } from "happy-dom";
import { buildOnce, domWindow } from "./support.mts";

const channels: MessageChannel[] = [];
globalThis.MessageChannel = class extends MessageChannel {
  constructor() {
    super();
    channels.push(this);
  }
};
const window = domWindow(new Window({ url: "https://bot.example/" }));
for (const key of [
  "window",
  "document",
  "navigator",
  "location",
  "HTMLElement",
  "Element",
  "Node",
  "Event",
  "localStorage",
] as const) {
  Object.defineProperty(globalThis, key, { configurable: true, value: window[key] });
}
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/**
 * T3's viewer socket on a slow link, after `makePreviewFrameWindow` and the send loop in
 * apps/server ServerBrowserStream (T3 PR #47794): an idle window sends `[empty, frame]` in
 * one write, a busy one keeps only the newest frame waiting, and each `ack` retires the
 * oldest binary message in flight.
 */
class FakeT3Stream {
  static OPEN = 1;
  static sockets: FakeT3Stream[] = [];
  readyState = 1;
  url: string;
  onmessage?: (event: { data: unknown }) => void;
  inFlight: Array<"probe" | "frame"> = [];
  waiting: Blob | null = null;
  sent = { probes: 0, frames: 0 };
  acks = 0;
  constructor(url: string) {
    this.url = url;
    FakeT3Stream.sockets.push(this);
  }
  send(value: string) {
    const message = JSON.parse(value) as { type: string };
    if (message.type !== "ack") return;
    this.acks++;
    this.inFlight.shift();
    if (this.inFlight.length === 0 && this.waiting) {
      const frame = this.waiting;
      this.waiting = null;
      this.write(frame);
    }
  }
  close() {
    this.readyState = 3;
  }
  /** Chromium captured a frame. */
  capture(frame: Blob) {
    if (this.inFlight.length > 0) this.waiting = frame;
    else this.write(frame);
  }
  private write(frame: Blob) {
    this.inFlight.push("probe", "frame");
    this.sent.probes++;
    this.sent.frames++;
    this.onmessage?.({ data: new Blob([]) });
    this.onmessage?.({ data: frame });
  }
}
globalThis.WebSocket = FakeT3Stream as unknown as typeof WebSocket;

const directory = await mkdtemp(join(tmpdir(), "bot-computer-stream-"));
const source = fileURLToPath(new URL("../src/components/Computer.tsx", import.meta.url));
const bundle = await buildOnce({
  configFile: false,
  logLevel: "silent",
  define: { "process.env.NODE_ENV": '"development"' },
  ssr: { noExternal: true },
  plugins: [
    {
      name: "computer-stream-test",
      resolveId: (id) => (id.endsWith("virtual:computer-stream-test") ? "\0computer-stream-test" : undefined),
      load: (id) =>
        id === "\0computer-stream-test"
          ? `export { createElement, act } from 'react'; export { createRoot } from 'react-dom/client'; export { ComputerScreen } from ${JSON.stringify(source)};`
          : undefined,
    },
  ],
  build: {
    ssr: "virtual:computer-stream-test",
    write: false,
    rollupOptions: { output: { entryFileNames: "entry.mjs", chunkFileNames: "[name]-[hash].mjs" } },
  },
});
for (const output of bundle.output) {
  const path = join(directory, output.fileName);
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, output.type === "chunk" ? output.code : output.source);
}
const {
  createElement: h,
  act,
  createRoot,
  ComputerScreen,
} = await import(pathToFileURL(join(directory, "entry.mjs")).href);

let root: { render: (node: unknown) => void; unmount: () => void };
let host: HTMLElement;
const flush = () => new Promise((resolve) => setImmediate(resolve));
const settle = (fn: () => void) =>
  act(async () => {
    fn();
    await flush();
  });
const create = URL.createObjectURL;
const revoke = URL.revokeObjectURL;
let blobs = 0;

beforeEach(() => {
  FakeT3Stream.sockets.length = 0;
  URL.createObjectURL = () => `blob:frame-${++blobs}`;
  URL.revokeObjectURL = () => {};
  host = document.createElement("main");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await settle(() => root.unmount());
  document.body.replaceChildren();
  URL.createObjectURL = create;
  URL.revokeObjectURL = revoke;
});
after(async () => {
  for (const channel of channels) {
    channel.port1.close();
    channel.port2.close();
  }
  await window.happyDOM.close();
  await rm(directory, { recursive: true });
});

/** A browser decodes the newest frame it was given; an empty message never loads. */
const paint = (image: HTMLImageElement) => settle(() => image.onload?.(new window.Event("load") as unknown as Event));

test("frames keep flowing after T3's empty latency probe, one ack per binary message", async () => {
  await settle(() => root.render(h(ComputerScreen, { threadId: "thread", tabId: "tab", interactive: false })));
  const stream = FakeT3Stream.sockets.at(-1)!;
  const image = host.querySelector("img")!;
  for (let i = 0; i < 5; i++) {
    await settle(() => stream.capture(new Blob([`jpeg-${i}`], { type: "image/jpeg" })));
    await paint(image);
  }
  assert.equal(stream.sent.frames, 5, "every captured frame reached the viewer");
  assert.equal(stream.sent.probes, 5);
  assert.equal(stream.acks, stream.sent.probes + stream.sent.frames, "T3 expects an ack for every binary message");
  assert.equal(stream.inFlight.length, 0);
  assert.equal(image.getAttribute("src"), `blob:frame-${blobs}`, "the screen shows the newest frame");
});

test("a frame that arrives while the last one is in flight is sent once the viewer acks", async () => {
  await settle(() => root.render(h(ComputerScreen, { threadId: "thread", tabId: "tab", interactive: false })));
  const stream = FakeT3Stream.sockets.at(-1)!;
  stream.send = function (this: FakeT3Stream, value: string) {
    // Hold acks back so the next capture finds the window busy, as on a slow link.
    held.push(value);
  };
  const held: string[] = [];
  await settle(() => stream.capture(new Blob(["first"], { type: "image/jpeg" })));
  await settle(() => stream.capture(new Blob(["second"], { type: "image/jpeg" })));
  assert.equal(stream.sent.frames, 1);
  assert.equal(held.length, 2, "both the probe and the frame are acked without waiting for paint");
  for (const value of held.splice(0)) FakeT3Stream.prototype.send.call(stream, value);
  assert.equal(stream.sent.frames, 2, "the waiting frame follows once the window is empty");
});

test("the empty probe is acked but never painted, and a closed screen acks nothing", async () => {
  await settle(() => root.render(h(ComputerScreen, { threadId: "thread", tabId: "tab", interactive: false })));
  const stream = FakeT3Stream.sockets.at(-1)!;
  const image = host.querySelector("img")!;
  await settle(() => stream.onmessage?.({ data: new Blob([]) }));
  assert.equal(stream.acks, 1);
  assert.equal(image.getAttribute("src"), null, "an empty message is not an image");
  await settle(() => root.unmount());
  stream.onmessage?.({ data: new Blob(["late"], { type: "image/jpeg" }) });
  assert.equal(stream.acks, 1);
  root = createRoot(host);
});
