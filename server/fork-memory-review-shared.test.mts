// The words the Memory page and the gateway share (issue #66): lines, days, facts and what "Keep it?" says.
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  agoWords,
  cleanMemoryText,
  dayLabel,
  entryLine,
  factValue,
  groupByDay,
  isLocked,
  keepItShort,
  keepItTitle,
  lineKey,
  matchesQuery,
  memoryStats,
  parseMemorySettings,
  shortUrl,
  sourceLine,
  type MemoryEntry,
} from "../shared/fork-memory-review.mts";

const src = (extra: object) => ({ kind: "chat", label: "Production server", ...extra }) as never;
const make = (id: string, status: string, author: string, at: string) =>
  ({ id, status, author, createdAt: at }) as unknown as MemoryEntry;

test("a line is compared without its bullet, its marker or its spacing", () => {
  assert.equal(lineKey("-   Prefers  Postgres <!-- yours -->"), "Prefers Postgres");
  assert.equal(lineKey("1. Prefers Postgres"), "Prefers Postgres");
  assert.equal(entryLine({ text: "Name is Nitoba.", author: "owner" }), "- Name is Nitoba. <!-- yours -->");
  assert.equal(entryLine({ text: "Prefers tea.", author: "bot" }), "- Prefers tea.");
  assert.equal(cleanMemoryText("  - a\n\n b  "), "a b");
  assert.equal(isLocked({ author: "owner", status: "active" }), true);
  assert.equal(isLocked({ author: "bot", status: "active" }), false);
});

test("settings default to saving on its own, with the chat line on", () => {
  assert.deepEqual(parseMemorySettings(undefined), { mode: "auto", showInChat: true });
  assert.deepEqual(parseMemorySettings({ mode: "off", showInChat: false }), { mode: "off", showInChat: false });
  assert.deepEqual(parseMemorySettings({ mode: "everything", showInChat: "yes" }), { mode: "auto", showInChat: true });
});

test("days are named the way the timeline names them", () => {
  const now = new Date(2026, 11, 8, 15, 0);
  assert.equal(dayLabel(new Date(2026, 11, 8, 9, 0).toISOString(), now, "en-US"), "Today");
  assert.equal(dayLabel(new Date(2026, 11, 7, 23, 0).toISOString(), now, "en-US"), "Yesterday");
  assert.equal(dayLabel(new Date(2026, 11, 5, 12, 0).toISOString(), now, "en-US"), "Saturday");
  assert.equal(dayLabel(new Date(2026, 10, 20, 12, 0).toISOString(), now, "en-US"), "Nov 20");
  assert.equal(dayLabel("nonsense", now), "Earlier");
  const groups = groupByDay(
    [
      { createdAt: new Date(2026, 11, 8, 10).toISOString() },
      { createdAt: new Date(2026, 11, 8, 9).toISOString() },
      { createdAt: new Date(2026, 11, 7, 9).toISOString() },
    ],
    now,
    "en-US",
  );
  assert.deepEqual(
    groups.map((group) => [group.day, group.items.length]),
    [
      ["Today", 2],
      ["Yesterday", 1],
    ],
  );
});

test("how long ago, and an address a person can read", () => {
  const now = Date.parse("2026-12-08T12:00:00Z");
  assert.equal(agoWords("2026-12-08T11:58:00Z", now), "2 min");
  assert.equal(agoWords("2026-12-08T09:00:00Z", now), "3 h");
  assert.equal(agoWords("2026-12-04T12:00:00Z", now), "4 days");
  assert.equal(agoWords("2026-12-08T11:59:50Z", now), "under a minute");
  assert.equal(agoWords(null, now), "");
  assert.equal(
    shortUrl("https://www.hetzner.com/cloud/limits/dedicated-vcpu-limits"),
    "hetzner.com/cloud/…/dedicated-vcpu-limits",
  );
  assert.equal(shortUrl("https://example.com/"), "example.com");
});

test("a named fact reads as its value, and search ignores accents", () => {
  assert.equal(factValue({ text: "Time zone is America/São Paulo.", label: "Time zone" }), "America/São Paulo");
  assert.equal(factValue({ text: "Works from Florianópolis", label: "Works from" }), "Florianópolis");
  assert.equal(factValue({ text: "You deploy only after 6 PM.", label: "Deploys" }), "You deploy only after 6 PM");
  assert.equal(
    factValue({ text: "You deploy only after 6 PM.", label: "Deploys", value: "Only after 6 PM." }),
    "Only after 6 PM",
  );
  assert.equal(factValue({ text: "Prefers tea.", label: null }), "Prefers tea");
  assert.equal(factValue({ text: "Talks a lot…", label: null }), "Talks a lot…");
  const entry = {
    text: "Works from Florianópolis",
    label: null,
    source: { kind: "chat", label: "Trip to Floripa", quote: null },
  } as unknown as MemoryEntry;
  assert.equal(matchesQuery(entry, "florianopolis"), true);
  assert.equal(matchesQuery(entry, "TRIP"), true);
  assert.equal(matchesQuery(entry, "passport"), false);
  assert.equal(matchesQuery(entry, "  "), true);
});

test("what the cards say about where a memory came from", () => {
  assert.equal(keepItTitle("Atlas", "web"), "Atlas read this on a web page. Keep it?");
  assert.equal(keepItTitle("Atlas", "email"), "Atlas read this in an email. Keep it?");
  assert.equal(keepItTitle("Atlas", "file"), "Atlas read this in a file. Keep it?");
  assert.equal(keepItShort("web"), "From a web page · keep it?");
  assert.equal(sourceLine(src({})), "Chat · Production server");
  assert.equal(sourceLine(src({ kind: "routine", label: "Weekly finance check" })), "Routine · Weekly finance check");
  assert.equal(sourceLine(src({ kind: "outside", outside: "web", label: "hetzner.com" })), "Web · hetzner.com");
  assert.equal(sourceLine(src({ kind: "owner" })), "You wrote this");
});

test("the numbers in the hero count what is saved, what you wrote and what waits", () => {
  const stats = memoryStats([
    make("1", "active", "bot", "2026-12-08T10:00:00Z"),
    make("2", "active", "owner", "2026-12-08T11:00:00Z"),
    make("3", "pending", "bot", "2026-12-08T12:00:00Z"),
  ]);
  assert.deepEqual(stats, { remembered: 2, writtenByYou: 1, pending: 1, lastAt: "2026-12-08T11:00:00Z" });
});
