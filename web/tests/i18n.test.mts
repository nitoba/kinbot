// the translations hold together, and the screens that were translated stay translated.
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { CATALOG, EN, type MessageKey } from "../../shared/i18n/catalog.mts";
import {
  formatDate,
  formatList,
  formatMoney,
  formatNumber,
  LOCALES,
  paramNames,
  pickLocale,
  resolveLocale,
  translate,
} from "../../shared/i18n/index.mts";
import { scanFile, scanSource } from "./i18n-scan.mts";
import { MIGRATED } from "./i18n-migrated.mts";

const root = fileURLToPath(new URL("../../", import.meta.url));
const keys = Object.keys(EN) as MessageKey[];

test("every locale has every key, and no other", () => {
  for (const locale of LOCALES) {
    assert.deepEqual(Object.keys(CATALOG[locale]).toSorted(), keys.toSorted(), locale);
  }
});

test("a translation takes the same values as its English, and has no empty text", () => {
  for (const key of keys) {
    for (const locale of LOCALES) {
      const text = CATALOG[locale][key];
      assert.ok(text.trim().length > 0, `${locale} ${key} is empty`);
      assert.deepEqual(paramNames(text), paramNames(EN[key]), `${locale} ${key} takes other values than English`);
    }
  }
});

test("the Portuguese is written with its accents and is not left in English", () => {
  // Names, numbers and shared words (Kinbot, "Gmail", "<1 min") may match; sentences may not.
  const left = keys.filter((key) => {
    if (CATALOG["pt-BR"][key] !== EN[key]) return false;
    // Names of products and sites, which are the same in every language.
    const words = EN[key]
      .replace(/Cloudflare Access|Open Bot Avatar|Claude Code/g, " ")
      .replace(/\{[^}]*\}/g, "")
      .replace(/[^\p{L}\s]/gu, " ");
    return (
      words
        .trim()
        .split(/\s+/)
        .filter((word) => word.length > 3).length > 1
    );
  });
  assert.deepEqual(left, [], "left in English");
  const all = keys.map((key) => CATALOG["pt-BR"][key]).join("\n");
  for (const word of ["configuracao", "conexao", "notificacao", "voce", "nao", "ja", "tambem", "ate", "apos"]) {
    assert.ok(!new RegExp(`(?<!\\p{L})${word}(?!\\p{L})`, "iu").test(all), `an accent is missing in "${word}"`);
  }
});

test("a key a catalog lacks falls back to English", () => {
  const spoken = CATALOG["pt-BR"] as Partial<Record<MessageKey, string>>;
  const original = spoken["onboarding.back"];
  try {
    spoken["onboarding.back"] = undefined;
    assert.equal(translate("pt-BR", "onboarding.back"), "Back");
  } finally {
    spoken["onboarding.back"] = original;
  }
  assert.equal(translate("pt-BR", "onboarding.back"), "Voltar");
});

test("plurals follow the language's own rules", () => {
  assert.equal(translate("en", "onboarding.stepsLeft", { count: 1 }), "1 step left");
  assert.equal(translate("en", "onboarding.stepsLeft", { count: 4 }), "4 steps left");
  assert.equal(translate("pt-BR", "onboarding.stepsLeft", { count: 1 }), "Falta 1 passo");
  assert.equal(translate("pt-BR", "onboarding.stepsLeft", { count: 4 }), "Faltam 4 passos");
  // =0 beats the language's "one" (Portuguese reads 0 as singular).
  assert.equal(translate("en", "needs.waitingCount", { count: 0 }), "Nothing is waiting on you");
  assert.equal(translate("pt-BR", "needs.waitingCount", { count: 0 }), "Nada está esperando por você");
  assert.equal(translate("pt-BR", "needs.waitingCount", { count: 1 }), "1 coisa está esperando por você");
  assert.equal(translate("pt-BR", "needs.waitingCount", { count: 3 }), "3 coisas estão esperando por você");
  assert.equal(translate("pt-BR", "needs.waitedHours", { count: 1 }), "1 hora");
  assert.equal(translate("pt-BR", "needs.waitedHours", { count: 30 }), "30 horas");
  // The number is written the way the language writes it.
  assert.equal(translate("pt-BR", "needs.waitedDays", { count: 1200 }), "1.200 dias");
  assert.equal(translate("en", "needs.waitedDays", { count: 1200 }), "1,200 days");
});

test("values, choices and mistakes in a message", () => {
  assert.equal(translate("pt-BR", "needs.reply.sent", { bot: "Atlas" }), "Enviado para Atlas.");
  assert.equal(translate("en", "needs.reply.sent"), "Sent to {bot}.", "a missing value stays visible");
  assert.deepEqual(paramNames("{who} {n, plural, one {# a} other {# b {x}}}"), ["n", "who", "x"]);
  assert.throws(() => paramNames("{n, plural, one {a}}"), /other/);
  assert.throws(() => paramNames("oops }"), /unbalanced/);
});

test("which language a browser or a setting means", () => {
  assert.equal(pickLocale(["pt-BR", "en"]), "pt-BR");
  assert.equal(pickLocale(["pt-PT"]), "pt-BR");
  assert.equal(pickLocale(["pt"]), "pt-BR");
  assert.equal(pickLocale(["fr-FR", "pt-BR"]), "pt-BR", "the first language Kinbot speaks");
  assert.equal(pickLocale(["en-GB", "pt-BR"]), "en");
  assert.equal(pickLocale(["es", "fr"]), "en", "English is the fallback");
  assert.equal(pickLocale(undefined), "en");
  assert.equal(resolveLocale("pt-BR", "en"), "pt-BR", "an own choice wins");
  assert.equal(resolveLocale("en", "pt-BR"), "en");
  assert.equal(resolveLocale("auto", "pt-BR"), "pt-BR");
  assert.equal(resolveLocale("auto", ""), "en");
  assert.equal(resolveLocale(undefined, undefined), "en");
});

