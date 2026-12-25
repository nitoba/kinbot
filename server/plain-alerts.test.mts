// The plain alerts (#291): the plan's limit with the time it comes back, in the same sentence on the phone as in the app, and a
// connected app's quota as a sentence instead of its error.
import assert from "node:assert/strict";
import test from "node:test";
import { appQuotaOf, nextMidnight } from "../shared/app-quota.mts";
import {
  limitChatLine,
  limitHomeLine,
  limitOf,
  limitPushLine,
  limitTitle,
  providerName,
} from "../shared/limit-alert.mts";
import { spokenClock, spokenWhen } from "../shared/spoken-time.mts";
import { createPushNotifier } from "./push.mts";

const ZONE = "America/Sao_Paulo";
const at = (local: string) => Date.parse(`${local}-03:00`);

test("a time is said the way a person says it, in both languages", () => {
  assert.equal(spokenClock("pt-BR", 18, 40), "18h40");
  assert.equal(spokenClock("pt-BR", 7, 0), "7h");
  assert.equal(spokenClock("en", 18, 40), "6:40 PM");
  assert.equal(spokenClock("en", 0, 0), "12 AM");
  const now = at("2026-12-11T15:00:00");
  assert.equal(spokenWhen("pt-BR", at("2026-12-11T18:40:00"), now, ZONE), "às 18h40");
  assert.equal(spokenWhen("pt-BR", at("2026-12-12T05:00:00"), now, ZONE), "amanhã às 5h");
  assert.equal(spokenWhen("pt-BR", at("2026-12-17T09:00:00"), now, ZONE), "quinta");
  assert.equal(spokenWhen("en", at("2026-12-12T05:00:00"), now, ZONE), "tomorrow at 5 AM");
  assert.equal(spokenWhen("en", now + 60_000, now, ZONE), "in a few minutes");
});

test("the limit is read from T3's mark, and its sentence is the same in the chat, on Home and on the phone", () => {
  assert.equal(limitOf({}), null);
  assert.equal(limitOf({ limitRecovery: null }), null);
  assert.deepEqual(limitOf({ limitRecovery: { resetAt: "nonsense" } }), { resetAt: null });
  const resetAt = at("2026-12-11T18:40:00");
  assert.deepEqual(limitOf({ limitRecovery: { runId: "r", resetAt: new Date(resetAt).toISOString() } }), { resetAt });
  const now = at("2026-12-11T15:00:00");
  assert.equal(providerName("claudeAgent"), "Claude");
  assert.equal(limitTitle("pt-BR", "Claude", "fiveHour"), "O Claude chegou no limite de 5 horas");
  assert.equal(
    limitChatLine("pt-BR", "Atlas", resetAt, now, ZONE),
    "Atlas responde às 18h40. Sua mensagem fica guardada.",
  );
  assert.equal(
    limitHomeLine("pt-BR", ["Atlas", "Dev"], resetAt, now, ZONE),
    "Atlas e Dev voltam às 18h40. Pedidos e aprovações continuam funcionando.",
  );
  assert.equal(limitPushLine("pt-BR", "Atlas", resetAt, now, ZONE), "Atlas volta às 18h40. Nada se perdeu.");
  assert.equal(limitPushLine("en", "Atlas", null, now, ZONE), "Atlas is back when the plan is. Nothing was lost.");
});

test("a known app's quota becomes who paused what and until when; anything else stays as it was", () => {
  const now = at("2026-12-11T15:00:00");
  const gmail = appQuotaOf('403 {"reason":"dailyLimitExceeded","message":"Daily Limit Exceeded"}', "gmail.send", now);
  assert.deepEqual(gmail, {
    vendor: "Google",
    app: "Gmail",
    daily: true,
    until: nextMidnight(now, "America/Los_Angeles"),
  });
  assert.equal(
    spokenWhen("pt-BR", gmail!.until!, now, ZONE),
    "amanhã às 5h",
    "Google's day starts at midnight in California",
  );
  const calendar = appQuotaOf("rateLimitExceeded: slow down", "google_calendar.list_events", now);
  assert.equal(calendar?.app, "Google Calendar");
  assert.equal(calendar?.daily, false);
  assert.equal(calendar?.until, null);
  const github = appQuotaOf("API rate limit exceeded for user. x-ratelimit-reset: 1765486800", "github.search", now);
  assert.equal(github?.app, "GitHub");
  assert.equal(github?.until, 1765486800 * 1000);
  assert.equal(appQuotaOf("ENOENT: no such file", "gmail.send", now), null);
  assert.equal(
    appQuotaOf("rateLimitExceeded", "some.tool", now),
    null,
    "a Google quota from an app it can't name stays raw",
  );
});

