// fork: the providers store's live stream (docs/design/ROUND-APP.md, R3): what a reconnect means for a task the page holds,
// and a stream the browser gave up on. A fake EventSource stands in for the gateway's SSE.
import assert from "node:assert/strict";
import { after, afterEach, beforeEach, mock, test } from "node:test";
import { forkEnv } from "./fork-harness.mts";

const env = await forkEnv(
  "providers-stream",
  (path) => `export { resetProvidersForTest, useProviders, watchProviders } from ${path("lib/fork/providers.ts")};`,
);
const { resetProvidersForTest, useProviders, watchProviders } = env.mod as any;
after(() => env.close());

class FakeEventSource {
  static instances: FakeEventSource[] = [];
  readyState = 0;
  listeners = new Map<string, ((event: unknown) => void)[]>();
  url: string;
  constructor(url: string) {
    this.url = url;
    FakeEventSource.instances.push(this);
  }
  addEventListener(type: string, listener: (event: unknown) => void) {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), listener]);
  }
  close() {
    this.readyState = 2;
  }
  private dispatch(type: string, event: unknown) {
    for (const listener of this.listeners.get(type) ?? []) listener(event);
  }
  open() {
    this.readyState = 1;
    this.dispatch("open", {});
  }
  emit(type: string, data: unknown) {
    this.dispatch(type, { data: JSON.stringify(data) });
  }
  /** The connection broke: the browser retries by itself (connecting), or gives up (closed). */
  fail(closed: boolean) {
    this.readyState = closed ? 2 : 0;
    this.dispatch("error", {});
  }
}

const claude = (task: unknown = null) => ({
  id: "claudeAgent",
  driver: "claudeAgent",
  name: "Claude",
  installed: true,
  version: "2.1.0",
  enabled: true,
  status: "error",
  message: null,
  signedIn: false,
  account: null,
  canInstall: false,
  signIn: "cli",
  auth: "unauthenticated",
  task,
});
const waiting = {
  kind: "sign-in",
  via: "cli",
  phase: "waiting",
  step: null,
  progress: null,
  interaction: {
    kind: "link",
    url: "https://claude.ai/oauth/authorize?state=secret",
    acceptsCode: true,
    consent: false,
  },
  message: null,
  startedAt: "2026-12-06T12:00:00.000Z",
  expiresAt: null,
};

const realFetch = globalThis.fetch;
const real = { EventSource: (globalThis as any).EventSource };
const task = () => useProviders.getState().list?.find((p: any) => p.id === "claudeAgent")?.task ?? null;
const streams = () => FakeEventSource.instances;
let stop: (() => void) | null = null;

beforeEach(() => {
  resetProvidersForTest();
  FakeEventSource.instances = [];
  (globalThis as any).EventSource = FakeEventSource;
  globalThis.fetch = (async () => ({
    ok: true,
    status: 200,
    json: async () => ({ providers: [claude()] }),
  })) as unknown as typeof fetch;
});
afterEach(() => {
  stop?.();
  stop = null;
  mock.timers.reset();
  globalThis.fetch = realFetch;
  (globalThis as any).EventSource = real.EventSource;
});

test("a sign-in the gateway no longer has is dropped from the first list after a reconnect", async () => {
  stop = watchProviders();
  await env.flush();
  streams()[0].open();
  streams()[0].emit("providers", { providers: [claude()] });
  streams()[0].emit("task", { id: "claudeAgent", task: waiting });
  assert.equal(task()?.phase, "waiting", "the task is on the page");
  // The stream drops for longer than the gateway keeps a task, or the gateway restarts: the new list has no task.
  streams()[0].fail(false);
  streams()[0].open();
  streams()[0].emit("providers", { providers: [claude()] });
  assert.equal(task(), null, 'no "Signing in…" for a task that is gone');
});

test("on one connection a list that missed a task's own event still doesn't wipe it", async () => {
  stop = watchProviders();
  await env.flush();
  streams()[0].open();
  streams()[0].emit("providers", { providers: [claude()] });
  streams()[0].emit("task", { id: "claudeAgent", task: waiting });
  streams()[0].emit("providers", { providers: [claude()] });
  assert.equal(task()?.phase, "waiting", "the list was read before the task began");
});

test("a stream that ends closed is opened again with a growing wait while something watches", async () => {
  mock.timers.enable({ apis: ["setTimeout"] });
  stop = watchProviders();
  streams()[0].open();
  streams()[0].fail(false);
  mock.timers.tick(60_000);
  assert.equal(streams().length, 1, "the browser's own retry is left alone");
  streams()[0].fail(true);
  mock.timers.tick(999);
  assert.equal(streams().length, 1, "not at once");
  mock.timers.tick(1);
  assert.equal(streams().length, 2, "after a second");
  streams()[1].fail(true);
  mock.timers.tick(1_999);
  assert.equal(streams().length, 2);
  mock.timers.tick(1);
  assert.equal(streams().length, 3, "then two seconds");
  streams()[2].open();
  streams()[2].fail(true);
  mock.timers.tick(1_000);
  assert.equal(streams().length, 4, "a stream that opened starts the wait over");
});

test("nobody watching, nothing is opened again", async () => {
  mock.timers.enable({ apis: ["setTimeout"] });
  stop = watchProviders();
  streams()[0].open();
  streams()[0].fail(true);
  stop?.();
  stop = null;
  mock.timers.tick(120_000);
  assert.equal(streams().length, 1);
  stop = watchProviders();
  assert.equal(streams().length, 2, "watching again opens a stream");
  mock.timers.tick(120_000);
  assert.equal(streams().length, 2, "and the wait that was pending didn't open another");
});
