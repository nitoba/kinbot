// The guide's reducer, its boundary, the file store's seeding and the routes over real HTTP.
import assert from "node:assert/strict";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import {
  applyOnboarding,
  parseAction,
  parseState,
  seedState,
  STEPS,
  stepsLeft,
  type OnboardingAction,
  type OnboardingState,
} from "../shared/onboarding.mts";
import { createOnboardingRoutes, createOnboardingStore } from "./onboarding.mts";
import { later } from "./test-cleanup.mts";

const T0 = 1_000;
const fresh = (): OnboardingState => seedState("new", T0);
const apply = (state: OnboardingState, action: OnboardingAction, now = T0 + 1) => applyOnboarding(state, action, now);

test("a new install starts at T3, active; an existing one is done", () => {
  assert.deepEqual(seedState("new", T0), { status: "active", at: "t3", outcomes: {}, updatedAt: T0 });
  assert.equal(seedState("existing", T0).status, "done");
});

test("complete records the outcome and moves to the next step; the bot's slug is kept", () => {
  let state = apply(fresh(), { op: "complete", step: "t3" });
  assert.equal(state.at, "providers");
  assert.equal(state.outcomes.t3, "done");
  state = apply(state, { op: "skip", step: "providers" });
  assert.equal(state.at, "bot");
  assert.equal(state.outcomes.providers, "skipped");
  state = apply(state, { op: "complete", step: "bot", botSlug: "atlas" });
  assert.equal(state.botSlug, "atlas");
  assert.equal(state.at, "connect", "the optional step for the person's tools comes right after the first bot");
  state = apply(state, { op: "complete", step: "connect" });
  assert.equal(state.at, "app");
  state = apply(state, { op: "complete", step: "app" });
  assert.equal(state.botSlug, "atlas");
});

test("Connect your apps is optional: skipping it lands on the same step as completing it, and it is the fourth of seven", () => {
  assert.deepEqual(STEPS, ["t3", "providers", "bot", "connect", "app", "notify", "ready"]);
  const done = apply({ ...fresh(), at: "connect" }, { op: "complete", step: "connect" });
  const skipped = apply({ ...fresh(), at: "connect" }, { op: "skip", step: "connect" });
  assert.equal(done.at, "app");
  assert.equal(skipped.at, "app");
  assert.deepEqual([done.outcomes.connect, skipped.outcomes.connect], ["done", "skipped"]);
  // A guide saved before the step existed, with no outcome for it, still reads back whole.
  const old = parseState({
    status: "paused",
    at: "app",
    outcomes: { t3: "done", providers: "done", bot: "done" },
    updatedAt: 1,
  });
  assert.ok(old.ok);
  // ...and a six-step guide past `connect` counts it as skipped, so "steps left" isn't one too many
  assert.equal(old.ok && old.value.outcomes.connect, "skipped");
  assert.equal(old.ok && stepsLeft(old.value), 3, "app, notify and ready are left");
  const early = parseState({ status: "paused", at: "bot", outcomes: { t3: "done" }, updatedAt: 1 });
  assert.equal(early.ok && early.value.outcomes.connect, undefined, "a guide before connect still has it ahead");
  assert.equal(
    parseState({ status: "active", at: "connect", outcomes: { connect: "skipped" }, updatedAt: 1 }).ok,
    true,
  );
  assert.equal(parseAction({ op: "skip", step: "connect" }).ok, true);
});

test("the last step has no next one", () => {
  const state = apply({ ...fresh(), at: "ready" }, { op: "complete", step: "ready" });
  assert.equal(state.at, "ready");
});

test("go moves back and forth inside an active guide", () => {
  const there = apply({ ...fresh(), at: "app" }, { op: "go", at: "providers" });
  assert.equal(there.at, "providers");
});

test("pause, resume, finish, dismiss", () => {
  const paused = apply(fresh(), { op: "pause" });
  assert.equal(paused.status, "paused");
  assert.equal(paused.at, "t3");
  assert.equal(apply(paused, { op: "resume" }).status, "active");
  const done = apply(fresh(), { op: "finish" });
  assert.equal(done.status, "done");
  assert.equal(done.outcomes.ready, "done");
  const dismissed = apply(paused, { op: "dismiss" });
  assert.equal(dismissed.status, "done");
  assert.equal(dismissed.outcomes.ready, undefined);
});

