// The gateway's refusals in the owner's language: known ones translated, unknown English replaced by a plain sentence
// (with the English apart), English left as it is.
import assert from "node:assert/strict";
import { test } from "node:test";
import { localizedError } from "./error-words.mts";
import { setOwnerLanguage } from "./owner-language.mts";

test("English stays English", () => {
  setOwnerLanguage({ language: "en" });
  assert.deepEqual(localizedError("Bot not found"), { error: "Bot not found" });
  assert.deepEqual(localizedError("threadId must be a string"), { error: "threadId must be a string" });
});

test("in Portuguese a known refusal is said in Portuguese, an unknown English one as a plain sentence", () => {
  setOwnerLanguage({ language: "pt-BR" });
  assert.deepEqual(localizedError("Bot not found"), { error: "Não encontrei esse bot." });
  assert.deepEqual(localizedError("threadId must be a string"), {
    error: "Algo deu errado. Tente de novo.",
    detail: "threadId must be a string",
  });
  // Already Portuguese (written with tr()), or a bare code: left alone.
  assert.deepEqual(localizedError("Não deu certo em 2."), { error: "Não deu certo em 2." });
  assert.deepEqual(localizedError("timeout"), { error: "timeout" });
  setOwnerLanguage({ language: "en" });
});