test("money, numbers, dates and lists are written the Brazilian way", () => {
  const nbsp = " ";
  assert.equal(formatMoney("pt-BR", 50, "BRL"), `R$${nbsp}50,00`);
  assert.equal(formatMoney("pt-BR", 1500.5, "BRL"), `R$${nbsp}1.500,50`);
  assert.equal(formatMoney("en", 1500.5, "USD"), "$1,500.50");
  assert.equal(formatMoney("pt-BR", 5, "USD"), `US$${nbsp}5,00`);
  assert.equal(formatNumber("pt-BR", 1234567.891, { maximumFractionDigits: 1 }), "1.234.567,9");
  const at = new Date("2026-12-09T15:30:00Z");
  assert.equal(formatDate("pt-BR", at, "date", "UTC"), "9 de dez. de 2026");
  assert.equal(formatDate("pt-BR", at, "time", "UTC"), "15:30");
  assert.equal(formatDate("pt-BR", at, "monthDay", "UTC"), "9 de dez.");
  assert.match(formatDate("en", at, "time", "UTC"), /^3:30\s?PM$/);
  assert.equal(formatList("pt-BR", ["Claude", "Codex", "Cursor"]), "Claude, Codex e Cursor");
  assert.equal(formatList("en", ["Claude", "Codex", "Cursor"]), "Claude, Codex, and Cursor");
});

const found = (code: string) => scanSource("x.tsx", code).map((finding) => finding.text);

test("the scanner finds words that were left out of t()", () => {
  assert.deepEqual(found(`const a = <p>Hello there</p>;`), ["Hello there"]);
  assert.deepEqual(found(`const a = <input placeholder="Search models" aria-label="Search" />;`), [
    "Search models",
    "Search",
  ]);
  assert.deepEqual(found(`const a = { label: "Approve", detail: "Needs your answer" };`), [
    "Approve",
    "Needs your answer",
  ]);
  assert.deepEqual(found("const a = `Hello ${name}, welcome`;"), ["Hello {}, welcome"]);
  assert.deepEqual(found(`const a = <p>{t("needs.title")}</p>;`), []);
  assert.deepEqual(
    found(`const a = <div className="flex min-h-0 flex-col" data-testid="needs-you" role="listbox" />;`),
    [],
  );
  assert.deepEqual(found(`if (event.key === "Enter") run("git push");`), []);
  assert.deepEqual(
    found(`const a = <b>Kinbot</b>; const b = <code>t3 service install</code>;`),
    [],
    "brands and code are not words",
  );
  assert.deepEqual(
    found(`// i18n-ok: a developer error\nthrow new Error("An onboarding step needs the page around it.");`),
    [],
  );
  assert.deepEqual(found(`// i18n-todo:start\nconst a = <p>Not yet</p>;\n// i18n-todo:end\nconst b = <p>Done</p>;`), [
    "Done",
  ]);
});

test("every translated file has all its words in the catalog", () => {
  const problems = MIGRATED.flatMap((file) =>
    scanFile(`${root}${file}`).map((finding) => `${file}:${finding.line}  ${finding.text}`),
  );
  assert.deepEqual(
    problems,
    [],
    "a string without a key: add it to shared/i18n/en/*.mts and its Portuguese, then use t()",
  );
});

test("the list of translated files names real files that use the catalog", () => {
  for (const file of MIGRATED) {
    const source = readFileSync(`${root}${file}`, "utf8");
    assert.match(source, /\bt\(|\btr\(|translate\(|waitingBody/, `${file} is listed but never translates anything`);
  }
  assert.equal(new Set(MIGRATED).size, MIGRATED.length, "a file is listed twice");
});

test("a catalog key is used somewhere, or is built from a prefix that is", () => {
  const files = ["web/src", "server", "shared"].flatMap((dir) => walk(`${root}${dir}`));
  const text = files.map((file) => readFileSync(file, "utf8")).join("\n");
  const unused = keys.filter((key) => {
    if (text.includes(`"${key}"`) || text.includes(`'${key}'`)) return false;
    // Keys looked up through a template (`needs.empty.${filter}`) are used through their prefix.
    const prefix = key.slice(0, key.lastIndexOf(".") + 1);
    const deeper = key.split(".").slice(0, -2).join(".") + ".";
    return !text.includes("`" + prefix) && !text.includes("`" + deeper);
  });
  assert.deepEqual(unused, [], "a key nobody uses");
});

function walk(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    if (
      entry.name === "node_modules" ||
      entry.name.endsWith(".test.mts") ||
      dir.endsWith("shared/i18n") ||
      dir.includes("shared/i18n/")
    )
      return [];
    const path = `${dir}/${entry.name}`;
    if (entry.isDirectory()) return walk(path);
    return /\.(mts|ts|tsx)$/.test(entry.name) ? [path] : [];
  });
}

test("what a delete does is said without naming T3, which people here never see", () => {
  for (const words of Object.values(CATALOG) as (typeof EN)[])
    for (const key of [
      "roomDialog.deleteText",
      "roomDialog.deleteAsk",
      "roomList.deleteText",
      "rooms.deleteRoutines",
      "rooms.routinesStay",
      "deleteChats.body",
      "private.delete.text",
      "newBotDialog.deleteText",
      "newBotDialog.plainText",
    ] as const)
      assert.doesNotMatch(words[key], /T3/, key);
});