test("restart opens at providers, keeps T3 done and clears the rest", () => {
  const was: OnboardingState = {
    status: "done",
    at: "ready",
    outcomes: { t3: "done", providers: "done", bot: "done", app: "skipped", notify: "done", ready: "done" },
    botSlug: "atlas",
    updatedAt: T0,
  };
  const again = apply(was, { op: "restart" });
  assert.deepEqual(again, { status: "active", at: "providers", outcomes: { t3: "done" }, updatedAt: T0 + 1 });
  // an install seeded "done" with no outcomes also starts from a done T3
  assert.deepEqual(apply(seedState("existing", T0), { op: "restart" }).outcomes, { t3: "done" });
});

test("a guide that isn't active ignores step actions; one that isn't paused ignores resume", () => {
  const paused = apply(fresh(), { op: "pause" });
  const done = apply(fresh(), { op: "finish" });
  for (const state of [paused, done]) {
    for (const action of [
      { op: "go", at: "app" },
      { op: "complete", step: "t3" },
      { op: "skip", step: "t3" },
    ] as OnboardingAction[]) {
      assert.equal(apply(state, action), state);
    }
  }
  assert.equal(apply(done, { op: "resume" }), done);
  assert.equal(apply(done, { op: "pause" }), done);
  assert.equal(apply(done, { op: "dismiss" }), done);
});

test("a late complete or skip for an earlier step records its outcome and never moves the person back", () => {
  const ahead: OnboardingState = { ...fresh(), at: "notify", outcomes: { t3: "done", providers: "done" } };
  const lateComplete = apply(ahead, { op: "complete", step: "bot", botSlug: "atlas" });
  assert.equal(lateComplete.at, "notify");
  assert.equal(lateComplete.outcomes.bot, "done");
  assert.equal(lateComplete.botSlug, "atlas");
  const lateSkip = apply(ahead, { op: "skip", step: "app" });
  assert.equal(lateSkip.at, "notify");
  assert.equal(lateSkip.outcomes.app, "skipped");
  // the step the person is on, and one ahead of it, still move forward
  assert.equal(apply(ahead, { op: "complete", step: "notify" }).at, "ready");
  assert.equal(apply(ahead, { op: "skip", step: "ready" }).at, "ready");
  // a person who went Back and answers that step moves on from it, not from where they were
  assert.equal(apply({ ...ahead, at: "providers" }, { op: "complete", step: "providers" }).at, "bot");
  // and the same late action twice is the same as once
  assert.equal(apply(lateComplete, { op: "complete", step: "bot", botSlug: "atlas" }), lateComplete);
});

test("every action is idempotent: the second time changes nothing, updatedAt included", () => {
  const actions: OnboardingAction[] = [
    { op: "go", at: "app" },
    { op: "complete", step: "t3" },
    { op: "complete", step: "bot", botSlug: "atlas" },
    { op: "skip", step: "providers" },
    { op: "pause" },
    { op: "resume" },
    { op: "finish" },
    { op: "dismiss" },
    { op: "restart" },
  ];
  for (const action of actions) {
    for (const start of [fresh(), apply(fresh(), { op: "pause" }), apply(fresh(), { op: "finish" })]) {
      const once = apply(start, action, T0 + 5);
      const twice = apply(once, action, T0 + 9);
      assert.equal(twice, once, `${action.op} from ${start.status}`);
    }
  }
});

test("a no-op keeps the very same state; a change stamps the time", () => {
  const state = fresh();
  assert.equal(apply(state, { op: "resume" }), state);
  assert.equal(apply(state, { op: "pause" }, 77).updatedAt, 77);
});

test("stepsLeft counts what isn't settled", () => {
  assert.equal(stepsLeft(fresh()), STEPS.length);
  const state = apply(apply(fresh(), { op: "complete", step: "t3" }), { op: "skip", step: "providers" });
  assert.equal(stepsLeft(state), STEPS.length - 2);
});

