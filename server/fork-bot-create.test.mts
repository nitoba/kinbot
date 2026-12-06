// fork: a bot create whose answer was lost is retried with the same requestId, and the gateway makes one bot.
import assert from "node:assert/strict";
import { test } from "node:test";
import { createBotOnce } from "./fork-bot-create.mts";

type FakeBot = { slug: string; name: string; mainThreadId: string | null };

function gateway() {
  const bots = new Map<string, FakeBot>();
  const inputs: Record<string, unknown>[] = [];
  let clock = 0;
  let failing = false;
  const create = async (input: Record<string, unknown>) => {
    inputs.push(input);
    await new Promise((resolve) => setTimeout(resolve, 1));
    if (failing) {
      failing = false;
      throw Object.assign(new Error("Unreadable settings"), { status: 500 });
    }
    const base = String(input.name).toLowerCase();
    let slug = base;
    for (let n = 2; bots.has(slug); n++) slug = `${base}-${n}`;
    const bot = { slug, name: String(input.name), mainThreadId: null };
    bots.set(slug, bot);
    return bot;
  };
  const getBot = async (slug: string) => bots.get(slug) ?? null;
  const once = createBotOnce<FakeBot>({ create, getBot, ttlMs: 1_000, now: () => clock });
  return {
    bots,
    inputs,
    once,
    tick: (ms: number) => (clock += ms),
    failNext: () => (failing = true),
  };
}

test("two creates with the same requestId make one bot and get the same answer", async () => {
  const { bots, inputs, once } = gateway();
  const first = await once({ name: "Casa", requestId: "form-1" });
  const again = await once({ name: "Casa", requestId: "form-1" });
  assert.equal(bots.size, 1);
  assert.deepEqual(again, first);
  assert.ok(!("requestId" in inputs[0]), "the key is not part of the bot");
});

test("the same requestId sent twice at once still makes one bot", async () => {
  const { bots, once } = gateway();
  const [a, b] = await Promise.all([
    once({ name: "Casa", requestId: "form-1" }),
    once({ name: "Casa", requestId: "form-1" }),
  ]);
  assert.equal(bots.size, 1);
  assert.equal(a.slug, b.slug);
});

test("the answer to a repeat is the bot as it is now", async () => {
  const { bots, once } = gateway();
  const first = await once({ name: "Casa", requestId: "form-1" });
  bots.set(first.slug, { ...first, mainThreadId: "t-1" });
  assert.equal((await once({ name: "Casa", requestId: "form-1" })).mainThreadId, "t-1");
});

test("another requestId, or none, makes another bot", async () => {
  const { bots, once } = gateway();
  await once({ name: "Casa", requestId: "form-1" });
  assert.equal((await once({ name: "Casa", requestId: "form-2" })).slug, "casa-2");
  assert.equal((await once({ name: "Casa" })).slug, "casa-3");
  assert.equal(bots.size, 3);
});

test("an expired requestId is a new create", async () => {
  const { bots, once, tick } = gateway();
  await once({ name: "Casa", requestId: "form-1" });
  tick(1_001);
  assert.equal((await once({ name: "Casa", requestId: "form-1" })).slug, "casa-2");
  assert.equal(bots.size, 2);
});

test("a create that failed, or whose bot is gone, is made again under the same requestId", async () => {
  const { bots, once, failNext } = gateway();
  failNext();
  await assert.rejects(once({ name: "Casa", requestId: "form-1" }), /Unreadable settings/);
  assert.equal((await once({ name: "Casa", requestId: "form-1" })).slug, "casa");
  bots.clear();
  assert.equal((await once({ name: "Casa", requestId: "form-1" })).slug, "casa");
  assert.equal(bots.size, 1);
});

test("a requestId that isn't a short id is refused before anything is made", async () => {
  const { bots, once } = gateway();
  await assert.rejects(
    once({ name: "Casa", requestId: 42 }),
    (error: Error & { status?: number }) => error.status === 400,
  );
  await assert.rejects(
    once({ name: "Casa", requestId: "x".repeat(200) }),
    (error: Error & { status?: number }) => error.status === 400,
  );
  assert.equal(bots.size, 0);
});
