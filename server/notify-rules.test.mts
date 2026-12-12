// Settings › Notifications (#289): quiet hours that let through what expires, a choice per kind, and the push sender that keeps them.
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { generateVAPIDKeys } from "web-push";
import {
  DEFAULT_NOTIFY_RULES,
  notifyVerdict,
  patchNotifyRules,
  quietUntil,
  readNotifyRules,
  type NotifyRules,
} from "../shared/notify-rules.mts";
import { createPushStore, topicOf, type PushPayload } from "./push.mts";

const ZONE = "America/Sao_Paulo"; // UTC-3, no daylight saving
const at = (local: string) => Date.parse(`${local}-03:00`);
const night = (patch: Partial<NotifyRules["quiet"]> = {}): NotifyRules => ({
  ...DEFAULT_NOTIFY_RULES,
  quiet: { ...DEFAULT_NOTIFY_RULES.quiet, on: true, ...patch },
});

test("a broken or missing record reads as the defaults, field by field", () => {
  assert.deepEqual(readNotifyRules(undefined), DEFAULT_NOTIFY_RULES);
  assert.deepEqual(readNotifyRules("nonsense"), DEFAULT_NOTIFY_RULES);
  const read = readNotifyRules({ quiet: { on: true, from: "25:00", days: "never" }, kinds: { routine: "loud" } });
  assert.equal(read.quiet.on, true);
  assert.equal(read.quiet.from, "22:00");
  assert.equal(read.quiet.days, "every");
  assert.equal(read.kinds.routine, "sound");
});

test("a save names valid fields only, and keeps what it leaves out", () => {
  const saved = patchNotifyRules(DEFAULT_NOTIFY_RULES, {
    quiet: { on: true, to: "06:30" },
    kinds: { botTalk: "quiet" },
  });
  assert.ok("value" in saved);
  assert.equal(saved.value.quiet.on, true);
  assert.equal(saved.value.quiet.from, "22:00");
  assert.equal(saved.value.quiet.to, "06:30");
  assert.equal(saved.value.kinds.botTalk, "quiet");
  assert.equal(saved.value.kinds.finished, DEFAULT_NOTIFY_RULES.kinds.finished);
  assert.ok("error" in patchNotifyRules(DEFAULT_NOTIFY_RULES, { quiet: { from: "7am" } }));
  assert.ok("error" in patchNotifyRules(DEFAULT_NOTIFY_RULES, { quiet: { from: "07:00", to: "07:00" } }));
  assert.ok("error" in patchNotifyRules(DEFAULT_NOTIFY_RULES, { kinds: { request: "off" } }), "requests always ring");
  assert.ok("error" in patchNotifyRules(DEFAULT_NOTIFY_RULES, { kinds: { finished: "loud" } }));
});

test("the quiet window crosses midnight in the owner's time zone and says when it ends", () => {
  const rules = night();
  assert.equal(quietUntil(rules, at("2026-12-10T21:59:00"), ZONE), null);
  assert.equal(quietUntil(rules, at("2026-12-10T22:00:00"), ZONE), at("2026-12-11T07:00:00"));
  assert.equal(quietUntil(rules, at("2026-12-11T03:15:30"), ZONE), at("2026-12-11T07:00:00"));
  assert.equal(quietUntil(rules, at("2026-12-11T07:00:00"), ZONE), null);
  assert.equal(quietUntil({ ...rules, quiet: { ...rules.quiet, on: false } }, at("2026-12-11T03:00:00"), ZONE), null);
});

test("weekdays and weekends count the night by the day it starts", () => {
  // 2026-12-11 is a Friday, 2026-12-13 a Sunday.
  const weekdays = night({ days: "weekdays" });
  assert.notEqual(quietUntil(weekdays, at("2026-12-12T02:00:00"), ZONE), null, "Friday night, after midnight");
  assert.equal(quietUntil(weekdays, at("2026-12-12T23:00:00"), ZONE), null, "Saturday night");
  const weekends = night({ days: "weekends" });
  assert.notEqual(quietUntil(weekends, at("2026-12-13T23:30:00"), ZONE), null, "Sunday night");
  assert.equal(quietUntil(weekends, at("2026-12-14T23:30:00"), ZONE), null, "Monday night");
});

