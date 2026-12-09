// fork (#75): mixed Portuguese/English dictation, the part that needs no browser: the modes and the language each listens
// in, the glossary, the respellings a Portuguese recogniser gives English terms, the words of the bot's replies, the chips,
// the prompt an OpenAI-compatible service gets, and how the browser's recogniser is set up and read.
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  bestAlternative,
  contextTerms,
  defaultDictationMode,
  dictationLanguage,
  dictationPrompt,
  fixTerms,
  hintPhrases,
  markTerms,
  serviceLanguage,
} from "../../shared/fork-voice.mts";
import {
  dictationSetup,
  heardFrom,
  liveSegments,
  micNotice,
  NO_MIC,
  onRecognition,
  setupRecognition,
} from "../src/lib/fork/dictation.ts";

const terms = (text: string, context: string[] = []) =>
  markTerms(text, context)
    .filter((s) => s.term)
    .map((s) => s.text);
const plain = (text: string, context: string[] = []) =>
  markTerms(text, context)
    .map((s) => s.text)
    .join("");

test("a new device listens the way its browser speaks: Portuguese with English terms, or English", () => {
  assert.equal(defaultDictationMode("pt-BR"), "mixed");
  assert.equal(defaultDictationMode("pt-PT"), "mixed");
  assert.equal(defaultDictationMode("en-US"), "en");
  assert.equal(defaultDictationMode(undefined), "en");
});

test("each mode has a language: mixed and Portuguese listen in pt, English in en; a regional browser keeps its region", () => {
  assert.equal(dictationLanguage("mixed", "en-US"), "pt-BR");
  assert.equal(dictationLanguage("pt", "pt-PT"), "pt-PT");
  assert.equal(dictationLanguage("pt", "fr-FR"), "pt-BR");
  assert.equal(dictationLanguage("en", "en-GB"), "en-GB");
  assert.equal(dictationLanguage("en", "pt-BR"), "en-US");
  assert.equal(serviceLanguage("mixed"), "pt");
  assert.equal(serviceLanguage("pt"), "pt");
  assert.equal(serviceLanguage("en"), "en");
});

test("“faz o deploy do branch main” keeps its English terms as chips", () => {
  assert.deepEqual(terms("faz o deploy do branch main"), ["deploy", "branch", "main"]);
  assert.deepEqual(markTerms("faz o deploy do branch main"), [
    { text: "faz o ", term: false },
    { text: "deploy", term: true },
    { text: " do ", term: false },
    { text: "branch", term: true },
    { text: " ", term: false },
    { text: "main", term: true },
  ]);
  assert.equal(plain("faz o deploy do branch main"), "faz o deploy do branch main", "the text itself never changes");
});

test("what a Portuguese recogniser writes for those words is put right: brenche is branch, mein is main", () => {
  assert.equal(fixTerms("faz o deploi do brenche mein"), "faz o deploy do branch main");
  assert.deepEqual(terms("faz o deploi do brenche mein"), ["deploy", "branch", "main"]);
  assert.equal(fixTerms("abre um pul request e faz o merja"), "abre um pull request e faz o merge");
  assert.equal(fixTerms("o bagui está no bequende"), "o bug está no backend");
  assert.equal(fixTerms("de ploy agora"), "deploy agora", "a term heard as two words");
});

test("ordinary Portuguese is left alone, even where it looks like a term", () => {
  const text = "o comitê aprovou, puxe a lista e comece a mexer no cachê";
  assert.equal(fixTerms(text), text);
  assert.deepEqual(terms(text), []);
  assert.equal(fixTerms("nada a fazer por aqui"), "nada a fazer por aqui");
});

test("capitals don't hide a term, and the spoken casing is kept", () => {
  assert.deepEqual(terms("Faz o Deploy, depois o PUSH"), ["Deploy", "PUSH"]);
  assert.deepEqual(terms("o Pull Request está aberto"), ["Pull Request"]);
});

