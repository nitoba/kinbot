// fork (#89): the dev server pill in the conversation header, drawn as the header's other chips. The page reads the same
// discovery the Details row does (`/api/dev-servers`, answered here by the test); a tap opens the sheet with the addresses.
import assert from "node:assert/strict";
import { after, afterEach, beforeEach, test } from "node:test";
import { forkEnv } from "./fork-harness.mts";

const env = await forkEnv<{
  ConversationHeader: unknown;
  useApp: { setState: (patch: object) => void };
  chip: typeof import("../src/components/fork/DevServerChip.tsx");
}>(
  "dev-server-chip",
  (path) => `export { ConversationHeader } from ${path("components/fork/ConversationHeader.tsx")};
             export { useApp } from ${path("store.ts")};
             export * as chip from ${path("components/fork/DevServerChip.tsx")};`,
);
const { h, mod } = env;
after(() => env.close());
afterEach(() => env.unmount());

const bot = {
  slug: "lab",
  name: "Lab",
  projectId: "project",
  mainThreadId: "main",
  color: "green",
  workspaceRoot: "/tmp/lab",
};
const server = (port: number, extra: object = {}) => ({
  id: `s${port}`,
  bot: "lab",
  project: "Lab",
  machine: "This machine",
  port,
  status: "running",
  urls: [{ kind: "localhost", url: `http://127.0.0.1:${port}` }],
  logs: null,
  ...extra,
});
let payload: { status: string; servers: object[] } = { status: "available", servers: [] };
beforeEach(() => {
  payload = { status: "available", servers: [] };
  globalThis.fetch = (async (url: string) =>
    String(url).startsWith("/api/dev-servers")
      ? new Response(JSON.stringify(payload), { status: 200 })
      : new Response("{}", { status: 404 })) as typeof fetch;
  mod.useApp.setState({ bots: { lab: bot }, threads: {}, providers: [] });
});
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const show = async () => {
  await env.mount(h(mod.ConversationHeader, { bot, threadId: "main", working: false, statusText: "" }));
  await env.act(async () => {
    await wait(260); // past the chip's leave, when the cache still held a server from the test before
  });
};
const chip = () => document.querySelector<HTMLButtonElement>("[data-dev-server-chip]");

test("a running server is a chip in the header with its port, and a tap opens the sheet with the address", async () => {
  payload.servers = [server(3000)];
  await show();
  assert.ok(chip(), "the chip is there");
  assert.equal(chip()!.textContent!.trim(), ":3000");
  assert.equal(chip()!.getAttribute("aria-label"), ":3000, open dev servers status");
  assert.ok(chip()!.classList.contains("kin-chip"), "it arrives and leaves like the header's other chips");
  assert.ok(chip()!.closest(".kin-conv-head"), "in the conversation header");
  assert.ok(!document.querySelector('[role="dialog"]'), "closed until it is tapped");
  await env.click(chip());
  const sheet = document.querySelector('[role="dialog"]');
  assert.ok(sheet, "the sheet opens");
  assert.match(sheet!.textContent!, /Dev servers/);
  assert.match(sheet!.textContent!, /Port 3000 · running/);
  assert.match(sheet!.textContent!, /http:\/\/127\.0\.0\.1:3000/);
});

test("two servers say how many, and a stopped one doesn't count", async () => {
  payload.servers = [server(3000), server(5173), server(9229, { status: "stopped" })];
  await show();
  assert.equal(chip()!.textContent!.trim(), "2 servers");
  assert.equal(env.mod.chip.devServerLabel([3000]), ":3000");
  assert.equal(env.mod.chip.devServerLabel([3000, 5173]), "2 servers");
});

test("no running server, no chip: a stopped one or discovery that isn't available leaves nothing in the header", async () => {
  payload.servers = [server(3000, { status: "stopped" })];
  await show();
  assert.ok(chip() === null, "no chip"); // a boolean: a failing assert never prints a DOM element
  await env.unmount();
  payload = { status: "unavailable", servers: [] };
  await show();
  assert.ok(chip() === null, "no chip"); // a boolean: a failing assert never prints a DOM element
});
