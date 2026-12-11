// A message one of the owner's programs sent to a room, with an access key: the room says whose key, never "You".
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { moduleEnv } from "./harness.mts";

const env = await moduleEnv("room-key-message", (path) =>
  [
    `export { RoomUserMessage } from ${path("components/kinbot/RoomUserMessage.tsx")};`,
    `export { setLocale } from ${path("lib/i18n.ts")};`,
  ].join("\n"),
);
after(() => env.close());
const { h, mount, unmount } = env;
const m = env.mod as any;
const turn = {
  id: "t",
  at: "2026-12-11T10:00:00.000Z",
  text: "hi",
  mentions: [],
  replyTo: null,
  status: "done",
  runs: [],
};
const said = async (over: object) => {
  await unmount();
  await mount(h(m.RoomUserMessage, { turn: { ...turn, ...over }, roomId: "r" }));
  const row = document.querySelector("[data-room-author]");
  return [row?.getAttribute("data-room-author"), row?.querySelector("span.font-medium")?.textContent];
};

test("a program's message is the key's, and the person's is theirs", async () => {
  m.setLocale("en");
  assert.deepEqual(await said({}), ["you", "You"]);
  assert.deepEqual(await said({ fromKey: "discord" }), ["key", "Your key “discord”"]);
  m.setLocale("pt-BR");
  assert.deepEqual(await said({ fromKey: "discord" }), ["key", "Sua chave “discord”"]);
});
