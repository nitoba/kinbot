// (#204) What a bot's card may hold: the catalog accepts the six cards of board 26, refuses everything that could pass for a
// request of Kinbot's, holds a spec to its limits and words every problem for the bot that has to fix it. Then what an answer
// becomes (a message, a receipt) and that it is only words.
import assert from "node:assert/strict";
import { test } from "node:test";
import { UI_LIMITS, buttonVariants, checkUiSpec, safeUrl, uiFields, type UiSpec } from "../../shared/ui-spec.mts";
import { UI_EXAMPLES } from "../../shared/ui-examples.mts";
import {
  answerText,
  fieldProblems,
  initialValues,
  receiptOf,
  uiAnswerCardId,
  uiAnswerMessageId,
} from "../../shared/ui-answer.mts";

const words = { yes: "Yes", no: "No" };
const card = (extra: Record<string, unknown> = {}, props: Record<string, unknown> = {}) => ({
  root: "c",
  elements: {
    c: { type: "Card", props: { title: "Hello", ...props }, children: ["t"] },
    t: { type: "Text", props: { text: "Body" } },
    ...extra,
  },
});
const errorsOf = (input: unknown) => {
  const result = checkUiSpec(input);
  assert.equal(result.ok, false, "expected a refusal");
  return result.ok ? [] : result.errors;
};
const specOf = (input: unknown): UiSpec => {
  const result = checkUiSpec(input);
  assert.equal(result.ok, true, JSON.stringify(result));
  if (!result.ok) throw new Error("unreachable");
  return result.spec;
};

test("the catalog says every card of board 26", () => {
  for (const [name, spec] of Object.entries(UI_EXAMPLES)) assert.equal(checkUiSpec(spec).ok, true, name);
});

test("a spec may arrive as JSON text, and its text is cleaned of hidden and bidirectional characters", () => {
  const spec = specOf(JSON.stringify(card({}, { title: "Pay‮ 10\u0007 now" })));
  assert.equal(spec.elements.c!.props.title, "Pay 10 now");
  assert.deepEqual(errorsOf("not json"), ["spec is text that isn't valid JSON. Send the spec as an object."]);
});

