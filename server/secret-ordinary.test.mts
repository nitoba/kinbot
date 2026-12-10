// (#180) What isn't a secret reaches the person as it was written, through every way the mask reads a text: file names with dates, branches,
// addresses, hashes, Portuguese. And a plan T3 is still writing, which says nothing of whether it goes on (#179).
import assert from "node:assert/strict";
import { test } from "node:test";
import { createMasker } from "./secret-mask.mts";

const TOKEN = "ghp_Q7xZ2kLm9PqR4sTv8WyB3nCd6FgH1jK5aE0u";
const PASSWORD = "Tr0ub4dor&3-bank";
const masker = () => {
  const mask = createMasker();
  mask.setKnown([PASSWORD]);
  return mask;
};
const plan = (extra: object, text: string) => ({
  id: "p1",
  type: "proposed_plan",
  status: "active",
  markdown: text,
  ...extra,
});
const ORDINARY = [
  "relatorio-2026-12-10.pdf está pronto",
  "orçamento_final_v12-2026.xlsx: revisão concluída às 14h30",
  "fix/login-2fa-issue merged",
  "feat/issue-251-mask-doors está verde",
  "github.com/nitoba/kinbot/pull/251 is open",
  "https://exemplo.com.br/pedidos/2026/12/10/nota-fiscal-000123.pdf",
  "3f786850e387550fdab836ed7e6dc881de23001b is on main",
  "sha256-47DEQpj8HBSa/TImW/5JCeuQeRkm5NMpJWZG3hSuFU=",
  "0f8fad5b-d9cb-469f-a165-70867728950e terminou",
  "2026-12-10T15:51:18.421Z o backup começou",
  "Não consegui abrir a pasta Área de Trabalho/Relatórios-2026",
  "Teddy Bear, task-2, risk-2026, disk-sda1 e a palavra Bearer",
  "Ele disse: “está tudo certo”, e o passo 3 de 10 já rodou.",
  "kinbot-0.2.1-linux-x86_64.tar.gz baixado",
];

test("ordinary text passes a notification, a search result, a web result, a page, a plan and a tool's object untouched", () => {
  const mask = masker();
  for (const text of ORDINARY) {
    assert.equal(mask.mask(text), text);
    assert.equal(mask.maskNotice(text), text);
    assert.equal(mask.maskSnippet(text), text);
    assert.equal(mask.maskSnippet(`${text}…`), `${text}…`, "cut at the end");
    assert.equal(mask.maskSnippet(`… ${text}`), `… ${text}`, "cut between words");
    const value = {
      entries: [{ text, source: { label: text, quote: text } }],
      results: [{ title: text, url: text, snippet: text }],
    };
    assert.deepEqual(mask.maskValue(value), value);
    const frame = JSON.stringify({
      values: [{ event: { type: "plan.updated", payload: { id: "p", kind: "proposed_plan", markdown: text } } }],
    });
    assert.equal(mask.maskJsonText(frame), frame);
  }
  // A file name or a branch that was cut in its middle is still no token.
  for (const cut of ["…latorio-2026-12-10.pdf está pronto", "…x/login-2fa-issue merged", "…inbot/pull/251 is open"])
    assert.equal(mask.maskSnippet(cut), cut);
  const image = {
    turnItems: [
      {
        type: "dynamic_tool",
        status: "running",
        output: { type: "image", url: "https://example.com/page", kind: "log" },
      },
    ],
  };
  assert.deepEqual(JSON.parse(mask.maskJsonText(JSON.stringify(image))), image, "a running tool's short strings");
});

test("a token cut at either end of a search result or a notification still shows no piece of it", () => {
  const mask = masker();
  for (const read of [mask.maskSnippet, mask.maskNotice]) {
    assert.equal(read(`o token é ${TOKEN.slice(0, 22)}…`), "o token é …");
    assert.equal(read(`a senha é ${PASSWORD.slice(0, 9)}…`), "a senha é …");
    const lead = read(`…${TOKEN.slice(14)} e funcionou`);
    assert.ok(lead.startsWith("…⟦") && lead.endsWith(" e funcionou") && !lead.includes(TOKEN.slice(20, 26)), lead);
  }
});

test("a plan being written never shows a piece of a secret, and a finished one is whole", () => {
  const mask = masker();
  const shown = (frame: unknown) => mask.maskJsonText(JSON.stringify(frame));
  const full = `1. usar ${TOKEN} no deploy`;
  for (let end = 1; end <= full.length; end++) {
    const text = full.slice(0, end);
    for (const frame of [
      { values: [{ event: { type: "plan.updated", payload: plan({}, text) } }] },
      {
        values: [{ event: { type: "plan.updated", payload: plan({ kind: "proposed_plan", type: undefined }, text) } }],
      },
      { values: [{ kind: "snapshot", projection: { plans: [plan({}, text)], turnItems: [] } }] },
      { values: [{ event: { type: "turn-item.updated", payload: plan({ streaming: true }, text) } }] },
    ]) {
      const out = shown(frame);
      for (let at = 4; at + 6 <= TOKEN.length; at++)
        assert.ok(!out.includes(TOKEN.slice(at, at + 6)), `at ${end}: ${out}`);
    }
  }
  const done = JSON.parse(shown({ turnItems: [plan({ streaming: false }, "1. pronto, sk-2026abcd")] }));
  assert.equal(done.turnItems[0].markdown, "1. pronto, sk-2026abcd");
});
