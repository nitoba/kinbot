// The warning before a bot's limits are taken off: who else could make it act, and what is said when that can't be told.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { createHearsFrom } from "./hears-from.mts";

type Deps = Parameters<typeof createHearsFrom>[0];
const fails = async () => {
  throw new Error("no answer");
};
const heard = (change: Partial<Deps> = {}) =>
  createHearsFrom({
    onlyOwner: () => false,
    rooms: async () => [
      { id: "sales", members: [{ slug: "nova" }, { slug: "atlas" }] },
      { id: "mine", members: [{ slug: "solo" }] },
      { id: "dm", members: [{ slug: "chat" }], privateChat: { personId: "p1" } },
    ],
    readers: async (room) => (room.id === "sales" ? [{ personId: "p1", name: "Ana" }] : []),
    reaches: async (channel, slug) => channel === "telegram" && slug === "nova",
    ...change,
  });

test("other people in a room or a private chat, and the chat apps that reach the bot: whether, never who", async () => {
  assert.deepEqual(await heard()("nova"), { people: true, channels: ["telegram"] });
  assert.deepEqual(await heard()("chat"), { people: true, channels: [] });
  assert.deepEqual(await heard()("solo"), { people: false, channels: [] }, "the owner's room alone");
});

test("what can't be told is warned about, each on its own", async () => {
  assert.deepEqual(await heard({ rooms: fails })("nova"), { people: true, channels: ["telegram"] });
  assert.deepEqual(await heard({ readers: fails })("solo"), { people: true, channels: [] });
  assert.deepEqual(await heard({ readers: async () => null })("solo"), { people: true, channels: [] });
  assert.deepEqual(await heard({ reaches: fails })("solo"), { people: false, channels: ["telegram", "whatsapp"] });
  const one = heard({ reaches: async (channel) => (channel === "telegram" ? fails() : false) });
  assert.deepEqual(await one("nova"), { people: true, channels: ["telegram"] }, "one channel's failure hides nothing");
});

test("where nobody else ever had an account, a room says nothing of other people", async () => {
  const alone = heard({ onlyOwner: () => true, readers: async () => null, reaches: async () => false });
  assert.deepEqual(await alone("nova"), { people: false, channels: [] });
});

test("the gateway asks each channel whether it can reach the bot, and never makes a bot over a leftover No limits", () => {
  const gateway = readFileSync(new URL("./gateway.mts", import.meta.url), "utf8").replaceAll("\r\n", "\n");
  assert.match(gateway, /reaches: \(channel, slug\) => channelHub\.reaches\(channel, slug\),/);
  // First of all, and with nothing that swallows its failure.
  assert.match(
    gateway,
    /async function startsWithNothing\([^\n]*\n(?: *\/\/[^\n]*\n)* {2}await fineAccess\.startsLimited\(slug\);\n/,
  );
});