test("words of the bot's recent replies are terms too, spelled as there, and a slip of one letter is mended", () => {
  const reply =
    "Rode `fork_quality` e veja o `deployCheck`. O arquivo chat-composer.tsx mudou; o serviço é o HTTPS_PROXY.";
  const context = contextTerms(reply);
  assert.ok(
    context.includes("fork_quality") &&
      context.includes("deployCheck") &&
      context.includes("chat-composer") &&
      context.includes("HTTPS_PROXY"),
    context.join(),
  );
  assert.ok(!context.includes("arquivo") && !context.includes("serviço"), "ordinary words aren't");
  assert.deepEqual(terms("roda o fork_quality de novo", context), ["fork_quality"]);
  assert.equal(fixTerms("olha o deploycheck", context), "olha o deployCheck", "its casing is the bot's");
  assert.equal(
    fixTerms("olha o deploychek", context),
    "olha o deployCheck",
    "one letter off, from six letters, is the same word",
  );
  assert.equal(fixTerms("olha o deploy", context), "olha o deploy");
  assert.deepEqual(terms("um bug pequeno", context), ["bug"], "a short word isn't matched loosely");
});

test("code in a reply gives its words; plain prose and numbers give none", () => {
  assert.deepEqual(contextTerms("Está tudo certo, vamos em frente com 42 itens."), []);
  assert.ok(
    ["git", "onto"].every((word) => contextTerms("rode `git rebase --onto main`").includes(word)),
    "a code span gives its words, except the ones already known",
  );
  assert.ok(
    contextTerms("```\nconst fooBar = 1\n```\nfeito").length === 0,
    "a fenced block is skipped: it can be huge",
  );
});

test("the recogniser's alternatives: the one that holds a term wins, the first otherwise", () => {
  assert.equal(
    bestAlternative(["faz o dê ploi do brenche", "faz o deploy do branch", "faz o diploma"]),
    "faz o deploy do branch",
  );
  assert.equal(bestAlternative(["bom dia", "bom diá"]), "bom dia");
  assert.equal(bestAlternative([]), "");
});

test("the service's prompt keeps English terms in a Portuguese sentence; English and Portuguese-only need less", () => {
  const prompt = dictationPrompt("mixed", ["fork_quality"]);
  assert.match(prompt, /português/i);
  assert.match(prompt, /deploy/);
  assert.match(prompt, /fork_quality/);
  assert.match(prompt, /faz o deploy do branch main/);
  assert.ok(prompt.length < 700);
  assert.equal(dictationPrompt("en"), "");
  assert.doesNotMatch(dictationPrompt("pt"), /deploy/);
  assert.equal(hintPhrases(["fork_quality"])[0], "fork_quality", "the bot's words come first");
  assert.ok(hintPhrases([]).includes("deploy"));
});

// ── the browser's recogniser ─────────────────────────────────────────────────────────────────────────────────────

const result = (...alternatives: string[]) =>
  Object.assign(
    alternatives.map((transcript) => ({ transcript })),
    { isFinal: true },
  );

test("setup: pt-BR with alternatives and phrase hints for mixed speech; nothing extra for English or Portuguese", () => {
  const made: [string, number][] = [];
  (globalThis as any).SpeechRecognitionPhrase = function (phrase: string, boost: number) {
    made.push([phrase, boost]);
  };

  try {
    const mixed: Record<string, unknown> = { phrases: [] };
    setupRecognition(mixed, { lang: "pt-BR", mode: "mixed", context: ["fork_quality"] });
    assert.equal(mixed.lang, "pt-BR");
    assert.equal(mixed.continuous, false);
    assert.equal(mixed.interimResults, true);
    assert.equal(mixed.maxAlternatives, 3);
    assert.equal((mixed.phrases as unknown[]).length, made.length);
    assert.ok(made.length > 10 && made[0]![0] === "fork_quality" && made.some(([phrase]) => phrase === "deploy"));
    made.length = 0;
    const english: Record<string, unknown> = { phrases: [] };
    setupRecognition(english, { lang: "en-US", mode: "en", context: [] });
    assert.equal(english.maxAlternatives, undefined);
    assert.equal(made.length, 0);
  } finally {
    delete (globalThis as any).SpeechRecognitionPhrase;
  }
  // A browser without phrases (Firefox, Safari) still works: the glossary does it after the fact.
  const plainBrowser: Record<string, unknown> = {};
  setupRecognition(plainBrowser, { lang: "pt-BR", mode: "mixed", context: [] });
  assert.equal(plainBrowser.lang, "pt-BR");
  assert.ok(!("phrases" in plainBrowser));
});

