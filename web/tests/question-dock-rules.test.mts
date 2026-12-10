// (#227) The rules of the question that rises from behind the composer, one by one: which question is first, whether it opens or
// waits behind the one-line offer, which key answers and which never does, and where the draft goes and comes back from.
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  digitChoice,
  dockMode,
  draftQuote,
  enterAction,
  pendingQuestions,
  QUESTION_ARM_MS,
  TYPING_GRACE_MS,
  settled,
} from "../src/lib/kinbot/questionDock.ts";
import { giveBack } from "../src/lib/kinbot/composerField.ts";
import type { RuntimeRequest, TurnItem } from "../src/lib/types.ts";

const question = { id: "q", question: "Which?", options: [{ label: "A" }, { label: "B" }], allowCustomAnswer: true };
function ask(id: string, at: string, ordinal: number, status = "waiting", threadId = "t1"): TurnItem {
  return {
    id: `item-${id}`,
    threadId,
    runId: null,
    ordinal,
    status,
    title: null,
    type: "user_input_request",
    startedAt: at,
    completedAt: null,
    updatedAt: at,
    parentItemId: null,
    requestId: id,
    questions: [question],
  };
}
const pending = (id: string): RuntimeRequest => ({ id, kind: "user_input", status: "pending" });

test("the oldest waiting question comes first, whatever the order the data lists them in", () => {
  const a = ask("a", "2026-12-09T10:00:00Z", 5);
  const b = ask("b", "2026-12-09T09:00:00Z", 9);
  const data = {
    t1: { items: { [a.id]: a, [b.id]: b }, requests: { a: pending("a"), b: pending("b") }, loaded: true },
  };
  assert.deepEqual(
    pendingQuestions(["t1"], data).map((open) => open.requestId),
    ["b", "a"],
  );
});

test("a question that is not waiting any more is not listed, and neither is one with no readable text", () => {
  const done = ask("done", "2026-12-09T09:00:00Z", 1, "completed");
  const open = ask("open", "2026-12-09T09:30:00Z", 2);
  const blank = { ...ask("blank", "2026-12-09T09:40:00Z", 3), questions: [] };
  const data = {
    t1: {
      items: { [done.id]: done, [open.id]: open, [blank.id]: blank },
      requests: {
        done: { ...pending("done"), status: "resolved" as const },
        open: pending("open"),
        blank: pending("blank"),
      },
    },
  };
  assert.deepEqual(
    pendingQuestions(["t1"], data).map((entry) => entry.requestId),
    ["open"],
  );
});

test("questions of several threads (a room) are in one line, oldest first", () => {
  const a = ask("a", "2026-12-09T10:00:00Z", 1, "waiting", "t1");
  const b = ask("b", "2026-12-09T09:00:00Z", 1, "waiting", "t2");
  const data = {
    t1: { items: { [a.id]: a }, requests: { a: pending("a") } },
    t2: { items: { [b.id]: b }, requests: { b: pending("b") } },
  };
  assert.deepEqual(
    pendingQuestions(["t1", "t2"], data).map((entry) => `${entry.threadId}:${entry.requestId}`),
    ["t2:b", "t1:a"],
  );
});

test("a question that stopped waiting is only believed of a thread that is loaded and live", () => {
  assert.equal(settled("t1", { t1: { items: {}, loaded: false } }), false);
  assert.equal(settled("t1", { t1: { items: {}, loaded: true, stale: true } }), false);
  assert.equal(settled("t1", { t1: { items: {}, loaded: true }, t2: { items: {}, loaded: false } }), true);
  assert.equal(settled("t1", {}), false);
});

test("a thread's questions are read again only when its items or its requests change", () => {
  let reads = 0;
  const a = ask("a", "2026-12-09T10:00:00Z", 1);
  const items = new Proxy({ [a.id]: a }, { ownKeys: (target) => (reads++, Reflect.ownKeys(target)) });
  const requests = { a: pending("a") };
  pendingQuestions(["t1"], { t1: { items, requests } });
  pendingQuestions(["t1"], { t1: { items, requests, loaded: true } });
  assert.equal(reads, 1);
  assert.equal(
    pendingQuestions(["t1"], { t1: { items, requests: { a: { ...pending("a"), status: "resolved" } } } }).length,
    0,
  );
  assert.equal(reads, 2);
});

