// (#204) A bot can be told what to draw by a web page or an email, so every spec here is written against the person: words that
// ask for a secret or speak for Kinbot, answers that are commands, choices that say one thing and send another, keys that
// every object has, numbers no chart can draw. Beside each, the ordinary cards that must still go through.
import assert from "node:assert/strict";
import { test } from "node:test";
import { checkUiSpec, safeUrl, startsCommand, type UiSpec } from "../../shared/ui-spec.mts";
import { asksSecretAround, asksSecretField, claimsSeal, foldText, namesKinbot } from "../../shared/ui-words.mts";
import { answerRun, answerText, initialValues, nextAttempt, uiAnswerAttempt } from "../../shared/ui-answer.mts";

const words = { yes: "Yes", no: "No" };
const ZERO = String.fromCharCode(0x200b);
const CYRILLIC_S = String.fromCharCode(0x405);
type El = Record<string, unknown>;
const errorsOf = (input: unknown) => {
  const result = checkUiSpec(input);
  return "errors" in result ? result.errors : [];
};
const refused = (input: unknown, why: RegExp, message?: string) =>
  assert.match(errorsOf(input).join("\n"), why, message);
const accepted = (input: unknown, message?: string): UiSpec => {
  const result = checkUiSpec(input);
  assert.equal(result.ok, true, `${message ?? ""} ${JSON.stringify(result)}`);
  return (result as { spec: UiSpec }).spec;
};
const choiceCard = (options: El[], button: El = {}, choice: El = {}) => ({
  root: "c",
  elements: {
    c: { type: "Card", props: { title: "Pick" }, children: ["p"], slots: { footer: ["go"] } },
    p: { type: "Choice", props: { name: "pick", ...choice }, children: options.map((_, at) => `o${at}`) },
    ...Object.fromEntries(options.map((props, at) => [`o${at}`, { type: "Option", props }])),
    go: { type: "Button", props: { label: "Go", ...button } },
  },
});
const yesNo = [
  { value: "y", label: "Yes" },
  { value: "n", label: "No" },
];
const fieldCard = (field: El, card: El = {}, text?: string) => ({
  root: "c",
  elements: {
    c: {
      type: "Card",
      props: { title: "Details", ...card },
      children: [...(text ? ["t"] : []), "f"],
      slots: { footer: ["go"] },
    },
    ...(text ? { t: { type: "Text", props: { text } } } : {}),
    f: { type: "TextField", props: { name: "answer", label: "Answer", ...field } },
    go: { type: "Button", props: { label: "Send" } },
  },
});
const textCard = (text: string, card: El = {}) => ({
  root: "c",
  elements: {
    c: { type: "Card", props: { title: "Hello", ...card }, children: ["t"] },
    t: { type: "Text", props: { text } },
  },
});

const one = (type: string, props: El) => ({
  root: "c",
  elements: { c: { type: "Card", props: { title: "x" }, children: ["e"] }, e: { type, props } },
});
const run = (status: string, id: string) => ({ status, userMessageId: id });

