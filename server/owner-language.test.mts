// what the gateway writes for the owner (push, the words of an approval, the warnings) follows the language they
// chose in Settings, else the one their browser said the first time; English when neither says.
import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { describeScope } from "../shared/approval-rules.mts";
import { waitingBody } from "../shared/waiting-words.mts";
import { createExpiryWarner } from "./approval-expiry.mts";
import { failedBody, silentBody, stuckBody } from "./never-silent.mts";
import { restartNotice, t3LinkNotice } from "./notices.mts";
import { ownerLocale, setOwnerLanguage } from "./owner-language.mts";
import { spendPush } from "./spend-notice.mts";
import type { PushPayload } from "./push.mts";

afterEach(() => void setOwnerLanguage({ language: "auto", detectedLanguage: "" }));

test("the owner's own choice wins, then what the browser said, then English", () => {
  assert.equal(ownerLocale(), "en");
  assert.equal(setOwnerLanguage({ language: "pt-BR", detectedLanguage: "en" }), "pt-BR");
  assert.equal(setOwnerLanguage({ language: "en", detectedLanguage: "pt-BR" }), "en");
  assert.equal(setOwnerLanguage({ language: "auto", detectedLanguage: "pt-BR" }), "pt-BR", "auto follows the browser");
  assert.equal(setOwnerLanguage({ language: "auto", detectedLanguage: "" }), "en");
  assert.equal(setOwnerLanguage({}), "en");
  assert.equal(setOwnerLanguage(null), "en");
  assert.equal(
    setOwnerLanguage({ language: "klingon", detectedLanguage: 3 }),
    "en",
    "nothing odd in the file breaks it",
  );
});

test("a push about a request that waits says what it wants, in Portuguese", () => {
  setOwnerLanguage({ language: "pt-BR" });
  assert.equal(waitingBody({ kind: "command" }, ownerLocale()), "Quer executar um comando");
  assert.equal(waitingBody({ kind: "file-change" }, ownerLocale()), "Quer alterar arquivos");
  assert.equal(waitingBody({ kind: "mcp-elicitation" }, ownerLocale()), "Quer usar um aplicativo conectado");
  assert.equal(waitingBody({ kind: "user_input" }, ownerLocale()), "Tem uma pergunta para você");
  assert.equal(waitingBody({ id: "r" }, ownerLocale()), "Esperando por você");
  assert.equal(waitingBody({ kind: "command" }), "Wants to run a command", "English by default");
});

test("the failed, silent and stuck pushes follow the owner's language", () => {
  assert.equal(silentBody(), "Finished without replying. Open the chat to try again.");
  setOwnerLanguage({ language: "pt-BR" });
  assert.equal(silentBody(), "Terminou sem responder. Abra a conversa para tentar de novo.");
  assert.equal(failedBody(), "Não foi possível terminar o que você pediu. Abra a conversa para tentar de novo.");
  assert.equal(
    stuckBody({ signal: "looping", detail: "Sem progresso há mais de uma hora" } as Parameters<typeof stuckBody>[0]),
    "Pode estar travado. Sem progresso há mais de uma hora.",
  );
});

test("the notices about Kinbot itself are in Portuguese too", () => {
  setOwnerLanguage({ language: "pt-BR" });
  assert.equal(t3LinkNotice("lost").body, "A conexão com o motor do Kinbot caiu. Seus bots esperam até ela voltar.");
  assert.equal(t3LinkNotice("back").body, "Conectado ao motor do Kinbot de novo. Seus bots voltaram ao trabalho.");
  assert.equal(restartNotice().body, "O Kinbot parou de repente e já está funcionando de novo.");
});

test("the warning before an approval expires is written in the owner's language", async () => {
  setOwnerLanguage({ language: "pt-BR" });
  const sent: PushPayload[] = [];
  const now = Date.parse("2026-12-08T12:00:00Z");
  const warner = createExpiryWarner({
    owner: async () => ({ slug: "atlas", name: "Atlas", mainThreadId: "main" }),
    send: async (payload) => void sent.push(payload),
    now: () => now,
    setTimer: (job) => (job(), 0),
  });
  warner.noticeShell({
    kind: "thread.updated",
    thread: {
      id: "chat-1",
      pendingRuntimeRequest: { id: "r1", kind: "command", expiresAt: new Date(now + 3 * 60_000).toISOString() },
    },
  });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(sent[0]?.title, "Atlas");
  assert.equal(sent[0]?.body, "Esperando por você. Expira em 3 min.");
});

test("a budget notice names who is paused, in Portuguese", async () => {
  setOwnerLanguage({ language: "pt-BR" });
  const context = { botName: async () => ({ slug: "atlas", name: "Atlas" }), taskTitle: async () => null };
  const paused = await spendPush(
    { kind: "paused", key: "bot:atlas", cause: { kind: "budget" }, reason: "Limite diário" } as Parameters<
      typeof spendPush
    >[0],
    context as Parameters<typeof spendPush>[1],
  );
  assert.equal(paused?.title, "Atlas está em pausa");
  const resumed = await spendPush(
    { kind: "resumed", key: "bot:atlas" } as Parameters<typeof spendPush>[0],
    context as Parameters<typeof spendPush>[1],
  );
  assert.equal(resumed?.title, "Atlas voltou a funcionar");
  assert.equal(resumed?.body, "Seguiu além do limite.");
});

test("what an approval's rule covers is told in Portuguese", () => {
  assert.equal(
    describeScope({ type: "command", prefix: "git status" }, "pt-BR"),
    "comandos que começam com `git status`",
  );
  assert.equal(describeScope({ type: "app", name: "Gmail" }, "pt-BR"), "o aplicativo Gmail");
  assert.equal(describeScope({ type: "kind", kind: "file-change" }, "pt-BR"), "toda alteração de arquivo");
  assert.equal(describeScope({ type: "kind", kind: "file-change" }), "every file change");
});
