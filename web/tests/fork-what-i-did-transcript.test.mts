// fork: a redo in the transcript (issue #64): the message that carries the reference block is drawn as a line ("You marked this
// as not right"), never as a bubble with the block's text, and an ordinary message is untouched.
import assert from "node:assert/strict";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { buildOnce, entryChunk } from "./support.mts";
import { redoMessage } from "../src/lib/fork/redo.ts";

const src = fileURLToPath(new URL("../src/", import.meta.url));
const bundle = await buildOnce({
  configFile: false,
  logLevel: "silent",
  plugins: [
    {
      name: "did-transcript-test",
      resolveId: (id) => (id.endsWith("virtual:did-transcript") ? "\0did-transcript" : undefined),
      load: (id) =>
        id === "\0did-transcript"
          ? `export { buildEntries } from ${JSON.stringify(`${src}lib/transcript.ts`)};`
          : undefined,
    },
  ],
  ssr: { noExternal: true },
  build: { ssr: "virtual:did-transcript", write: false },
});
const { buildEntries } = await import(
  `data:text/javascript;base64,${Buffer.from(entryChunk(bundle).code).toString("base64")}`
);

const message = (ordinal: number, runId: string, text: string) => ({
  id: `m${ordinal}`,
  threadId: "t",
  runId,
  ordinal,
  status: "completed",
  title: null,
  type: "user_message",
  messageId: `msg${ordinal}`,
  createdBy: "user",
  creationSource: "web",
  attachments: [],
  text,
  startedAt: "2026-12-08T10:47:00.000Z",
  completedAt: null,
  updatedAt: "2026-12-08T10:47:00.000Z",
  parentItemId: null,
});
const ctx = {
  bot: { workspaceRoot: "/bots/alpha", adopted: false },
  botsByThread: new Map(),
  tasks: [],
  requests: [],
  runs: [],
};

test("a redo is a line with the note in it, not a bubble with the block's text; other messages are unchanged", () => {
  const redo = redoMessage({
    ref: { runId: "run-1", at: "2026-12-08T10:43:00.000Z" },
    task: "Roll back the deploy",
    note: "The PDF report is missing.",
  });
  const users = buildEntries([message(1, "run-1", "Roll back the deploy"), message(2, "run-2", redo)], ctx).filter(
    (entry: { kind: string }) => entry.kind === "user",
  );
  assert.equal(users.length, 2);
  assert.equal(users[0].redo, undefined);
  assert.equal(users[0].text, "Roll back the deploy");
  assert.equal(users[1].redo, true);
  assert.equal(users[1].text, "The PDF report is missing.");
  assert.equal(users[1].runId, "run-2", "the line links forward to the redo's own turn");
  assert.doesNotMatch(JSON.stringify(users[1]), /redo-of|The person marked/);
});