test("a password field, a lock or a shield icon, an amber border and Kinbot's own seal are refused, by name", () => {
  const withPassword = {
    root: "c",
    elements: {
      c: { type: "Card", props: { title: "x" }, children: ["t", "p"] },
      t: { type: "Text", props: { text: "x" } },
      p: { type: "PasswordField", props: {} },
    },
  };
  assert.match(errorsOf(withPassword).join("\n"), /never will be.*request_secret/s);
  for (const icon of ["shield", "lock", "key-round", "shield-check", "vault"])
    assert.match(errorsOf(card({}, { icon })).join("\n"), /request from Kinbot itself/, icon);
  assert.match(errorsOf(card({}, { border: "amber" })).join("\n"), /no border or amber/);
  assert.match(errorsOf(card({}, { "data-kin-trusted": "" })).join("\n"), /data-kin-trusted/);
  assert.match(errorsOf(card({}, { tone: "warn" })).join("\n"), /isn't a prop here|refused/);
  assert.match(errorsOf(card({}, { title: "Kinbot request" })).join("\n"), /seal/);
  assert.match(errorsOf(card({}, { title: "Pedido do Kinbot" })).join("\n"), /seal/);
  const badge = { ...card().elements, t: { type: "Badge", props: { text: "x", tone: "amber" } } };
  assert.match(errorsOf({ root: "c", elements: badge }).join("\n"), /amber tone belongs to Kinbot/);
});

const fieldCard = (props: Record<string, unknown>) => ({
  root: "c",
  elements: {
    c: { type: "Card", props: { title: "x" }, children: ["f"], slots: { footer: ["b"] } },
    f: { type: "TextField", props },
    b: { type: "Button", props: { label: "Send" } },
  },
});

test("a field that asks for a secret is refused, in either language", () => {
  for (const props of [
    { name: "password", label: "x" },
    { name: "code", label: "Your password" },
    { name: "code", label: "Sua senha" },
    { name: "x", label: "Name", placeholder: "paste your API key" },
  ])
    assert.match(errorsOf(fieldCard(props)).join("\n"), /secret|Kinbot collects/, JSON.stringify(props));
});

test("a card takes no style, class, markup, event or expression, and no state or actions", () => {
  for (const prop of ["style", "className", "html", "onClick", "$state", "dangerouslySetInnerHTML", "visible"])
    assert.match(
      errorsOf({
        ...card(),
        elements: { ...card().elements, t: { type: "Text", props: { text: "x", [prop]: "y" } } },
      }).join("\n"),
      /refused/,
      prop,
    );
  assert.match(errorsOf({ ...card(), state: { a: 1 } }).join("\n"), /isn't part of a spec/);
  const on = { ...card().elements, t: { type: "Text", props: { text: "x" }, on: { press: { action: "x" } } } };
  assert.match(errorsOf({ root: "c", elements: on }).join("\n"), /isn't part of an element/);
});

test("links and pictures: https only, never javascript:, nothing on this computer or network, no sign-in in the address", () => {
  assert.equal(safeUrl("https://example.com/a.png?x=1", ["https"]), "https://example.com/a.png?x=1");
  assert.equal(safeUrl("http://example.com", ["https"]), null);
  assert.equal(safeUrl("http://example.com", ["https", "http"]), "http://example.com/");
  for (const bad of [
    "javascript:alert(1)",
    "data:image/png;base64,AAAA",
    "https://user:pw@example.com/",
    "https://localhost/a",
    "https://127.0.0.1/a",
    "https://192.168.1.4/a",
    "https://10.0.0.2/a",
    "https://[::1]/a",
    "https://intranet/a",
    "https://x.local/a",
    "https://example.com/a b",
  ])
    assert.equal(safeUrl(bad, ["https", "http"]), null, bad);
  assert.equal(safeUrl("mailto:ana@example.com", ["mailto"]), "mailto:ana@example.com");
  assert.equal(safeUrl("mailto:ana@example.com", ["https"]), null);
  const link = (href: string) => ({ ...card().elements, t: { type: "Link", props: { label: "Open", href } } });
  assert.equal(checkUiSpec({ root: "c", elements: link("https://example.com") }).ok, true);
  assert.match(errorsOf({ root: "c", elements: link("javascript:alert(1)") }).join("\n"), /plain https/);
  const image = (src: string) => ({ ...card().elements, t: { type: "Image", props: { src, alt: "A" } } });
  assert.match(errorsOf({ root: "c", elements: image("http://example.com/a.png") }).join("\n"), /https/);
  assert.match(
    errorsOf({
      root: "c",
      elements: { ...card().elements, t: { type: "Image", props: { src: "https://example.com/a.png" } } },
    }).join("\n"),
    /alt: is required/,
  );
});

test("size, depth, nodes and the number of things in a list are limited", () => {
  const many = Object.fromEntries(
    Array.from({ length: UI_LIMITS.nodes + 1 }, (_, i) => [`n${i}`, { type: "Text", props: { text: "x" } }]),
  );
  assert.match(
    errorsOf({ root: "c", elements: { c: { type: "Card", props: { title: "x" } }, ...many } }).join("\n"),
    /elements; the limit is 120/,
  );
  assert.match(errorsOf(card({}, { title: "x".repeat(81) })).join("\n"), /limited to 80/);
  const big = {
    ...card(),
    elements: {
      ...card().elements,
      t: { type: "Text", props: { text: "x".repeat(600) } },
      pad: { type: "Text", props: { text: "y" }, children: [], big: "z".repeat(UI_LIMITS.bytes) },
    },
  };
  assert.match(errorsOf(big).join("\n"), /bytes; the limit is 32768/);
  // depth: a Stack inside a Stack inside ... past the limit
  const chain: Record<string, unknown> = { c: { type: "Card", props: { title: "x" }, children: ["s0"] } };
  for (let i = 0; i < 8; i++) chain[`s${i}`] = { type: "Stack", props: {}, children: [i === 7 ? "t" : `s${i + 1}`] };
  chain.t = { type: "Text", props: { text: "x" } };
  assert.match(errorsOf({ root: "c", elements: chain }).join("\n"), /nested \d+ deep; the limit is 6/);
  const rows = Array.from({ length: 61 }, () => ["a"]);
  assert.match(
    errorsOf({
      ...card(),
      elements: { ...card().elements, t: { type: "Table", props: { columns: [{ label: "A" }], rows } } },
    }).join("\n"),
    /at most 60 rows/,
  );
});

test("the structure: one root Card, each element used once, nothing left over, buttons only in the footer", () => {
  assert.match(errorsOf({ root: "nope", elements: card().elements }).join("\n"), /isn't one of the elements/);
  assert.match(errorsOf({ root: "t", elements: card().elements }).join("\n"), /must be a Card/);
  assert.match(
    errorsOf(card({ extra: { type: "Text", props: { text: "lost" } } })).join("\n"),
    /isn't used by any element/,
  );
  const twice = {
    root: "c",
    elements: {
      c: { type: "Card", props: { title: "x" }, children: ["t", "t"] },
      t: { type: "Text", props: { text: "x" } },
    },
  };
  assert.match(errorsOf(twice).join("\n"), /two places/);
  const bodyButton = {
    root: "c",
    elements: {
      c: { type: "Card", props: { title: "x" }, children: ["b"] },
      b: { type: "Button", props: { label: "Go" } },
    },
  };
  assert.match(errorsOf(bodyButton).join("\n"), /slots\.footer/);
  const two = {
    root: "c",
    elements: {
      c: { type: "Card", props: { title: "x" }, slots: { footer: ["a", "b"] } },
      a: { type: "Button", props: { label: "A", variant: "primary" } },
      b: { type: "Button", props: { label: "B", variant: "danger" } },
    },
  };
  assert.match(errorsOf(two).join("\n"), /at most one primary/);
  const four = {
    root: "c",
    elements: {
      c: { type: "Card", props: { title: "x" }, slots: { footer: ["a", "b", "d", "e"] } },
      a: { type: "Button", props: { label: "A" } },
      b: { type: "Button", props: { label: "B" } },
      d: { type: "Button", props: { label: "D" } },
      e: { type: "Button", props: { label: "E" } },
    },
  };
  assert.match(errorsOf(four).join("\n"), /at most 3 buttons/);
  const noButton = {
    root: "c",
    elements: {
      c: { type: "Card", props: { title: "x" }, children: ["f"] },
      f: { type: "Toggle", props: { name: "a", label: "A" } },
    },
  };
  assert.match(errorsOf(noButton).join("\n"), /no button to send them/);
  const dup = {
    root: "c",
    elements: {
      c: { type: "Card", props: { title: "x" }, children: ["f", "g"], slots: { footer: ["b"] } },
      f: { type: "Toggle", props: { name: "a", label: "A" } },
      g: { type: "Toggle", props: { name: "a", label: "B" } },
      b: { type: "Button", props: { label: "Go" } },
    },
  };
  assert.match(errorsOf(dup).join("\n"), /used twice/);
  const ghost = {
    root: "c",
    elements: {
      c: { type: "Card", props: { title: "x" }, children: ["f"], slots: { footer: ["b"] } },
      f: { type: "Toggle", props: { name: "a", label: "A" } },
      b: { type: "Button", props: { label: "Go", answer: "Yes {nobody}" } },
    },
  };
  assert.match(errorsOf(ghost).join("\n"), /\{nobody\} isn't the name/);
  assert.equal(
    buttonVariants(
      specOf({
        root: "c",
        elements: {
          c: { type: "Card", props: { title: "x" }, slots: { footer: ["a", "b"] } },
          a: { type: "Button", props: { label: "A" } },
          b: { type: "Button", props: { label: "B" } },
        },
      }),
    ).b,
    "primary",
  );
});

test("every problem comes back at once, worded for the bot, with the way to fix it", () => {
  const errors = errorsOf({
    root: "c",
    elements: {
      c: { type: "Card", props: { subtitle: 3 }, children: ["x", "y"] },
      x: { type: "Gauge", props: {} },
      y: { type: "Text", props: {} },
    },
  });
  assert.ok(errors.length >= 3);
  assert.ok(
    errors.some((line) => /elements\.x\.type: "Gauge" isn't in the catalog. Use one of Card, Stack/.test(line)),
  );
  assert.ok(errors.some((line) => /elements\.y\.props\.text: is required/.test(line)));
  assert.ok(errors.every((line) => line.length < 400));
});

test("an answer is a message the card id names, with the person's choices filled in", () => {
  const spec = specOf(UI_EXAMPLES.plans);
  const values = initialValues(spec);
  assert.deepEqual(values, { plan: "b" });
  assert.equal(answerText(spec, "go", values, words), "Vou com o Plano B");
  assert.equal(answerText(spec, "go", { plan: "c" }, words), "Vou com o Plano C");
  assert.deepEqual(receiptOf(spec, "go", { plan: "c" }, words), { title: "Plano C escolhido", detail: "4 vCPU, 8 GB" });
  assert.equal(uiAnswerMessageId("item-9"), "ui-answer:item-9");
  assert.equal(uiAnswerCardId("ui-answer:item-9"), "item-9");
  assert.equal(uiAnswerMessageId("item-9", 2), "ui-answer:item-9~2");
  assert.equal(uiAnswerCardId("ui-answer:item-9~2"), "item-9");
  assert.equal(uiAnswerCardId("ui-answer:"), null);
  assert.equal(uiAnswerCardId("m-1"), null);
  const schedule = specOf(UI_EXAMPLES.schedule);
  assert.equal(
    answerText(schedule, "book", { ...initialValues(schedule), day: "9", slot: "14h", remind: false }, words),
    "Agendar para o dia 9, às 14h. Lembrete: No",
  );
  assert.equal(answerText(schedule, "later", initialValues(schedule), words), "Agora não");
});

test("without an answer the main button sends the label and the choices; the others only the label", () => {
  const spec = specOf({
    root: "c",
    elements: {
      c: { type: "Card", props: { title: "x" }, children: ["n", "ok"], slots: { footer: ["no", "go"] } },
      n: { type: "TextField", props: { name: "who", label: "Name" } },
      ok: { type: "Toggle", props: { name: "mail", label: "Mail me" } },
      no: { type: "Button", props: { label: "Not now" } },
      go: { type: "Button", props: { label: "Send" } },
    },
  });
  const values = { who: " Ana ", mail: true };
  assert.equal(answerText(spec, "go", values, words), "Send\nName: Ana\nMail me: Yes");
  assert.equal(answerText(spec, "no", values, words), "Not now");
});

test("a field is checked where it is: required, e-mail, number, length; the answer is cut at the message's limit", () => {
  const spec = specOf(UI_EXAMPLES.form);
  assert.deepEqual(fieldProblems(spec, { ...initialValues(spec), email: "ana@" }), {
    name: "required",
    email: "email",
  });
  assert.deepEqual(fieldProblems(spec, { name: "Ana", city: "sp", email: "ana@example.com", copy: false }), {});
  const long = specOf({
    root: "c",
    elements: {
      c: { type: "Card", props: { title: "x" }, children: ["n"], slots: { footer: ["b"] } },
      n: { type: "TextField", props: { name: "n", label: "N", kind: "number", maxLength: 5 } },
      b: { type: "Button", props: { label: "Go" } },
    },
  });
  assert.deepEqual(fieldProblems(long, { n: "abc" }), { n: "number" });
  assert.deepEqual(fieldProblems(long, { n: "123456" }), { n: "tooLong" });
  assert.equal(uiFields(spec).length, 4);
  const huge = answerText(long, "b", { n: "1".repeat(100) }, words);
  assert.ok(huge.length <= 1500);
});

test("an answer can't carry anything but text: a template only fills in names, and a field value is not read as a template", () => {
  const spec = specOf(UI_EXAMPLES.form);
  const text = answerText(spec, "send", { name: "{city} {email}", city: "sp", email: "a@b.co", copy: false }, words);
  assert.equal(text, "Meu nome é {city} {email}, moro em São Paulo e meu e-mail é a@b.co");
});
