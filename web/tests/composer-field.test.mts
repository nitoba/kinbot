// (#227) Who owns the composer's text while a question is open: the machine alone, one test per rule.
import assert from "node:assert/strict";
import { test } from "node:test";
import { turn, type Field, type FieldEvent, type FieldStep } from "../src/lib/kinbot/composerField.ts";

const at = (patch: Partial<FieldStep> = {}): FieldStep => ({
  threadId: "t",
  requestId: "a",
  step: 0,
  takesText: true,
  answer: "",
  given: "",
  ...patch,
});
const play = (text: string, ...events: (FieldEvent | { type: string })[]): Field => {
  let field: Field = { record: null, text };
  for (const event of events)
    field =
      "type" in event && event.type === "write"
        ? { ...field, text: (event as { text: string } & typeof event).text }
        : turn(field, event as FieldEvent);
  return field;
};
const write = (text: string) => ({ type: "write", text });
const open = (patch?: Partial<FieldStep>): FieldEvent => ({ type: "open", at: at(patch) });
const step = (patch: Partial<FieldStep>, restarted = false): FieldEvent => ({ type: "step", at: at(patch), restarted });
const sending: FieldEvent = { type: "sending" };
const failed: FieldEvent = { type: "failed", at: at() };
const over = (next: FieldStep | null = null): FieldEvent => ({ type: "over", next });

test("the message comes back whole after the answer, and the answer is not in it", () => {
  const sent = play("my message", open(), write("the answer"), sending);
  assert.equal(sent.text, "", "the answer left the field");
  assert.equal(sent.record?.aside, "my message");
  assert.deepEqual(turn(sent, over()), { record: null, text: "my message" });
});

test("what is typed while the answer goes out is a message", () => {
  assert.equal(
    play("my message", open(), write("the answer"), sending, write("one more"), over()).text,
    "my message\n\none more",
  );
});

test("a failed answer is back in the field, and the message still waits", () => {
  const field = play("my message", open(), write("the answer"), sending, failed);
  assert.equal(field.text, "the answer");
  assert.equal(field.record?.owner, "answer");
  assert.equal(turn(field, over()).text, "my message\n\nthe answer");
  assert.equal(play("", open(), write("the answer"), sending, write("more"), failed).record?.aside, "more");
});

test("a question with only choices never touches the message", () => {
  const field = play("", open({ takesText: false }), write("a message"));
  assert.equal(turn(field, sending).text, "a message");
  assert.deepEqual(turn(turn(field, sending), over(at({ requestId: "b" }))), { record: null, text: "a message" });
});

test("a message written under choices is put aside when the next step takes text, and back after", () => {
  const field = play("", open({ takesText: false }), write("a message"), step({ step: 1 }));
  assert.equal(field.text, "");
  assert.equal(field.record?.aside, "a message");
  assert.equal(turn(turn({ ...field, text: "x" }, sending), over()).text, "a message");
});

test("an answer never stays in the field as a message when the next step, or Back, takes no text", () => {
  for (const to of [1, 0])
    assert.equal(
      play("draft", open({ step: 1 - to }), write("answer 1"), step({ step: to, takesText: false })).text,
      "draft",
    );
});

test("a step gone back to brings its own answer", () => {
  const field = play("draft", open(), write("one"), step({ step: 1 }), write("two"), step({ step: 0, answer: "one" }));
  assert.equal(field.text, "one");
  assert.equal(field.record?.aside, "draft");
});

test("opening over a record never writes over what is aside", () => {
  assert.equal(play("draft", open(), open({ requestId: "b" })).record?.aside, "draft");
});

test("the next question takes the place of the last one only if nothing was being written", () => {
  const next = at({ requestId: "b" });
  const passed = play("draft", open(), write("x"), sending, over(next));
  assert.equal(passed.record?.requestId, "b");
  assert.equal(passed.record?.aside, "draft");
  const kept = play("draft", open(), write("half"), over(next));
  assert.equal(kept.record, null);
  assert.equal(kept.text, "draft\n\nhalf");
});

test("the question's own starting text is in the field, and is nobody's message when it ends", () => {
  const given = { answer: "Hi Ana,", given: "Hi Ana," };
  assert.equal(play("draft", open(given)).text, "Hi Ana,");
  assert.equal(play("draft", open(given), over()).text, "draft");
  assert.equal(play("draft", open(given), write("Hi Ana, yes"), over()).text, "draft\n\nHi Ana, yes");
});

test("a reload that put the question back on its first step keeps the words that were in the field", () => {
  assert.equal(play("draft", open({ step: 1 }), write("two"), step({}, true)).text, "two");
  assert.equal(play("draft", open({ step: 1 }), write("two"), step({ takesText: false }, true)).text, "draft\n\ntwo");
});
