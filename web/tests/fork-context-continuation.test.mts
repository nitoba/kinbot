// fork: "Start fresh with a link back" (#65): the first message of the new chat carries a block the model reads and the
// transcript hides, the digest is short and honest, and the new chat's title counts up.
import assert from "node:assert/strict";
import { test } from "node:test";
import { continuedMessage, digestOf, nextChatTitle, parseContinued } from "../src/lib/fork/continuation.ts";

test("the block round-trips and tells the model where the old chat is", () => {
  const text = continuedMessage(
    { threadId: "thread-ctx-prod", title: "Production server" },
    digestOf([{ role: "user", text: "Why slow?" }]),
  );
  const parsed = parseContinued(text);
  assert.deepEqual(
    { threadId: parsed?.threadId, title: parsed?.title, rest: parsed?.rest },
    { threadId: "thread-ctx-prod", title: "Production server", rest: "" },
  );
  assert.match(text, /t3-thread:\/\/v1\/thread-ctx-prod/);
  assert.match(text, /t3_thread_read \(threadId thread-ctx-prod\)/);
});

test("only a block at the very start is the link; the person's own words are never one", () => {
  assert.equal(parseContinued('hello <continued-from thread="x" title="y">\n…\n</continued-from>'), null);
  assert.equal(parseContinued("Continued from my last chat"), null);
  assert.equal(parseContinued('<continued-from thread="bad id" title="t">\nx\n</continued-from>'), null);
});

test("a title can't break out of the block's attribute", () => {
  const text = continuedMessage({ threadId: "t1", title: 'Evil "><script>\nname' }, "- x");
  assert.equal(parseContinued(text)?.title, "Evil script name");
});

test("the digest is the last ask and the last reply, clipped, with markup taken out", () => {
  const long = "word ".repeat(400);
  const digest = digestOf([
    { role: "user", text: "first ask" },
    { role: "bot", text: "first reply" },
    { role: "user", text: long },
    { role: "bot", text: "Done <b>now</b>" },
  ]);
  const lines = digest.split("\n");
  assert.equal(lines.length, 2);
  assert.ok(lines[0]!.length < 520 && lines[0]!.endsWith("…"));
  assert.match(lines[1]!, /Your last reply: Done now$/);
  assert.match(digestOf([]), /nothing to summarize yet/);
});

test("the new chat's title counts up: Name, Name · 2, Name · 3", () => {
  assert.equal(nextChatTitle("Production server"), "Production server · 2");
  assert.equal(nextChatTitle("Production server · 2"), "Production server · 3");
  assert.equal(nextChatTitle("Production server · 9"), "Production server · 10");
  assert.equal(nextChatTitle(""), "Chat · 2");
});