test("a question opens when nothing is being written, and waits behind the offer when something is", () => {
  assert.equal(dockMode({ opened: false, writing: false, quiet: true }), "open");
  assert.equal(dockMode({ opened: false, writing: true, quiet: true }), "offer");
  // a key a moment ago: the sentence is not finished, even if the field is empty for a second
  assert.equal(dockMode({ opened: false, writing: false, quiet: false }), "offer");
  // once it was opened, writing goes on as the answer
  assert.equal(dockMode({ opened: true, writing: true, quiet: false }), "open");
  assert.equal(TYPING_GRACE_MS > 500, true);
});

const key = (patch: Partial<Parameters<typeof digitChoice>[0]> = {}) => ({
  key: "2",
  modifier: false,
  composing: false,
  repeat: false,
  prevented: false,
  target: "composer" as const,
  composerEmpty: true,
  overlay: false,
  ...patch,
});
const dock = (patch: Partial<Parameters<typeof digitChoice>[1]> = {}) => ({
  expanded: true,
  armed: true,
  busy: false,
  locked: false,
  dictating: false,
  options: 3,
  text: false,
  ...patch,
});

test("a digit chooses the option from the empty composer, from the card and from the bare page", () => {
  assert.equal(digitChoice(key(), dock()), 1);
  assert.equal(digitChoice(key({ target: "card" }), dock()), 1);
  assert.equal(digitChoice(key({ target: "page", composerEmpty: true }), dock()), 1);
  assert.equal(digitChoice(key({ key: "1" }), dock()), 0);
});

test("a digit never answers by accident", () => {
  for (const [name, facts, state] of [
    ["typing already in progress", key({ composerEmpty: false }), dock()],
    ["text in the field", key(), dock({ text: true })],
    ["an IME composition", key({ composing: true }), dock()],
    ["a key held down", key({ repeat: true }), dock()],
    ["a modifier", key({ modifier: true }), dock()],
    ["a key someone else took", key({ prevented: true }), dock()],
    ["focus in another field", key({ target: "editable" }), dock()],
    ["focus on another control", key({ target: "other" }), dock()],
    ["a menu or dialog open", key({ overlay: true }), dock()],
    ["the first half second of the question", key(), dock({ armed: false })],
    ["an answer on its way", key(), dock({ busy: true })],
    ["a dictation going on", key(), dock({ dictating: true })],
    ["a question folded to one line", key(), dock({ expanded: false })],
    ["a digit with no such option", key({ key: "4" }), dock()],
    ["zero", key({ key: "0" }), dock()],
    ["a letter", key({ key: "a" }), dock()],
  ] as const)
    assert.equal(digitChoice(facts, state), null, name);
});

test("the half second of arming is half a second", () => {
  assert.equal(QUESTION_ARM_MS, 500);
});

const enter = (patch: Partial<Parameters<typeof enterAction>[0]> = {}) =>
  enterAction({
    open: true,
    textAnswers: true,
    armed: true,
    busy: false,
    dictating: false,
    uploading: false,
    text: "hello",
    ...patch,
  });

test("Enter answers the open question with what is written, and nothing else does", () => {
  assert.equal(enter(), "answer");
  // no question, or one that offered itself: it is a message
  assert.equal(enter({ open: false }), "message");
  // a question with only choices takes no text, so the text is a message
  assert.equal(enter({ textAnswers: false }), "message");
  // never a message while the question is open: held, not sent
  assert.equal(enter({ armed: false }), "hold");
  assert.equal(enter({ busy: true }), "hold");
  assert.equal(enter({ dictating: true }), "hold");
  assert.equal(enter({ text: "   " }), "hold");
  assert.equal(enter({ uploading: true }), "hold", "a file that goes with the answer is still going up");
  // the first half second of a step that takes no text: that Enter may have been the last step's
  assert.equal(enter({ textAnswers: false, armed: false }), "hold");
  assert.equal(enter({ textAnswers: false, busy: true }), "message");
});

test("the draft comes back after the question, with an unsent answer after it", () => {
  assert.equal(giveBack("my draft", ""), "my draft");
  assert.equal(giveBack("my draft", "half an answer"), "my draft\n\nhalf an answer");
  assert.equal(giveBack("", "half an answer"), "half an answer");
});

test("the quote of the draft is one line", () => {
  assert.equal(draftQuote("a\n\nb   c"), "a b c");
  assert.equal(draftQuote("x".repeat(80)).length, 49);
});