test("parseAction accepts the eight actions and refuses everything else", () => {
  const good: unknown[] = [
    { op: "go", at: "bot" },
    { op: "complete", step: "bot", botSlug: "atlas-2" },
    { op: "complete", step: "t3" },
    { op: "skip", step: "app" },
    { op: "pause" },
    { op: "resume" },
    { op: "finish" },
    { op: "dismiss" },
    { op: "restart" },
  ];
  for (const input of good) assert.equal(parseAction(input).ok, true, JSON.stringify(input));
  const bad: unknown[] = [
    null,
    "go",
    [],
    {},
    { op: "explode" },
    { op: "go" },
    { op: "go", at: "nowhere" },
    { op: "skip", step: 3 },
    { op: "complete", step: "bot", botSlug: "../etc" },
    { op: "complete", step: "bot", botSlug: 7 },
    { op: "complete", step: "bot", botSlug: "A".repeat(80) },
  ];
  for (const input of bad) assert.equal(parseAction(input).ok, false, JSON.stringify(input));
  // extra fields never reach the reducer
  assert.deepEqual(parseAction({ op: "pause", status: "done" }), { ok: true, value: { op: "pause" } });
});

test("parseState refuses a state that isn't whole", () => {
  assert.equal(parseState(fresh()).ok, true);
  assert.equal(parseState({ ...fresh(), status: "gone" }).ok, false);
  assert.equal(parseState({ ...fresh(), at: "x" }).ok, false);
  assert.equal(parseState({ ...fresh(), outcomes: { t3: "maybe" } }).ok, false);
  assert.equal(parseState({ ...fresh(), outcomes: { nope: "done" } }).ok, false);
  assert.equal(parseState({ ...fresh(), updatedAt: "now" }).ok, false);
  assert.equal(parseState(null).ok, false);
});

// ---------- the store ----------

function tempFile(t: TestContext) {
  const dir = mkdtempSync(path.join(tmpdir(), "kin-onboarding-"));
  later(t, () => rmSync(dir, { recursive: true, force: true }));
  return path.join(dir, "app", "onboarding.json");
}
const onDisk = (file: string) => JSON.parse(readFileSync(file, "utf8"));

test("seeding: a first start begins the guide, an existing install has it done", async (t) => {
  const fileNew = tempFile(t);
  const seeded = await createOnboardingStore({ file: fileNew, now: () => T0 }).seed(true);
  assert.equal(seeded.status, "active");
  assert.equal(seeded.at, "t3");
  assert.equal(onDisk(fileNew).status, "active");

  const fileOld = tempFile(t);
  assert.equal((await createOnboardingStore({ file: fileOld, now: () => T0 }).seed(false)).status, "done");
  assert.equal(onDisk(fileOld).status, "done");
});

test("seeding leaves a file that is there alone", async (t) => {
  const file = tempFile(t);
  const first = createOnboardingStore({ file, now: () => T0 });
  await first.seed(true);
  await first.apply({ op: "complete", step: "t3" });
  const again = createOnboardingStore({ file, now: () => T0 + 5 });
  const state = await again.seed(false);
  assert.equal(state.status, "active");
  assert.equal(state.at, "providers");
  assert.equal(onDisk(file).at, "providers");
});

test("a file that can't be read as a state is done, never a surprise guide", async (t) => {
  const file = tempFile(t);
  await createOnboardingStore({ file }).seed(true); // makes the folder
  writeFileSync(file, "{ nope");
  assert.equal((await createOnboardingStore({ file }).get()).status, "done");
  writeFileSync(file, JSON.stringify({ status: "active" }));
  assert.equal((await createOnboardingStore({ file }).get()).status, "done");
});

test("apply saves, broadcasts a change once and stays quiet for a no-op", async (t) => {
  const file = tempFile(t);
  const heard: OnboardingState[] = [];
  const store = createOnboardingStore({ file, now: () => T0, onChange: (state) => heard.push(state) });
  await store.seed(true);
  assert.equal(heard.length, 0);
  await store.apply({ op: "pause" });
  await store.apply({ op: "pause" });
  assert.equal(heard.length, 1);
  assert.equal(heard[0]?.status, "paused");
  assert.equal(onDisk(file).status, "paused");
});