test("a bot stopped by its plan's limit is one plain push, and no 'the run failed' after it", async () => {
  let handler: ((event: unknown) => void) | null = null;
  const client = {
    stream(_tag: string, _payload: unknown, onItem: (event: unknown) => void) {
      if (_tag === "orchestration.subscribeShell") handler = onItem;
      return { done: new Promise<void>(() => {}), cancel: () => {} };
    },
  };
  const bot = {
    slug: "atlas",
    name: "Atlas",
    projectId: "p",
    mainThreadId: "main",
    notifications: true,
    hidden: false,
  };
  const sent: { title: string; body: string; tag: string; topic?: string }[] = [];
  const notifier = createPushNotifier({
    connect: async () => client as never,
    bots: async () => [bot as never],
    send: async (payload) => void sent.push(payload),
    retryMs: 60_000,
    log: () => {},
    now: () => new Date(at("2026-12-11T15:00:00")),
    timeZone: async () => ZONE,
  });
  void notifier.start();
  await new Promise((resolve) => setImmediate(resolve));
  const thread = {
    id: "main",
    projectId: "p",
    status: "running",
    activityRunStatus: "running",
    pendingRuntimeRequest: null,
  };
  handler!({ kind: "snapshot", snapshot: { threads: [thread] } });
  handler!({
    kind: "thread.updated",
    thread: {
      ...thread,
      status: "failed",
      activityRunStatus: "failed",
      modelSelection: { instanceId: "claudeAgent", model: "claude-sonnet" },
      limitRecovery: { runId: "r1", resetAt: new Date(at("2026-12-11T18:40:00")).toISOString(), autoResume: true },
    },
  });
  for (let i = 0; i < 50 && sent.length === 0; i++) await new Promise((resolve) => setTimeout(resolve, 5));
  notifier.stop();
  assert.equal(sent.length, 1);
  assert.equal(sent[0]!.title, "Claude hit its limit");
  assert.equal(sent[0]!.body, "Atlas is back at 6:40 PM. Nothing was lost.");
  assert.equal(sent[0]!.topic, "problem");
});

test("(#423) an answer that goes on in the reserve model is no news on the phone", async () => {
  let handler: ((event: unknown) => void) | null = null;
  const client = {
    stream(_tag: string, _payload: unknown, onItem: (event: unknown) => void) {
      if (_tag === "orchestration.subscribeShell") handler = onItem;
      return { done: new Promise<void>(() => {}), cancel: () => {} };
    },
  };
  const bot = {
    slug: "atlas",
    name: "Atlas",
    projectId: "p",
    mainThreadId: "main",
    notifications: true,
    hidden: false,
  };
  const sent: { title: string; body: string; tag: string; topic?: string }[] = [];
  const notifier = createPushNotifier({
    connect: async () => client as never,
    bots: async () => [bot as never],
    send: async (payload) => void sent.push(payload),
    retryMs: 60_000,
    log: () => {},
    now: () => new Date(at("2026-12-11T15:00:00")),
    timeZone: async () => ZONE,
    handled: async (threadId, runId) => threadId === "main" && runId === "r1",
  });
  void notifier.start();
  await new Promise((resolve) => setImmediate(resolve));
  const thread = {
    id: "main",
    projectId: "p",
    status: "running",
    activityRunStatus: "running",
    pendingRuntimeRequest: null,
  };
  handler!({ kind: "snapshot", snapshot: { threads: [thread] } });
  handler!({
    kind: "thread.updated",
    thread: {
      ...thread,
      status: "failed",
      activityRunStatus: "failed",
      modelSelection: { instanceId: "claudeAgent", model: "claude-sonnet" },
      limitRecovery: { runId: "r1", resetAt: new Date(at("2026-12-11T18:40:00")).toISOString(), autoResume: true },
    },
  });
  await new Promise((resolve) => setTimeout(resolve, 60));
  notifier.stop();
  assert.equal(sent.length, 0);
});
