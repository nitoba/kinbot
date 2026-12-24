// The line only the owner sees in a room (`own-memory-hint.mts`): one that has to do with what was asked, or none.
import assert from "node:assert/strict";
import { test } from "node:test";
import type { MemoryEntry } from "../shared/memory-review.mts";
import { hintFor } from "./own-memory-hint.mts";

const line = (text: string, more: Partial<MemoryEntry> = {}): MemoryEntry => ({
  id: text.slice(0, 12),
  text,
  label: null,
  group: null,
  author: "bot",
  status: "active",
  source: { kind: "chat", label: "x" },
  createdAt: "",
  updatedAt: "",
  ...more,
});
const ACCOUNTANT = "O contador é o Paulo Figueiredo e responde melhor por e-mail.";
const mine = [
  line(ACCOUNTANT),
  line("O contrato com a Construtora Horizonte vence em março."),
  line("O orçamento da casa agora é R$ 5.200 por mês."),
  line("Reunião com a Horizonte na segunda."),
  line("A Horizonte pediu desconto no contrato."),
];
const ask = (message: string, reply: string, common: MemoryEntry[] = []) =>
  hintFor({ message, reply, names: ["Atlas", "Casa"] }, mine, common)?.text ?? null;

test("a bot that doesn't know what the owner told it alone brings that line", () => {
  assert.equal(
    ask(
      "Atlas, manda o resumo por e-mail para o contador Paulo",
      "Não sei aqui quem é o contador. Qual é o e-mail dele?",
    ),
    ACCOUNTANT,
  );
  assert.equal(ask("os contadores respondem?", "Não sei quem são."), ACCOUNTANT, "another ending of the word");
  assert.equal(
    hintFor(
      { message: "email Paulo, our accountant", reply: "I don't know who that is.", names: [] },
      [line("The accountant is Paulo.")],
      [],
    )?.text,
    "The accountant is Paulo.",
  );
});

test("and nothing else does", () => {
  assert.equal(ask("manda o resumo para o contador", "Enviei para contador@x.com."), null, "it knew what to do");
  assert.equal(
    ask("qual contador responde?", "O da empresa ou o seu?"),
    null,
    "a question is no sign that it doesn't know",
  );
  assert.equal(ask("qual contador responde?", "Não tenho problema em perguntar."), null);
  assert.equal(ask("quem é o contador?", "Não sei."), null, "one word in common is as often another matter");
  const others = [line("Meu divórcio com a Paula sai em março."), line("O salário da Ana Beatriz é 9 mil.")];
  const offered = (message: string, reply: string) =>
    hintFor({ message, reply, names: ["Atlas", "Ana Beatriz"] }, others, [])?.text ?? null;
  assert.equal(offered("Em março temos a feira", "Não sei de feira nenhuma."), null);
  assert.equal(offered("bom dia, Ana e Beatriz", "Não sei quem são."), null, "somebody's name is no word of it");
  assert.equal(ask("como está o tempo hoje?", "Não sei."), null, "nothing of the owner's is about it");
  assert.equal(ask("Casa, manda o resumo", "Não sei para quem."), null, "a bot's own name is no word of it");
  assert.equal(ask("e a Horizonte?", "Não sei."), null, "in many lines, a word alone says too little");
  assert.match(ask("vence quando o contrato da Horizonte?", "Não sei quando vence.")!, /vence em março/);
  assert.equal(
    ask("o contador Paulo responde?", "Não sei.", [line("O contador é o Paulo.")]),
    null,
    "it could have used what is common",
  );
  assert.equal(
    hintFor(
      { message: "o contador Paulo responde?", reply: "Não sei.", names: [] },
      [line(ACCOUNTANT, { status: "pending" })],
      [],
    ),
    null,
  );
});
