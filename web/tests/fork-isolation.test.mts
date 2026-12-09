// fork: the "Isolate bots from Kinbot's secrets" setting's calls and the sentence under its switch.
import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { fileURLToPath } from "node:url";
import { isolationNote, needsPassword, type IsolationStatus } from "../src/lib/fork/isolation.ts";
import { buildOnce, entryChunk } from "./support.mts";

const file = (path: string) => JSON.stringify(fileURLToPath(new URL(path, import.meta.url)));
const bundle = await buildOnce({
  configFile: false,
  logLevel: "silent",
  plugins: [
    {
      name: "fork-isolation-entry",
      resolveId: (id) => (id.endsWith("virtual:fork-isolation") ? "\0fork-isolation" : undefined),
      load: (id) =>
        id === "\0fork-isolation"
          ? `export * from ${file("../src/lib/fork/isolationApi.ts")}; export * from ${file("../src/lib/fork/isolationRotation.ts")};`
          : undefined,
    },
  ],
  ssr: { noExternal: true },
  build: { ssr: "virtual:fork-isolation", write: false },
});
const entry = entryChunk(bundle);
assert.ok(entry, "test bundle has an entry point");
const {
  getIsolation,
  setIsolation,
  getRotation,
  runRotation,
  rotationView,
  rotationWords,
  sessionLine,
  staleSentence,
  RUNNING_STEPS,
} = await import(`data:text/javascript;base64,${Buffer.from(entry.code).toString("base64")}`);

const status = (extra: Partial<IsolationStatus> = {}): IsolationStatus => ({
  supported: true,
  enabled: false,
  active: false,
  wrappers: [],
  error: null,
  ...extra,
});

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});

