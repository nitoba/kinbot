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
        id === "\0fork-isolation" ? `export * from ${file("../src/lib/fork/isolationApi.ts")};` : undefined,
    },
  ],
  ssr: { noExternal: true },
  build: { ssr: "virtual:fork-isolation", write: false },
});
const entry = entryChunk(bundle);
assert.ok(entry, "test bundle has an entry point");
const { getIsolation, setIsolation } = await import(
  `data:text/javascript;base64,${Buffer.from(entry.code).toString("base64")}`
);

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
    /change the password/,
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
