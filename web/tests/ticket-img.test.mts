// (#245) A picture whose address carries the read ticket never stays broken: it asks for a new ticket, and is tried again
// whenever there is one. No DOM node goes into an assert.
import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, test } from "node:test";
import { MessageChannel } from "node:worker_threads";
import { fileURLToPath, pathToFileURL } from "node:url";
import { JSDOM } from "jsdom";
import { buildOnce, entryChunk } from "./support.mts";

const window = new JSDOM("<!doctype html><body></body>", { url: "http://127.0.0.1:3780/", pretendToBeVisual: true })
  .window as any;
for (const key of [
  "window",
  "document",
  "navigator",
  "location",
  "localStorage",
  "HTMLElement",
  "Element",
  "Node",
  "Event",
])
  Object.defineProperty(globalThis, key, { configurable: true, value: window[key] });
const globals = globalThis as any;
// React's own scheduler holds one open: closed at the end, or the process never ends.
const channels: MessageChannel[] = [];
globals.MessageChannel = class extends MessageChannel {
  constructor() {
    super();
    channels.push(this);
  }
};
globals.IS_REACT_ACT_ENVIRONMENT = true;
const clock = globalThis.setInterval;
globals.setInterval = (...args: Parameters<typeof clock>) => {
  const timer = clock(...args);
  timer.unref();
  return timer;
};

let ticket = "1.sig";
window.localStorage.setItem("kinbot.pageKey", "k".repeat(43));
window.localStorage.setItem("kinbot.pageTicket", JSON.stringify({ value: ticket, ends: Date.now() + 3600_000 }));
let asked = 0;
globals.fetch = async () => {
  asked++;
  const response = new Response("{}", { headers: { "x-kinbot-ticket": ticket, "x-kinbot-ticket-life": "3600000" } });
  Object.defineProperty(response, "url", { value: "http://127.0.0.1:3780/api/session" });
  return response;
};

const src = fileURLToPath(new URL("../src/", import.meta.url));
const directory = await mkdtemp(join(tmpdir(), "bot-ticket-img-"));
await symlink(fileURLToPath(new URL("../node_modules/", import.meta.url)), join(directory, "node_modules"), "dir");
const bundle = await buildOnce({
  configFile: false,
  logLevel: "silent",
  define: { "process.env.NODE_ENV": '"development"' },
  plugins: [
    {
      name: "ticket-img-test-entry",
      resolveId: (id: string) => (id.endsWith("virtual:ticket-img-tests") ? "\0ticket-img-tests" : undefined),
      load: (id: string) =>
        id === "\0ticket-img-tests"
          ? `
      export { createElement, act } from "react";
      export { createRoot } from "react-dom/client";
      export { installPageKey } from ${JSON.stringify(src + "lib/pageKey.ts")};
      export { TicketImg } from ${JSON.stringify(src + "components/TicketImg.tsx")};`
          : undefined,
    },
  ],
  ssr: { noExternal: true },
  build: { ssr: "virtual:ticket-img-tests", write: false },
} as any);
for (const output of (bundle as any).output)
  if (output.type === "chunk") {
    await mkdir(dirname(join(directory, output.fileName)), { recursive: true });
    await writeFile(join(directory, output.fileName), output.code);
  }
const {
  createElement: h,
  act,
  createRoot,
  installPageKey,
  TicketImg,
} = await import(pathToFileURL(join(directory, (entryChunk(bundle as any) as any).fileName)).href);
installPageKey(globalThis);
const root = createRoot(document.body.appendChild(document.createElement("div")));
after(async () => {
  await act(async () => root.unmount());
  for (const channel of channels) channel.port1.close();
  await rm(directory, { recursive: true, force: true });
  window.close();
});

const shown = () => document.querySelector("img")?.getAttribute("src") ?? null;
const fail = () =>
  act(async () => {
    document.querySelector("img")!.dispatchEvent(new window.Event("error"));
    await new Promise((resolve) => setTimeout(resolve, 10));
  });

test("a picture whose ticket died gets a new one; a broken one comes back with the next ticket, and with the network", async () => {
  let broken = 0;
  await act(async () =>
    root.render(h(TicketImg, { src: "/api/site-icon?domain=a.com", alt: "", onBroken: () => broken++ })),
  );
  assert.equal(shown(), "/api/site-icon?domain=a.com&kinbot_ticket=1.sig", "the stored ticket, before any answer");
  ticket = "2.sig";
  await fail();
  assert.equal(shown(), "/api/site-icon?domain=a.com&kinbot_ticket=2.sig");
  assert.deepEqual([asked, broken], [1, 0]);

  await fail();
  assert.deepEqual([shown(), broken], [null, 1], "the ticket is good: the picture isn't there");
  ticket = "3.sig";
  await act(async () => void (await fetch("/api/session")));
  assert.equal(shown(), "/api/site-icon?domain=a.com&kinbot_ticket=3.sig");

  await fail();
  assert.equal(shown(), null);
  await act(async () => void window.dispatchEvent(new window.Event("online")));
  assert.equal(shown(), "/api/site-icon?domain=a.com&kinbot_ticket=3.sig");

  // Another picture in the same place starts over, and one that takes no ticket is just itself.
  await act(async () => root.render(h(TicketImg, { src: "https://example.com/logo.png", alt: "" })));
  assert.equal(shown(), "https://example.com/logo.png");
  await fail();
  assert.equal(shown(), null);
});