test("the note says what each state means, and an error is never hidden behind it", () => {
  assert.equal(isolationNote(null, null).tone, "info");
  assert.match(isolationNote(null, "HTTP 503").text, /HTTP 503/);
  assert.equal(isolationNote(null, "HTTP 503").tone, "error");
  const unsupported = isolationNote(status({ supported: false, reason: "bwrap is not installed." }), null);
  assert.match(unsupported.text, /Not available here\. bwrap is not installed\./);
  assert.equal(isolationNote(status({ error: "T3 said no" }), null).tone, "error");
  assert.match(isolationNote(status({ error: "T3 said no" }), null).text, /T3 said no/);
  assert.match(isolationNote(status(), null).text, /^Off\./);
  assert.equal(isolationNote(status({ enabled: true, active: true }), null).tone, "ok");
  assert.match(isolationNote(status({ enabled: true, active: false }), null).text, /isn't launching the sandbox/);
  assert.match(isolationNote(status({ enabled: true, active: null }), null).text, /isn't answering/);
});

test("without a password the switch can't go on, and the note says where the password is set", () => {
  const note = isolationNote(status({ passwordSet: false }), null);
  assert.equal(note.tone, "warn");
  assert.match(note.text, /Settings → Remote access → Password/);
  assert.equal(needsPassword(status({ passwordSet: false })), true);
  assert.equal(needsPassword(status({ passwordSet: true })), false);
  // One already on can always be turned off, and a machine that can't run it says that instead.
  assert.equal(needsPassword(status({ enabled: true, passwordSet: false })), false);
  assert.equal(needsPassword(status({ supported: false, passwordSet: false })), false);
  assert.match(
    isolationNote(status({ enabled: true, active: true, passwordSet: true }), null).text,
    /asks for your password/,
  );
  // A bot that ran before it could read the password in `.env` (or its hash): the line says to change it.
  assert.match(
    isolationNote(status({ enabled: true, active: true, passwordSet: true }), null).text,
    /replace the keys below, and change your Kinbot password/,
  );
});

test("turning it on sends PUT /api/isolation with the choice, and a failure rejects with the gateway's sentence", async () => {
  const seen: string[] = [];
  globalThis.fetch = (async (url: string, init: RequestInit = {}) => {
    seen.push(`${init.method ?? "GET"} ${url} ${init.body ?? ""}`.trim());
    if (init.method === "PUT" && init.body === JSON.stringify({ enabled: true }))
      return Response.json(status({ enabled: true, active: true }));
    if (init.method === "PUT") return Response.json({ error: "bwrap cannot start (test)" }, { status: 502 });
    return Response.json(status());
  }) as typeof fetch;
  assert.equal((await setIsolation(true)).active, true);
  await assert.rejects(setIsolation(false), /bwrap cannot start \(test\)/);
  assert.equal((await getIsolation()).enabled, false);
  assert.deepEqual(seen, [
    'PUT /api/isolation {"enabled":true}',
    'PUT /api/isolation {"enabled":false}',
    "GET /api/isolation",
  ]);
});

// the step "Replace the keys a bot could have copied".
const outcome = (extra: object = {}) => ({
  result: "done" as const,
  at: "2026-12-09T10:00:00.000Z",
  steps: [],
  ...extra,
});
const rotationState = (extra: object = {}) => ({
  available: true,
  blocked: null,
  recovered: null,
  running: false,
  pending: false,
  items: [],
  last: null,
  staleBots: [],
  passwordSet: true,
  passwordInEnv: false,
  ...extra,
});

test("the step is in one of five views, and a run in this page wins over what the gateway remembers", () => {
  const state = rotationState();
  assert.equal(rotationView({ state, outcome: null, running: false }), "offer");
  assert.equal(rotationView({ state, outcome: null, running: true }), "running");
  assert.equal(rotationView({ state, outcome: outcome(), running: false }), "done");
  assert.equal(rotationView({ state, outcome: outcome({ result: "failed" }), running: false }), "failed");
  assert.equal(rotationView({ state, outcome: outcome({ result: "rolled-back" }), running: false }), "rolled-back");
  // A run cut off, or one whose undoing failed, is its own view: the gateway finishes it when it starts.
  assert.equal(rotationView({ state: rotationState({ pending: true }), outcome: null, running: false }), "stuck");
  assert.equal(
    rotationView({ state, outcome: outcome({ result: "failed", needsRecovery: "undo" }), running: false }),
    "stuck",
  );
  assert.equal(rotationView({ state, outcome: outcome(), running: true }), "running");
  // Keys replaced but the working copies couldn't be deleted: it is still "done" (the keys stand), with the reason in the line.
  assert.equal(rotationView({ state, outcome: outcome({ needsRecovery: "cleanup" }), running: false }), "done");
  assert.match(
    rotationWords("done", outcome({ needsRecovery: "cleanup", error: "It deletes them when Kinbot starts." }), null)
      .lead,
    /It deletes them when Kinbot starts\.$/,
  );
  // A session outside the sandbox or other computers that sync this one: its own view, before anything runs.
  const sessions = {
    kind: "sessions",
    bots: [{ slug: "writer", name: "Writer", program: "codex", cwd: "/bots/writer", own: false }],
    message: "Writer has an agent session ... never stops one.",
  };
  assert.equal(rotationView({ state: rotationState({ blocked: sessions }), outcome: null, running: false }), "blocked");
  assert.equal(rotationWords("blocked", null, null, sessions).title, "Restart these bots first");
  assert.equal(rotationWords("blocked", null, null, sessions).lead, sessions.message);
  // The words follow what is running: a bot's thread to restart, a session of yours to close, or both.
  assert.equal(
    sessionLine(sessions.bots[0]),
    "Has a Codex session running outside the sandbox. Restart its chat thread in T3 Code.",
  );
  const mine = { slug: "w", name: "Writer", program: "claude", cwd: "/home/me/site", own: true };
  assert.equal(sessionLine(mine), "A session you started yourself in /home/me/site: close it.");
  assert.equal(
    rotationWords("blocked", null, null, { kind: "sessions", bots: [mine], message: "m" }).title,
    "Close these sessions first",
  );
  assert.equal(
    rotationWords("blocked", null, null, { kind: "sessions", bots: [mine, ...sessions.bots], message: "m" }).title,
    "Restart or close these first",
  );
  // A replacement a restart finished says so.
  assert.match(
    rotationWords("done", outcome({ vaultItems: 1 }), null, null, true).lead,
    /^Kinbot was stopped in the middle of this replacement, and finished it/,
  );
  assert.doesNotMatch(rotationWords("done", outcome({ vaultItems: 1 }), null).lead, /was stopped/);
  const peers = {
    kind: "peers",
    peers: 2,
    message: "Replace the keys on a single computer: this one syncs with 2 others.",
  };
  assert.equal(rotationWords("blocked", null, null, peers).title, "Replace the keys on one computer");
  assert.match(rotationWords("blocked", null, null, peers).lead, /syncs with 2 others/);
});

test("the offer promises only what is true: no T3 key, no password, and running sessions must restart", () => {
  const lead = rotationWords("offer", null, null).lead;
  assert.doesNotMatch(lead, /any copy stops working/);
  assert.match(lead, /any copy of the old ones useless/);
  assert.match(lead, /doesn't cover T3 Code's key or your Kinbot password/);
  assert.match(lead, /already running when isolation went on has to be restarted first/);
});

test("each view says what happened in plain words, and a failure says whether anything changed", () => {
  assert.equal(rotationWords("offer", null, null).title, "Replace the keys a bot could have copied");
  assert.match(rotationWords("offer", null, null).lead, /useless/);
  assert.match(rotationWords("offer", null, outcome()).lead, /Last replaced on 2026-12-09/);
  assert.match(rotationWords("offer", null, outcome({ result: "failed" })).lead, /changed nothing/);
  assert.match(rotationWords("offer", null, outcome({ result: "rolled-back" })).lead, /was undone/);
  assert.match(rotationWords("running", null, null).lead, /Keep this page open/);
  assert.match(rotationWords("done", outcome({ vaultItems: 3 }), null).lead, /its 3 saved items read the same/);
  assert.match(rotationWords("done", outcome({ vaultItems: 1 }), null).lead, /its 1 saved item reads the same/);
  assert.match(rotationWords("done", outcome(), null).lead, /chat thread restarts/);
  const failed = rotationWords("failed", outcome({ result: "failed", error: "The room router doesn't open." }), null);
  assert.match(failed.lead, /^Nothing was changed/);
  assert.match(failed.lead, /The room router doesn't open\.$/);
  const back = rotationWords("rolled-back", outcome({ result: "rolled-back", error: "disk full" }), null);
  assert.equal(back.title, "Kinbot put everything back");
  assert.match(back.lead, /old key, as before\. disk full$/);
  assert.match(rotationWords("stuck", null, null).lead, /your vault stays readable. Trying again does that now/);
  assert.match(staleSentence(["Writer"]), /^Writer is still using the old key\. Restart its chat thread/);
  assert.match(
    staleSentence(["Writer", "Coder"]),
    /^Writer, Coder are still using the old key\. Restart their chat threads/,
  );
  // While it runs the card never claims progress it doesn't have, and says T3's key isn't replaced.
  assert.deepEqual(
    RUNNING_STEPS.map((step: { state: string }) => step.state),
    ["running", "running", "running", "running", "skipped"],
  );
});

test("the step reads GET and posts POST /api/isolation/rotation, and a refusal rejects with the gateway's sentence", async () => {
  const seen: string[] = [];
  globalThis.fetch = (async (url: string, init: RequestInit = {}) => {
    seen.push(`${init.method ?? "GET"} ${url}`);
    if (init.method === "POST")
      return Response.json(
        { error: 'Turn on "Isolate bots from Kinbot\'s secrets" first.', code: "needs-isolation" },
        { status: 409 },
      );
    return Response.json(rotationState());
  }) as typeof fetch;
  assert.equal((await getRotation()).available, true);
  await assert.rejects(runRotation(), /Turn on "Isolate bots from Kinbot's secrets" first/);
  assert.deepEqual(seen, ["GET /api/isolation/rotation", "POST /api/isolation/rotation"]);
});
