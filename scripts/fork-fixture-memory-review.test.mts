// fork (#66): reviewing what a bot remembers, end to end against the real gateway (inside the fixture's sandbox) and its fake T3: the
// ledger the page reads, the bot's `memory_remember` over /mcp/bot judged by the turns T3 recorded (not by what the bot says), the
// settings, and that a line the person wrote is put back when the bot's file loses it. The machine is the fixture's.
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { tokenForBot } from "../server/bot-token.mts";
import { createFixture } from "./fixture.mts";

type Json = any;
const skip = process.platform === "darwin" && "the sandbox's paths differ on macOS";

async function remember(url: string, token: string, args: Json) {
  const response = await fetch(`${url}/mcp/bot`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${token}`,
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name: "memory_remember", arguments: args },
    }),
  });
  assert.equal(response.status, 200);
  const answer = (await response.json()) as Json;
  const text = answer.result?.content?.[0]?.text ?? JSON.stringify(answer.error ?? {});
  return { error: Boolean(answer.result?.isError || answer.error), text, json: () => JSON.parse(text) };
}

test(
  "the page reads the ledger; a bot's save is judged by T3's record of its turns, and what the person wrote is put back",
  { skip, timeout: 120000 },
  async () => {
    const fixture = await createFixture({ scenario: "memory-review" });
    try {
      const review = (await fixture.request("/api/bots/alpha/memory/review")).body;
      assert.equal(review.settings.mode, "auto");
      assert.equal(review.stats.remembered, 24);
      assert.equal(review.stats.writtenByYou, 2);
      assert.equal(review.stats.pending, 1);
      const waiting = review.entries.find((entry: Json) => entry.status === "pending");
      assert.equal(waiting.source.kind, "outside");
      assert.equal(waiting.source.label, "hetzner.com");

      const token = tokenForBot("fixture-only", "alpha");
      // Alpha's "Compare VPS providers" chat is working and has searched the web: the bot saying "from the chat" changes nothing.
      const claim = await remember(fixture.url, token, { text: "Prefers tea.", source: "chat" });
      assert.equal(claim.error, true);
      assert.match(claim.text, /never said by you/u);
      const saved = await remember(fixture.url, token, { text: "Prefers tea in the afternoon." });
      assert.equal(saved.error, false);
      assert.equal(saved.json().result, "pending", saved.text);
      const after = (await fixture.request("/api/bots/alpha/memory/review")).body;
      const entry = after.entries.find((candidate: Json) => candidate.text === "Prefers tea in the afternoon.");
      assert.equal(entry.status, "pending");
      assert.equal(entry.source.kind, "outside");
      assert.equal(entry.source.outside, "web");
      assert.equal(after.stats.remembered, 24, "nothing was saved without a yes");

      // The person says yes; it is in the bot's file, and still the bot's.
      const kept = await fixture.request(`/api/bots/alpha/memory/entries/${entry.id}/keep`, "POST", {});
      assert.equal(kept.status, 200);
      const file = path.join(fixture.root, "bots", "alpha", "memory", "MEMORY.md");
      assert.match(readFileSync(file, "utf8"), /^- Prefers tea in the afternoon\.$/mu);

      // "Off": the tool saves nothing.
      assert.equal((await fixture.request("/api/bots/alpha/memory/settings", "PUT", { mode: "off" })).status, 200);
      assert.equal((await remember(fixture.url, token, { text: "Prefers coffee." })).json().result, "off");
      await fixture.request("/api/bots/alpha/memory/settings", "PUT", { mode: "auto" });

      // A tidy-up that drops the person's lines: the gateway puts them back (the watcher, within a moment).
      writeFileSync(file, "# Alpha memory\n\n- Tidied: all merged.\n");
      let restored = "";
      for (let i = 0; i < 40 && !/Name is Nitoba\. <!-- yours -->/u.test(restored); i += 1) {
        await new Promise((resolve) => setTimeout(resolve, 250));
        restored = readFileSync(file, "utf8");
      }
      assert.match(restored, /^- Name is Nitoba\. <!-- yours -->$/mu);
      assert.match(restored, /^- Time zone is America\/São Paulo\. <!-- yours -->$/mu);
      // And the bot's own new line is judged like any save: outside content is in the queue, not in the file.
      assert.doesNotMatch(restored, /Tidied/u);
      assert.ok(
        (await fixture.request("/api/bots/alpha/memory/review")).body.entries.some(
          (candidate: Json) => candidate.text === "Tidied: all merged." && candidate.status === "pending",
        ),
      );
    } finally {
      await fixture.close();
    }
  },
);
