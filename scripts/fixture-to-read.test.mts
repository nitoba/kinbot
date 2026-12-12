// "To read" (#292) and whose name a chat carries (#293) through the real gateway over the fake T3: the seeded results
// are listed, reading them is kept across a restart of the gateway, and a name given by hand is remembered.
import assert from "node:assert/strict";
import { test } from "node:test";
import { createFixture } from "./fixture.mts";

type Json = any;

test(
  "the home scenario lists three results to read, and reading them is kept when the gateway starts again",
  { timeout: 90_000 },
  async () => {
    const fixture = await createFixture({ scenario: "home" });
    try {
      const listed = (await fixture.request("/api/to-read")).body.items as Json[];
      assert.deepEqual(listed.map((item) => item.title).toSorted(), [
        "Contas da semana",
        "Preço do monitor",
        "Resumo da manhã",
      ]);
      assert.ok(listed.every((item) => item.text && item.bot && item.threadId && !("readAt" in item && item.readAt)));
      assert.deepEqual(
        listed.map((item) => item.at),
        listed
          .map((item) => item.at)
          .toSorted()
          .toReversed(),
        "newest first",
      );

      const one = await fixture.request("/api/to-read/read", "POST", { ids: [listed[0].id] });
      assert.equal(one.status, 200);
      assert.equal(one.body.items.length, 2);
      assert.equal((await fixture.request("/api/to-read/read", "POST", {})).status, 400);

      await fixture.restart();
      assert.equal(
        ((await fixture.request("/api/to-read")).body.items as Json[]).length,
        2,
        "what was read stays read",
      );
      const rest = await fixture.request("/api/to-read/read", "POST", { all: true });
      assert.deepEqual(rest.body.items, []);
    } finally {
      await fixture.close();
    }
  },
);

test(
  "a name given by hand is remembered by the gateway, and a deleted chat is forgotten",
  { timeout: 90_000 },
  async () => {
    const fixture = await createFixture({ scenario: "home" });
    try {
      assert.deepEqual((await fixture.request("/api/chat-titles")).body.titles, {});
      const named = await fixture.request("/api/chat-titles", "POST", { threadId: "thread-chat-backups" });
      assert.deepEqual(named.body.titles, { "thread-chat-backups": "hand" });
      assert.equal((await fixture.request("/api/chat-titles", "POST", { threadId: "no good" })).status, 400);
      await fixture.restart();
      assert.deepEqual((await fixture.request("/api/chat-titles")).body.titles, { "thread-chat-backups": "hand" });
      const gone = await fixture.request("/api/chat-titles?thread=thread-chat-backups", "DELETE");
      assert.deepEqual(gone.body.titles, {});
    } finally {
      await fixture.close();
    }
  },
);
