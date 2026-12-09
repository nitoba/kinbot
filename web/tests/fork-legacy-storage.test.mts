// fork: what the browser stored while the app was called Threebot moves to Kinbot's names, once; an unsent message is the one that matters.
import assert from "node:assert/strict";
import { test } from "node:test";
import { LEGACY_KEYS, legacyDatabaseName, migrateLegacyStorage } from "../src/lib/legacyStorage.ts";
import { parseBotBundle } from "../src/lib/botTemplates.ts";

const memory = (initial: Record<string, string> = {}) => {
  const data = new Map(Object.entries(initial));
  return {
    data,
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => void data.set(key, value),
    removeItem: (key: string) => void data.delete(key),
  };
};

test("each value moves to the new name and the old name is gone; a value already under the new name wins", () => {
  const store = memory({
    "threebot.outbox.v1": '[{"id":"unsent"}]',
    "threebot.rooms.seen": '{"a":1}',
    "kinbot.rooms.seen": '{"a":2}',
    "threebot:favorite-models": '["m"]',
    unrelated: "kept",
  });
  migrateLegacyStorage(store);
  assert.equal(store.getItem("kinbot.outbox.v1"), '[{"id":"unsent"}]');
  assert.equal(store.getItem("kinbot.rooms.seen"), '{"a":2}', "the new one is never overwritten");
  assert.equal(store.getItem("kinbot:favorite-models"), '["m"]');
  for (const old of Object.values(LEGACY_KEYS)) assert.equal(store.getItem(old), null, old);
  assert.equal(store.getItem("unrelated"), "kept");
  const before = JSON.stringify([...store.data]);
  migrateLegacyStorage(store);
  assert.equal(JSON.stringify([...store.data]), before, "a second run changes nothing");
});

test("storage that can't be read or written is left alone, never an error", () => {
  const broken = {
    getItem: () => {
      throw new Error("blocked");
    },
    setItem: () => {
      throw new Error("full");
    },
    removeItem: () => {},
  };
  assert.doesNotThrow(() => migrateLegacyStorage(broken));
});

test("the thread cache's old database name follows the current one", () => {
  assert.equal(legacyDatabaseName("kinbot.view"), "threebot.view");
  assert.equal(legacyDatabaseName("kinbot.view:/nested/"), "threebot.view:/nested/");
});

test("a Bot file saved before the rename (format threebot-bot-v1) still opens", () => {
  const raw = JSON.stringify({ format: "threebot-bot-v1", name: "Old", label: "x", shape: "ball", color: "teal" });
  assert.equal(parseBotBundle(raw).name, "Old");
  assert.equal(parseBotBundle(raw).format, "kinbot-bot-v1", "and is read as the new format");
  assert.throws(() => parseBotBundle(JSON.stringify({ format: "other", name: "x" })), /Invalid/);
});