test("concurrent actions run one at a time", async (t) => {
  const file = tempFile(t);
  const store = createOnboardingStore({ file, now: () => T0 });
  await store.seed(true);
  await Promise.all([
    store.apply({ op: "complete", step: "t3" }),
    store.apply({ op: "skip", step: "providers" }),
    store.apply({ op: "complete", step: "bot", botSlug: "atlas" }),
  ]);
  const state = await store.get();
  assert.equal(state.at, "connect");
  assert.deepEqual(state.outcomes, { t3: "done", providers: "skipped", bot: "done" });
});

// ---------- the routes ----------

const send = (res: http.ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}) => {
  res.writeHead(status, { "content-type": "application/json", ...headers });
  res.end(JSON.stringify(body));
};
const readBody = async (req: http.IncomingMessage) => {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk);
  const text = Buffer.concat(chunks).toString("utf8");
  try {
    return text ? JSON.parse(text) : {};
  } catch {
    throw Object.assign(new Error("invalid JSON body"), { status: 400 });
  }
};
const requireJson = (req: http.IncomingMessage) => {
  if (!String(req.headers["content-type"] ?? "").includes("application/json"))
    throw Object.assign(new Error("expected JSON"), { status: 415 });
};

async function serve(t: TestContext, origin = true) {
  const file = tempFile(t);
  const store = createOnboardingStore({ file, now: () => T0 });
  await store.seed(true);
  const routes = createOnboardingRoutes({ store, send, readBody, requireJson, checkOrigin: () => origin });
  const server = http.createServer((req, res) => {
    void routes
      .handle(req, res, new URL(req.url ?? "/", "http://x"))
      .then((handled) => handled || send(res, 404, { error: "no" }))
      .catch((error) => send(res, error.status ?? 500, { error: error.message }));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  later(t, () => server.close());
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const post = (body: unknown, headers: Record<string, string> = { "content-type": "application/json" }) =>
    fetch(`${base}/api/onboarding`, {
      method: "POST",
      headers,
      body: typeof body === "string" ? body : JSON.stringify(body),
    });
  return { base, post, store };
}

test("GET answers with the state, never cached", async (t) => {
  const { base } = await serve(t);
  const response = await fetch(`${base}/api/onboarding`);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("cache-control"), "no-store");
  const body = (await response.json()) as { state: OnboardingState };
  assert.equal(body.state.status, "active");
  assert.equal(body.state.at, "t3");
});

test("POST applies an action and answers with the new state", async (t) => {
  const { post, store } = await serve(t);
  const response = await post({ op: "complete", step: "t3" });
  assert.equal(response.status, 200);
  const body = (await response.json()) as { state: OnboardingState };
  assert.equal(body.state.at, "providers");
  assert.equal((await store.get()).at, "providers");
  // the same action again converges
  const twice = (await (await post({ op: "complete", step: "t3" })).json()) as { state: OnboardingState };
  assert.deepEqual(twice.state, body.state);
});

test("POST refuses what isn't an action before the reducer sees it", async (t) => {
  const { post, store } = await serve(t);
  const before = await store.get();
  for (const body of [{ op: "explode" }, { op: "go", at: "mars" }, { nope: 1 }, [] as unknown]) {
    const response = await post(body);
    assert.equal(response.status, 400, JSON.stringify(body));
    assert.equal(((await response.json()) as { code: string }).code, "bad-action");
  }
  assert.equal((await post("{ not json")).status, 400);
  assert.equal((await post({ op: "pause" }, { "content-type": "text/plain" })).status, 415);
  assert.deepEqual(await store.get(), before);
});

test("POST from another origin is forbidden", async (t) => {
  const { post, store } = await serve(t, false);
  assert.equal((await post({ op: "pause" })).status, 403);
  assert.equal((await store.get()).status, "active");
});

test("other methods and paths aren't this route's", async (t) => {
  const { base } = await serve(t);
  assert.equal((await fetch(`${base}/api/onboarding`, { method: "DELETE" })).status, 404);
  assert.equal((await fetch(`${base}/api/onboarding/x`)).status, 404);
});