test("in the window only a request that expires before it ends rings, and only when let through", () => {
  const rules = night();
  const now = at("2026-12-11T02:00:00");
  const soon = at("2026-12-11T02:30:00");
  const later = at("2026-12-11T09:00:00");
  assert.equal(notifyVerdict({ topic: "request", expiresAt: soon }, rules, now, ZONE), "sound");
  assert.equal(notifyVerdict({ topic: "request", expiresAt: later }, rules, now, ZONE), "drop");
  assert.equal(notifyVerdict({ topic: "request" }, rules, now, ZONE), "drop");
  assert.equal(notifyVerdict({ topic: "request", expiresAt: soon }, night({ letExpiring: false }), now, ZONE), "drop");
  assert.equal(notifyVerdict({ topic: "problem" }, rules, now, ZONE), "drop");
});

test("outside the window a request rings and every other kind follows its choice", () => {
  const rules: NotifyRules = {
    ...night(),
    kinds: { finished: "quiet", routine: "sound", problem: "sound", botTalk: "off" },
  };
  const noon = at("2026-12-11T12:00:00");
  assert.equal(notifyVerdict({ topic: "request" }, rules, noon, ZONE), "sound");
  assert.equal(notifyVerdict({ topic: "finished" }, rules, noon, ZONE), "quiet");
  assert.equal(notifyVerdict({ topic: "routine" }, rules, noon, ZONE), "sound");
  assert.equal(notifyVerdict({ topic: "botTalk" }, rules, noon, ZONE), "drop");
});

test("a notice's topic is what its sender said, else what its kind means", () => {
  assert.equal(topicOf({ kind: "waiting" }), "request");
  assert.equal(topicOf({ kind: "finished" }), "finished");
  assert.equal(topicOf({ kind: "failed" }), "problem");
  assert.equal(topicOf({ kind: "finished", topic: "routine" }), "routine");
});

test("the push sender keeps the owner's choices: dropped goes nowhere, quiet goes without sound, a test always goes", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "kinbot-notify-rules-"));
  try {
    const keys = generateVAPIDKeys();
    const sent: PushPayload[] = [];
    const verdicts: Record<string, "sound" | "quiet" | "drop"> = { finished: "quiet", botTalk: "drop" };
    const store = createPushStore({
      file: path.join(dir, "push.json"),
      generateKeys: () => keys,
      sender: async (_target, body) => void sent.push(JSON.parse(String(body))),
      policy: (payload) => verdicts[topicOf(payload)] ?? "sound",
    });
    const phone = {
      endpoint: "https://push.example/phone",
      keys: { p256dh: "p256dh-value-1234567890", auth: "auth-value-1234" },
    };
    await store.subscribe(phone, undefined, undefined, "phone");
    const base = { title: "Atlas", body: "Done", url: "/?bot=atlas", bot: "atlas" };

    const dropped = await store.send({ ...base, tag: "room", kind: "finished", topic: "botTalk" });
    assert.equal(dropped.sent, 0);
    assert.equal(dropped.dropped, true);
    assert.equal(sent.length, 0);

    await store.send({ ...base, tag: "atlas", kind: "finished" });
    assert.equal(sent.at(-1)?.silent, true);

    await store.send({ ...base, tag: "waiting:atlas:t1", kind: "waiting" });
    assert.equal(sent.at(-1)?.silent, undefined);

    // A "resolved" for a notice that was dropped has nothing to close.
    await store.send({ ...base, tag: "room", kind: "resolved" });
    assert.equal(sent.length, 2);

    // The Settings test names its device and is never held to the rules.
    verdicts.problem = "drop";
    const tested = await store.send({ ...base, tag: "test", title: "Test" }, { endpoint: phone.endpoint });
    assert.equal(tested.sent, 1);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
