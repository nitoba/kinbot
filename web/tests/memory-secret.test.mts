// (#180) What a save refused for a secret says, in both languages, and an address with a secret hidden in it, which is no link.
import assert from "node:assert/strict";
import { test } from "node:test";
import { hidesSecret, secretMark } from "../../shared/secret-mark.mts";
import { translate } from "../../shared/i18n/index.mts";
import { memoryReviewApi } from "../src/lib/kinbot/memoryReview.ts";
import { memoryApi, MemorySecretError } from "../src/lib/memory.ts";

test("a refused save says what was found, that nothing was lost and to use the Vault", async () => {
  const found = "- key ••••••••";
  globalThis.fetch = (async () =>
    new Response(JSON.stringify({ ok: false, code: "secret", message: "x", error: "x", found }), {
      status: 400,
    })) as typeof fetch;
  const says = (error: Error) =>
    error.message.includes(found) && /Nothing was lost/u.test(error.message) && /Vault/u.test(error.message);
  await assert.rejects(
    () => memoryApi.save({ slug: "atlas", scope: "bot", text: "", expectedRevision: "" }),
    (error: Error) => error instanceof MemorySecretError && says(error),
  );
  await assert.rejects(() => memoryReviewApi.edit("atlas", "m1", { text: "x" }), says);
  await assert.rejects(() => memoryReviewApi.add("atlas", { text: "x" }), says);
  assert.match(translate("pt-BR", "memory.secret", { found }), /- key •+”\. Nada se perdeu.*Cofre/u);
});

test("an address with a hidden secret is not opened as it reads", () => {
  const mark = secretMark("0123456789ab");
  assert.ok(hidesSecret(`https://example.com/?key=${mark}`));
  assert.ok(hidesSecret(new URL(`https://example.com/?key=${mark}`).href));
  assert.ok(!hidesSecret("https://example.com/?q=ação"));
});