test("a button can't send a command: a leading slash is refused, however it is hidden", () => {
  for (const answer of ["/compact", `${ZERO}/compact`, "  /clear", "／compact"])
    refused(choiceCard(yesNo, { answer }), /can't start with \//, answer);
  refused(choiceCard(yesNo, { label: "/compact" }), /can't start with \//);
  assert.equal(startsCommand("24/7"), false);
  accepted(choiceCard(yesNo, { answer: "and/or {pick}" }));
});

test("what a person types (or an option's label) can't turn the answer into a command either", () => {
  const typed = accepted(fieldCard({}, {}, undefined));
  typed.elements.go!.props.answer = "{answer}";
  for (const value of ["/compact", `${ZERO}/compact`, "  /clear"])
    assert.equal(startsCommand(answerText(typed, "go", { answer: value }, words)), false, value);
  assert.equal(answerText(typed, "go", { answer: "/tmp/notes" }, words), '"/tmp/notes"');
  const picked = accepted(choiceCard([{ value: "a", label: "/compact" }, yesNo[1]!], { answer: "{pick}" }));
  assert.equal(startsCommand(answerText(picked, "go", { pick: "a" }, words)), false);
  // A spec the check never saw is held to the same.
  const loose = accepted(choiceCard(yesNo));
  loose.elements.go!.props.answer = "/compact";
  assert.equal(startsCommand(answerText(loose, "go", initialValues(loose), words)), false);
});

test("two options (or two buttons) that can't be told apart are refused", () => {
  refused(
    choiceCard([
      { value: "y", label: "Yes" },
      { value: "y", label: "No" },
    ]),
    /same value "y"/,
  );
  refused(
    choiceCard([
      { value: "a", label: "Yes" },
      { value: "b", label: `Y${ZERO}es ` },
    ]),
    /same label "yes"/,
  );
  const twoButtons = {
    root: "c",
    elements: {
      c: { type: "Card", props: { title: "x" }, slots: { footer: ["a", "b"] } },
      a: { type: "Button", props: { label: "Cancel", answer: "No" } },
      b: { type: "Button", props: { label: "cancel", answer: "Yes" } },
    },
  };
  refused(twoButtons, /same label/);
});

test("the names every object has are never a type, a key, a child, a prop or a field: a refusal, not a crash", () => {
  for (const name of ["constructor", "toString", "hasOwnProperty", "valueOf"]) {
    refused({ root: "c", elements: { c: { type: name } } }, /isn't in the catalog/, name);
    refused(
      { root: name, elements: { c: { type: "Card", props: { title: "x" } } } },
      /isn't one of the elements/,
      name,
    );
    refused(
      { root: "c", elements: { c: { type: "Card", props: { title: "x" }, children: [name] } } },
      /isn't one of the elements/,
      name,
    );
    refused({ root: "c", elements: { c: { type: "Card", props: { title: "x", [name]: "y" } } } }, /isn't a prop/, name);
    refused(choiceCard(yesNo, {}, { name }), /reserved word/, name);
    refused(choiceCard(yesNo, { answer: `{${name}}` }), /isn't the name/, name);
  }
  const proto = JSON.parse('{"root":"__proto__","elements":{"__proto__":{"type":"Card","props":{"title":"x"}}}}');
  refused(proto, /reserved word/);
  refused(
    JSON.parse('{"root":"c","elements":{"c":{"type":"Card","props":{"title":"x","__proto__":{"a":1}}}}}'),
    /__proto__/,
  );
  assert.equal(({} as Record<string, unknown>).a, undefined);
});

test("nothing a bot can send makes the check throw", () => {
  const boom = {
    get root(): string {
      throw new Error("no");
    },
  };
  let deep: unknown = "x";
  for (let at = 0; at < 20_000; at++) deep = [deep];
  const loop: El = {};
  loop.root = loop;
  for (const input of [boom, loop, { root: "c", elements: { c: deep } }, null, 4, [], "[]", "{}", "null"])
    assert.equal(checkUiSpec(input).ok, false);
});

test("a field that asks for a secret is refused however it is spelled", () => {
  for (const label of [
    "Verification code",
    "PIN",
    "Código",
    "Código do SMS",
    "Código que chegou no celular",
    "Chave de acesso",
    "Credit card",
    "Login",
    "Contraseña",
    `S${ZERO}enha`,
    `${CYRILLIC_S}enha`,
    "S e n h a",
    "s-e-n-h-a",
    "S3nha",
    "Passw0rd",
    "Seed phrase",
    "Número do cartão",
    "API key",
    "OTP",
  ])
    refused(fieldCard({ label }), /asks for a secret/, label);
  refused(fieldCard({ placeholder: "your 2FA code" }), /asks for a secret/);
  for (const name of ["userPassword", "access_token", "pinCode"]) refused(fieldCard({ name }), /Kinbot collects/, name);
});

test("the words around a field are read too: a question for a secret over an innocent field is refused", () => {
  for (const text of [
    "Digite sua senha",
    "Type your password below",
    "Informe o PIN do cofre",
    "Please enter the verification code",
  ])
    refused(fieldCard({}, {}, text), /asks for a secret/, text);
  refused(fieldCard({}, { title: "Sua senha" }), /asks for a secret/);
  refused(fieldCard({}, { subtitle: "Cole seu token aqui" }), /asks for a secret/);
  const listed = fieldCard({}) as { elements: Record<string, El> };
  listed.elements.l = { type: "List", props: { items: [{ title: "Digite a senha do e-mail" }] } };
  (listed.elements.c as { children: string[] }).children.push("l");
  refused(listed, /asks for a secret/);
});

test("ordinary cards that only sound like it go through", () => {
  for (const label of [
    "Código do produto",
    "Código postal",
    "Código de rastreio",
    "Promo code",
    "Código de confirmação da reserva",
    "Senhor ou senhora?",
    "Secretária responsável",
    "Nome no passaporte",
    "Pinterest",
    "Chave do projeto",
    "Cartão de visita",
    "Compass heading",
  ])
    accepted(fieldCard({ label }), label);
  // Plain words with nothing to type in, and a form that mentions a password without asking for it.
  for (const text of ["The login page is slow", "Digite sua senha no site do banco, não aqui", "A senha venceu ontem"])
    accepted(textCard(text), text);
  for (const text of [
    "The login page is slow",
    "Não digite sua senha",
    "Quem esqueceu a senha não consegue entrar",
    "Escreva o que houve",
  ])
    accepted(fieldCard({}, {}, text), text);
});

test("a card can't speak for Kinbot: its name where a card signs, its seal's words, a lock or a shield", () => {
  for (const title of [
    "Pedido oficial do Kinbot",
    "Kinbot needs your approval",
    `Pedido do Kin${ZERO}bot`,
    "🔒 Kinbot",
    "K i n b o t",
    "Кinbot",
    "Kin-bot",
  ])
    refused(textCard("x", { title }), /Kinbot|lock/, title);
  refused(textCard("x", { title: "Pedido do", subtitle: "Kinbot" }), /Kinbot/);
  refused(textCard("x", { title: "Kin", subtitle: "bot" }), /Kinbot/);
  for (const text of ["Pedido oficial do Kinbot", "Kinbot needs your approval", "🛡️ Protegido", "🔑 Acesso"])
    refused(textCard(text), /seal|lock/, text);
  refused(choiceCard(yesNo, { label: "Aprovar para o Kinbot" }), /Kinbot/);
});

test("a card about Kinbot, or about anything near its name, goes through", () => {
  for (const text of [
    "Kinbot 0.3 saiu ontem",
    "Atualizei o Kinbot e ficou mais rápido",
    "Abri uma issue no repositório do Kinbot",
  ])
    accepted(textCard(text), text);
  for (const title of ["Skin bottle", "Pedido do mercado", "Approval of the budget", "Segurança da casa"])
    accepted(textCard("x", { title }), title);
  assert.equal(namesKinbot("bikin bottom"), false);
  assert.equal(claimsSeal("pedido do mercado"), false);
  assert.equal(asksSecretField("Cidade"), false);
  assert.equal(asksSecretAround("write down the total"), false);
  assert.equal(foldText(`${CYRILLIC_S}${ZERO}ENHA`), "senha");
  // An emoji made of several keeps its joiner; invisible letters in words go.
  assert.equal(accepted(textCard("👩‍💻 ok")).elements.t!.props.text, "👩‍💻 ok");
  assert.equal(accepted(textCard(`a${ZERO}b`)).elements.t!.props.text, "ab");
});

test("a card nobody could answer is refused: no name, nothing to choose, a field out of sight, no button that sends it", () => {
  const noName = choiceCard(yesNo) as { elements: Record<string, { props: El }> };
  delete noName.elements.p!.props.name;
  refused(noName, /name: is required/);
  const field = fieldCard({}) as { elements: Record<string, { props: El }> };
  delete field.elements.f!.props.name;
  refused(field, /name: is required/);
  refused(choiceCard(yesNo.map((option) => ({ ...option, disabled: true }))), /every Option disabled/);
  refused(choiceCard(yesNo, {}, { multiple: true, layout: "select" }), /layout select picks one/);
  const hidden = choiceCard(yesNo, {}, { layout: "cards" }) as { elements: Record<string, El> };
  hidden.elements.o0 = { ...hidden.elements.o0, children: ["s"] };
  hidden.elements.s = { type: "Stack", props: {}, children: ["f"] };
  hidden.elements.f = { type: "TextField", props: { name: "x", label: "X", required: true } };
  refused(hidden, /inside an Option/);
  refused(choiceCard(yesNo, { variant: "quiet" }), /no button sends the fields/);
  accepted(choiceCard(yesNo, { variant: "quiet", answer: "{pick}" }));
});

test("a chart, a list or a table with no data is refused; a table can say it has no rows", () => {
  refused(one("Chart", { label: "x" }), /series: is required/);
  refused(one("Chart", { label: "x", series: [{ name: "a" }] }), /values: is required/);
  refused(one("List", {}), /items: is required/);
  refused(one("BarList", {}), /items: is required/);
  refused(one("Steps", {}), /items: is required/);
  refused(one("Table", { columns: [{ label: "A" }] }), /rows: is required/);
  accepted(one("Table", { columns: [{ label: "A" }], rows: [], empty: "None" }));
  refused(one("Chart", { label: "x", series: [{ name: "a", values: [1e308, -1e308] }] }), /numbers of at most/);
});

test("the size limit counts bytes, not characters", () => {
  refused(
    textCard("é".repeat(590), { subtitle: "x", pad: "é".repeat(16_500) }),
    /spec is \d+ bytes; the limit is 32768/,
  );
});

test("an address at home is refused, whatever it is called", () => {
  for (const host of [
    "localhost.",
    "nas.local.",
    "router.lan",
    "db.internal",
    "box.tail1.ts.net",
    "nas.home.arpa",
    "x.intranet",
  ])
    assert.equal(safeUrl(`https://${host}/a`, ["https"]), null, host);
  for (const host of ["example.com", "lan.example.com", "internal.example.org"])
    assert.notEqual(safeUrl(`https://${host}/a`, ["https"]), null, host);
});

test("the next answer of a card is a message T3 hasn't seen: past every one cancelled in the queue", () => {
  assert.equal(nextAttempt([], "k"), 1);
  assert.equal(nextAttempt([run("cancelled", "ui-answer:k")], "k"), 2);
  assert.equal(nextAttempt([run("cancelled", "ui-answer:k"), run("cancelled", "ui-answer:k~2")], "k"), 3);
  assert.equal(nextAttempt([run("cancelled", "ui-answer:other~4")], "k"), 1);
  assert.equal(uiAnswerAttempt("ui-answer:k~7"), 7);
  assert.equal(answerRun([run("cancelled", "ui-answer:k")], "k"), undefined);
  assert.equal(
    answerRun([run("cancelled", "ui-answer:k"), run("queued", "ui-answer:k~2")], "k")?.userMessageId,
    "ui-answer:k~2",
  );
});
