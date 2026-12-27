// A message kept until its AI plan is back (#423) is a wait, in amber, wherever a bot or a chat is drawn: never "Something went wrong".
import assert from "node:assert/strict";
import test from "node:test";
import { continueId, NOTE_PREFIX, type ReserveView } from "../../shared/reserve.mts";
import { fileURLToPath } from "node:url";
import type { ThreadShell } from "../src/lib/types.ts";
import { buildOnce, entryChunk } from "./support.mts";

const lib = fileURLToPath(new URL("../src/lib/", import.meta.url));
const from = (names: string, file: string) => `export { ${names} } from ${JSON.stringify(`${lib}${file}`)};`;
const bundle = await buildOnce({
  configFile: false,
  logLevel: "silent",
  plugins: [
    {
      name: "reserve-waits-entry",
      resolveId: (id) => (id.endsWith("virtual:reserve-waits") ? "\0reserve-waits" : undefined),
      load: (id) =>
        id === "\0reserve-waits"
          ? [
              from("deriveActivity", "avatarActivity.ts"),
              from("setLocale", "i18n.ts"),
              from("botFace, botLine, chatLive, phoneLine, withOffer", "kinbot/chatStatus.ts"),
              from("asksPerson, limitTaken, withWaits", "kinbot/reserveWaits.ts"),
              from("rosterFace, rosterLine, rosterOf, rosterState", "kinbot/sidebar.ts"),
              from("subagentStatus", "threadFamily.ts"),
              from("buildBlock", "kinbot/whatIDid.ts"),
            ].join("\n")
          : undefined,
    },
  ],
  ssr: { noExternal: true },
  build: { ssr: "virtual:reserve-waits", write: false },
});
const entry = entryChunk(bundle);
assert.ok(entry, "test bundle has an entry point");
globalThis.localStorage ??= { getItem: () => null, setItem: () => {}, removeItem: () => {} } as unknown as Storage;
const {
  asksPerson,
  botFace,
  botLine,
  buildBlock,
  chatLive,
  deriveActivity,
  limitTaken,
  phoneLine,
  rosterFace,
  rosterLine,
  rosterOf,
  rosterState,
  setLocale,
  subagentStatus,
  withOffer,
  withWaits,
} = await import(`data:text/javascript;base64,${Buffer.from(entry.code).toString("base64")}`);

setLocale("pt-BR");
const shell = (more: object = {}) =>
  ({
    id: "main",
    projectId: "p",
    title: "Principal",
    status: "failed",
    activityRunStatus: "failed",
    latestRunId: "r1",
    lastError: "You've hit your limit",
    lastErrorClass: "usage_limit",
    ...more,
  }) as unknown as ThreadShell;
const view = (waiting?: object, more: object = {}) =>
  ({
    threads: { main: { bot: "atlas", events: [], ...(waiting ? { waiting } : {}), ...more } },
  }) as unknown as ReserveView;
const WAITS = { until: null, runId: "r1" };
const shown = (waiting: object) => withWaits({ main: shell() }, view(waiting), "Confira").main!;

test("the sidebar, the lists, the phone's header, the face and its badge say it waits for the plan", () => {
  const thread = shown(WAITS);
  const live = chatLive(thread);
  assert.deepEqual([live.kind, live.line], ["plan", "Esperando o plano"]);
  assert.deepEqual(botLine({ main: live }, "main"), { text: "Esperando o plano", tone: "waiting" });
  assert.equal(phoneLine(live), "esperando o plano");
  assert.equal(botFace({ main: live }), "waiting");
  const bot = { slug: "atlas", name: "Atlas", mainThreadId: "main", projectId: "p" };
  const roster = rosterOf(bot as never, { main: thread }, null, Date.now());
  assert.deepEqual(rosterLine(roster), { text: "Esperando o plano", tone: "waiting" });
  assert.equal(rosterFace(rosterState(roster)), "waiting");
  assert.equal(deriveActivity({ shell: thread as never, status: undefined }, Date.now()).state, "waiting");
  assert.equal(subagentStatus(thread.status), "Esperando o plano");
  assert.equal(withOffer(live).kind, "offer", "what needs a yes is said first");
});

test("one that needs a person asks, and T3's own words come back when it is over or it says something new", () => {
  const asks = shown({ ...WAITS, unsure: ["gmail.send"] });
  assert.equal(chatLive(asks).kind, "question");
  assert.equal(asks.lastError, "Confira");
  for (const ask of ["again", "stuck"]) assert.equal(chatLive(shown({ ...WAITS, ask })).kind, "question", ask);
  const threads = { main: shown(WAITS) };
  assert.equal(withWaits(threads, view(WAITS), ""), threads, "nothing changes, nothing is written");
  assert.deepEqual(withWaits(threads, view(), "").main, shell());
  const again = {
    main: { ...threads.main, ...shell({ status: "running", activityRunStatus: "running", latestRunId: "r2" }) },
  };
  const now = withWaits(again, view(WAITS), "").main!;
  assert.deepEqual([now.status, now.planWait], ["running", undefined]);
  const other = { main: shell({ latestRunId: "r2" }) };
  assert.equal(withWaits(other, view(WAITS), ""), other, "another run's failure is a failure");
});

test("one the person cancelled was stopped by them: nothing went wrong", () => {
  const cancelled = view(undefined, { events: [{ id: "wait:r1", kind: "cancelled", runId: "r1" }] });
  const thread = withWaits({ main: shown(WAITS) }, cancelled, "").main!;
  assert.deepEqual([thread.status, chatLive(thread).kind], ["interrupted", null]);
});

test("one that waited too long needs the person, and nothing went wrong", () => {
  const expired = view(undefined, { events: [{ id: "wait:r1", kind: "expired", runId: "r1" }] });
  const thread = withWaits({ main: shown(WAITS) }, expired, "").main!;
  assert.deepEqual([thread.status, chatLive(thread).kind, thread.lastErrorClass], ["plan-ask", "question", null]);
  assert.notEqual(phoneLine(chatLive(thread)), "algo deu errado");
});

test("a limit the reserve deals with is said by its card alone", () => {
  assert.equal(limitTaken(view(undefined, { took: "r1" }), "main", "r1"), true);
  assert.equal(limitTaken(view(undefined, { took: "r1" }), "main", "r2"), false);
  assert.equal(limitTaken(null, "main", "r1"), false);
});

test("'What I did' of a half the plan stopped waits, or went on: nobody stopped it", () => {
  const evidence = {
    files: [],
    commands: [],
    pages: [],
    messages: [],
    tools: [{ id: "t", name: "gmail", words: "Enviou um e-mail", failed: false, ordinal: 1, count: 1 }],
    bases: [],
    root: "",
  };
  const block = (plan?: "went" | "waits" | "asks") =>
    buildBlock({
      evidence,
      answer: "",
      run: { status: "failed" },
      botName: "Atlas",
      checks: new Map(),
      machine: null,
      offline: false,
      ...(plan ? { plan } : {}),
    } as never);
  assert.equal(block()?.tone, "stopped");
  assert.equal(block("waits")?.badge, "Esperando o plano");
  assert.equal(block("asks")?.badge, "Confira");
  assert.notEqual(block("went")?.tone, "stopped");
});

test("the ids of Kinbot's two messages are told apart", () => {
  assert.equal(continueId("r1").startsWith(NOTE_PREFIX), false);
});

test("held only by its bot's pause, what the person already said asks nothing more of them", () => {
  assert.equal(asksPerson({ ask: "paused" }), true);
  assert.equal(asksPerson({ ask: "paused", yes: true }), false);
});
