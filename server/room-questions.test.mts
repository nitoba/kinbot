// (organizations stage 2.9) A bot's question as a person is shown it: bot-written data, cut to safe text; and the answer checked against it.
import assert from "node:assert/strict";
import { test } from "node:test";
import { checkAnswers, cleanQuestions, MAX_OPTIONS, MAX_QUESTIONS, readQuestions } from "./room-questions.mts";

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
  const questions = readQuestions([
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
  assert.equal(checkAnswers({ view: [], sends: [] }, {}), null);
});

test("a choice is sent to T3 as T3 offered it, not as the cut words the person picked; typed text goes as typed", () => {
  const raw = [
    {
      id: "pick",
      question: "Which?",
      options: [
        { label: "", value: "skipped" }, // no words to show: not an option, and the next keeps its own value
        { label: "Plan\u200b A", value: "  plan-a\u0007\n" },
        { label: "Plan B " + "b".repeat(400) },
      ],
      multiSelect: true,
    },
  ];
  const asked = readQuestions(raw);
  const [a, b] = asked.view[0]!.options;
  assert.equal(a!.value, "plan-a", "the person is shown the cut value");
  assert.deepEqual(checkAnswers(asked, { pick: [a!.value!, b!.label, "my own words"] }), {
    pick: ["  plan-a\u0007\n", "Plan B " + "b".repeat(400), "my own words"],
  });
  // The page's words may be masked by the gateway: still the option T3 offered, by its place.
  const masked = {
    view: [{ ...asked.view[0]!, options: [{ label: "Plan A", value: "plan-•" }, b!] }],
    sends: asked.sends,
  };
  assert.deepEqual(checkAnswers(masked, { pick: ["plan-•"] }), { pick: ["  plan-a\u0007\n"] });
});
