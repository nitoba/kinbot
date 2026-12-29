// A room's threads land their words slower than a chat's. The same thread leaving a room for its chat must end on the newest words.
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { moduleEnv } from "./harness.mts";

const env = await moduleEnv(
  "thread-pace",
  (path) => `export { useApp, watchThread } from ${path("store.ts")};
export { t3 } from ${path("lib/t3.ts")};
export { createCharacter } from ${path("lib/character.ts")};`,
);
const { useApp, watchThread, t3, createCharacter } = env.mod as any;
after(() => env.close());

type Receive = (it: unknown) => void;
let send: Receive;
const word = (text: string) =>
  send({ kind: "event", event: { type: "turn-item.updated", payload: { id: "reply", threadId: "dev", text } } });

test("words that waited in a room never land over the ones its chat already shows", async () => {
  t3.stream = (_: string, __: unknown, receive: Receive) => {
    send = receive;
    return { cancel() {}, done: new Promise(() => {}), live: () => true };
  };
  const leaveRoom = watchThread("dev", false);
  word("an old");
  leaveRoom();
  const leaveChat = watchThread("dev");
  word("an old word and the last one");
  await new Promise((resolve) => setTimeout(resolve, 400));
  assert.equal(useApp.getState().threadData.dev.items.reply.text, "an old word and the last one");
  leaveChat();
});

test("a face whose page only steps it keeps breathing and looks at the pointer", () => {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.getBoundingClientRect = () => ({ left: 0, top: 0, width: 64, height: 64 }) as DOMRect;
  const face = createCharacter(svg, { shape: "ball", state: "idle", fill: "#3fa7d6", size: 64, drawsSway: true });
  const look = (x: number) => {
    face.setGazeTarget({ x, y: 32 });
    const bodies = new Set<string | null>();
    for (let i = 0; i < 90; i++) {
      face.measure();
      face.step(1 / 60);
      bodies.add(face.parts().body.getAttribute("d"));
    }
    return { bodies: bodies.size, eyes: face.parts().eyes[0].getAttribute("d") };
  };
  look(32);
  const left = look(-200);
  const right = look(260);
  assert.ok(left.bodies > 20, `the body moved through ${left.bodies} shapes`);
  assert.notEqual(left.eyes, right.eyes);
});
