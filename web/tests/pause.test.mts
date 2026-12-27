import { test } from "node:test";
import assert from "node:assert/strict";
import { formatWhen } from "../../shared/when-words.mts";
import type { BotPauseView } from "../../shared/bot-pause.mts";
import { setLocale, t } from "../src/lib/i18n.ts";
import { keptIn, pauseLine, troubleText, untilOf } from "../src/lib/kinbot/pause.ts";

const NOW = new Date(2026, 11, 24, 14, 20).getTime();
const view = (over: Partial<BotPauseView> = {}): BotPauseView => ({
  slug: "atlas",
  since: new Date(NOW).toISOString(),
  until: null,
  phase: "paused",
  finishing: [],
  trouble: null,
  kept: [],
  missed: [],
  held: [],
  ...over,
});

test("one message is left kept, and several are", () => {
  setLocale("pt-BR");
  assert.equal(t("pause.leaveKept", { count: 1 }), "Deixar guardada");
  assert.equal(t("pause.leaveKept", { count: 2 }), "Deixar guardadas");
  setLocale("en");
});

test("a routine held by the pause says so in few words: the bot's name, beside it already, was cut", () => {
  for (const locale of ["pt-BR", "en"] as const) {
    setLocale(locale);
    assert.ok(t("pause.routineHeld").length <= 20, t("pause.routineHeld"));
  }
  setLocale("en");
});

test("until when each choice is, in this device's time", () => {
  assert.equal(untilOf("hour", NOW), NOW + 3_600_000);
  assert.equal(untilOf("tomorrow", NOW), new Date(2026, 11, 25, 8).getTime());
  assert.equal(untilOf("open", NOW), null);
  assert.equal(untilOf("date", NOW, "2027-01-02", "09:30"), new Date(2027, 0, 2, 9, 30).getTime());
  assert.equal(untilOf("date", NOW, "2026-12-24", "14:19"), undefined, "a time that has passed");
  assert.equal(untilOf("date", NOW, "", "09:30"), undefined);
});

test("the line under a paused bot's name", () => {
  setLocale("pt-BR");
  const until = new Date(2026, 11, 25, 8).toISOString();
  assert.equal(pauseLine(view({ until }), NOW)?.text, "Em pausa até amanhã, 8:00");
  assert.equal(pauseLine(view(), NOW)?.text, "Em pausa");
  assert.equal(
    pauseLine(view({ finishing: [{ threadId: "t", title: "x" }] }), NOW)?.text,
    "Vai pausar quando terminar",
  );
  assert.equal(pauseLine(view({ phase: "back" }), NOW), null);
  assert.equal(pauseLine(undefined, NOW), null);
});

test("a chat shows only the owner's own messages of that chat", () => {
  const one = { id: "a", kind: "own" as const, at: "", text: "x", files: 0, state: "waiting" as const, threadId: "t" };
  const pause = view({ kept: [one, { ...one, id: "b", threadId: "u" }, { ...one, id: "c", kind: "channel" }] });
  assert.deepEqual(
    keptIn(pause, "t").map(({ id }) => id),
    ["a"],
  );
  assert.deepEqual(keptIn(pause, null), []);
});

test("why it isn't fully paused", () => {
  setLocale("pt-BR");
  const next = new Date(2026, 11, 24, 16).toISOString();
  const one = { id: "r", title: "Limpar", next };
  assert.equal(
    troubleText({ routines: [one], work: 0, unread: false }, NOW),
    "“Limpar” não respondeu e ainda pode executar hoje, 16:00.",
  );
  assert.match(troubleText({ routines: [one, one], work: 0, unread: false }, NOW), /^2 rotinas/);
  assert.match(troubleText({ routines: [], work: 1, unread: false }, NOW), /ainda não parou/);
  assert.match(troubleText({ routines: [one], work: 0, unread: true }, NOW), /computador/);
});

test("when, across a year, a zone and a change of daylight saving", () => {
  const at = Date.parse("2026-12-31T23:30:00Z");
  assert.equal(formatWhen(at, "pt-BR", "America/Sao_Paulo", at - 3_600_000), "hoje, 20:30");
  assert.equal(formatWhen(at, "pt-BR", "Asia/Tokyo", at - 10 * 3_600_000), "amanhã, 8:30");
  // The 23-hour day of a spring change is still one day away.
  const spring = Date.parse("2026-03-29T10:00:00Z");
  assert.equal(formatWhen(spring, "pt-BR", "Europe/Lisbon", spring - 22 * 3_600_000), "amanhã, 11:00");
});