test("reading what was heard: mixed picks the alternative with the term and fixes respellings; the other modes read as heard", () => {
  const results = [result("faz o deploi", "faz o deploy"), result("do brenche mein")];
  assert.equal(heardFrom(results, "mixed"), "faz o deploy do branch main");
  assert.equal(heardFrom(results, "pt"), "faz o deploi do brenche mein", "Português alone changes nothing");
  assert.equal(heardFrom([result("fix the brenche")], "en"), "fix the brenche");
  assert.equal(heardFrom(undefined, "mixed"), "");
  assert.equal(heardFrom([result("")], "mixed"), "");
});

test("the live text has chips in mixed mode and plain text otherwise", () => {
  assert.deepEqual(
    liveSegments("faz o deploy", "mixed").map((s) => s.term),
    [false, true],
  );
  assert.deepEqual(liveSegments("faz o deploy", "pt"), [{ text: "faz o deploy", term: false }]);
  assert.deepEqual(liveSegments("", "mixed"), []);
});

test("a microphone the browser blocks is the permission notice; another problem keeps its words", () => {
  assert.equal(
    micNotice(
      "The browser has blocked the microphone for this site. Open the site's settings. (NotAllowedError: x; site permission: denied)",
    ),
    NO_MIC,
  );
  assert.equal(
    micNotice(
      "Microphone access is blocked and the browser gave no prompt. (NotAllowedError: x; site permission: prompt)",
    ),
    NO_MIC,
  );
  const other = micNotice("No microphone was found on this device. (NotFoundError: nope; site permission: granted)");
  assert.equal(other.kind, "error");
  assert.equal(other.text, "No microphone was found on this device.");
  assert.match(NO_MIC.text, /Kinbot can't use the microphone\. Allow it for this site in the browser's settings\./);
});

test("the setup: the mode decides; an older General › Voice language that is neither Portuguese nor English still wins", () => {
  assert.deepEqual(dictationSetup("mixed", "", "pt-BR"), {
    mode: "mixed",
    lang: "pt-BR",
    other: null,
    label: "Português + English",
  });
  assert.deepEqual(dictationSetup("en", "", "pt-BR"), { mode: "en", lang: "en-US", other: null, label: "English" });
  assert.equal(dictationSetup("en", "en-GB", "pt-BR").lang, "en-GB", "a saved region is kept");
  assert.equal(dictationSetup("mixed", "pt-PT", "en-US").lang, "pt-PT");
  const spanish = dictationSetup("mixed", "es-ES", "pt-BR");
  assert.deepEqual(
    { ...spanish, label: undefined },
    { mode: "pt", lang: "es-ES", other: "es-ES", label: undefined },
    "no term handling in another language",
  );
  assert.match(spanish.label, /^Español/);
});

test("a recogniser with only on… handlers works as one with addEventListener", () => {
  const seen: string[] = [];
  const old: any = {};
  onRecognition(old, "result", () => seen.push("result"));
  old.onresult({});
  const modern: any = { addEventListener: (type: string, fn: () => void) => (modern[`on${type}`] = fn) };
  onRecognition(modern, "end", () => seen.push("end"));
  modern.onend();
  assert.deepEqual(seen, ["result", "end"]);
});
