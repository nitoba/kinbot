// (organizations stage 2.9) A bot's question as a person is shown it: bot-written data, cut to safe text; and the answer checked against it.
import assert from "node:assert/strict";
import { test } from "node:test";
import { checkAnswers, cleanQuestions, MAX_OPTIONS, MAX_QUESTIONS } from "./room-questions.mts";

test("a question keeps its id, its words and its options, and loses everything that isn't text", () => {
  const [one] = cleanQuestions([
    {
      id: "when",
      header: "Domain\n\u0000 ",
      question: "When?\r\nNow  or\tlater\u0007?\n\n\n\nThanks",
      options: [
        { label: " Now ", description: "5 min", value: "now", input: "/etc/passwd", command: "rm -rf /" },
        { label: "" },
        { label: 7 },
        null,
        { label: "Later" },
      ],
      multiSelect: 1,
      allowCustomAnswer: false,
      initialAnswer: "Soon",
      toolInput: { secret: "sk-ant-SECRET" },
    },
  ]);
  assert.deepEqual(one, {
    id: "when",
    header: "Domain",
    question: "When?\nNow or later ?\n\nThanks",
    options: [{ label: "Now", description: "5 min", value: "now" }, { label: "Later" }],
    multiSelect: false,
    allowCustomAnswer: false,
    initialAnswer: "Soon",
  });
  assert.ok(!JSON.stringify(one).includes("passwd") && !JSON.stringify(one).includes("SECRET"));
});

test("only what is a question is kept, and the lists and texts are cut", () => {
  assert.deepEqual(cleanQuestions(undefined), []);
  assert.deepEqual(cleanQuestions("a question"), []);
  const many = Array.from({ length: 20 }, (_, at) => ({ id: `q${at}`, question: "x".repeat(5000), options: [] }));
  const kept = cleanQuestions(many);
  assert.equal(kept.length, MAX_QUESTIONS);
  assert.equal(kept[0]!.question.length, 2000);
  assert.equal(kept[0]!.allowCustomAnswer, true, "typing is allowed unless the question says it isn't");
  const bad = cleanQuestions([
    { id: "../x", question: "a" },
    { id: "a b", question: "a" },
    { id: "ok", question: "   " },
    { id: "ok", question: "b" },
    { id: "ok", question: "again" },
    { question: "no id" },
  ]);
  assert.deepEqual(
    bad.map((one) => [one.id, one.question]),
    [["ok", "b"]],
    "a bad id, an empty question and a repeated id are dropped",
  );
  const options = cleanQuestions([
    { id: "q", question: "q", options: Array.from({ length: 40 }, (_, at) => ({ label: `o${at}` })) },
  ]);
  assert.equal(options[0]!.options.length, MAX_OPTIONS);
});

test("an answer is every question's, by id, from its options or typed where that is allowed", () => {
  const questions = cleanQuestions([
    { id: "a", question: "a", options: [{ label: "One", value: "1" }, { label: "Two" }], allowCustomAnswer: false },
    { id: "b", question: "b", options: [{ label: "X" }], multiSelect: true },
  ]);
  assert.deepEqual(checkAnswers(questions, { a: "1", b: ["X", "mine"] }), { a: "1", b: ["X", "mine"] });
  assert.deepEqual(checkAnswers(questions, { a: "Two", b: "typed" }), { a: "Two", b: "typed" });
  assert.equal(
    checkAnswers(questions, { a: "One", b: ["X"] }),
    null,
    "the label of an option that has a value is not it",
  );
  assert.equal(checkAnswers(questions, { a: "typed", b: ["X"] }), null);
  assert.equal(checkAnswers(questions, { a: "1" }), null);
  assert.equal(checkAnswers(questions, { a: "1", b: ["X"], c: "?" }), null);
  assert.equal(checkAnswers(questions, { a: ["1"], b: ["X"] }), null);
  assert.equal(checkAnswers(questions, { a: "1", b: [""] }), null);
  assert.equal(checkAnswers(questions, { a: "1", b: [7] }), null);
  assert.equal(checkAnswers(questions, { a: "1", b: ["line\nbreak\tis fine"] })?.b?.[0], "line\nbreak\tis fine");
  assert.equal(checkAnswers([], {}), null);
});
