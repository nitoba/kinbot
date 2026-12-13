// Search that ignores accents (issue #305): "anuncio" finds "anúncio". The gateway's own searches: the projects board's
// `find`, and the question that goes to the memory store (a quoted full-text query over the store's SQLite index, which
// folds accents; checked here with the same tokenizer the store's index uses).
import assert from "node:assert/strict";
import { test } from "node:test";
import { DatabaseSync } from "node:sqlite";
import { find, type Item } from "./projects.mts";
import { ftsTerms } from "./memory-search.mts";

const item = (id: string, title: string, body = ""): Item =>
  ({
    id,
    kind: "task",
    title,
    body,
    status: "todo",
    area: "casa",
    fields: { tags: ["férias"] },
    order: 0,
    createdAt: "2026-12-01T10:00:00.000Z",
    updatedAt: "2026-12-01T10:00:00.000Z",
  }) as unknown as Item;

test("the projects board finds 'anuncio' for 'anúncio', in the title, the body and the tags", () => {
  const items = [item("a", "Revisar o anúncio"), item("b", "Outra coisa", "texto do ANÚNCIO"), item("c", "Nada")];
  assert.deepEqual(
    find(items, { search: "anuncio" }).items.map((entry) => entry.id),
    ["a", "b"],
  );
  assert.deepEqual(
    find(items, { search: "Anúncio revisar" }).items.map((entry) => entry.id),
    ["a"],
    "every word, accents or not",
  );
  assert.deepEqual(
    find(items, { search: "ferias" })
      .items.map((entry) => entry.id)
      .toSorted(),
    ["a", "b", "c"],
    "tags too",
  );
});

test("a memory question with no accents reaches the page that has them, and the other way round", () => {
  const db = new DatabaseSync(":memory:");
  db.exec(`CREATE VIRTUAL TABLE pages USING fts5(title, body, tokenize='unicode61 remove_diacritics 2')`);
  db.prepare("INSERT INTO pages VALUES (?, ?)").run("Clientes", "Fechar o anúncio da Lídia hoje");
  db.prepare("INSERT INTO pages VALUES (?, ?)").run("Viagem", "Passagem para São Paulo");
  const ask = (question: string) =>
    db
      .prepare("SELECT title FROM pages WHERE pages MATCH ?")
      .all(
        ftsTerms(question)
          .map((term) => `"${term}"`)
          .join(" "),
      )
      .map((row) => String(row.title));
  assert.deepEqual(ask("anuncio"), ["Clientes"]);
  assert.deepEqual(ask("lidia anúncio"), ["Clientes"]);
  assert.deepEqual(ask("sao paulo"), ["Viagem"]);
  assert.deepEqual(ask("São Paulo"), ["Viagem"]);
  assert.deepEqual(ask("anúncio"), ["Clientes"], "a letter typed as a base plus a combining accent");
});
