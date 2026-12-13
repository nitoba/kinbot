// The `hold-links-location` scenario (#301, #302, #303) against the real gateway and the fake T3: the link-preview route never
// fetches a private address (the gateway's own included), turning previews off stops it, the switch takes only true or false,
// and every state of the location card and the held approvals has its chat.
import assert from "node:assert/strict";
import { test } from "node:test";
import { readLocationAnswerId } from "../shared/location-answer.mts";
import { T3Client } from "../server/t3rpc.mts";
import { createFixture } from "./fixture.mts";

type Json = any;

test(
  "the gateway's link-preview route refuses private addresses, and stops when previews are off",
  { timeout: 60000 },
  async () => {
    const fixture = await createFixture({ scenario: "hold-links-location" });
    try {
      const own = new URL(fixture.url);
      for (const link of [
        `${fixture.url}/api/settings`, // the gateway itself
        `http://127.0.0.1:${own.port}/`,
        "http://localhost/",
        "http://169.254.169.254/latest/meta-data/",
        "http://[::ffff:127.0.0.1]/",
        "http://10.0.0.1/",
        "http://192.168.1.1/",
        "http://metadata.google.internal/",
        "file:///etc/passwd",
      ]) {
        const card = await fixture.request(`/api/link-preview?url=${encodeURIComponent(link)}`);
        assert.equal(card.status, 404, link);
        const picture = await fixture.request(`/api/link-preview/image?url=${encodeURIComponent(link)}`);
        assert.equal(picture.status, 404, link);
      }
      assert.equal((await fixture.request("/api/settings", "PUT", { linkPreviews: "no" })).status, 400);
      assert.equal((await fixture.request("/api/settings", "PUT", { linkPreviews: false })).status, 200);
      const off = await fixture.request(`/api/link-preview?url=${encodeURIComponent("https://example.com/")}`);
      assert.equal(off.status, 404);
      assert.match(JSON.stringify(off.body), /off/i);
      assert.equal((await fixture.request("/api/settings")).body.linkPreviews, false);
    } finally {
      await fixture.close();
    }
  },
);

test(
  "each state has its chat: held approvals, links, the location card asked, sent, declined and closed",
  { timeout: 60000 },
  async () => {
    const fixture = await createFixture({ scenario: "hold-links-location" });
    const rpc = new T3Client({ baseUrl: fixture.url + "/t3", token: "fixture-only" });
    try {
      await rpc.connect();
      const items = async (threadId: string) =>
        ((await rpc.call("orchestration.getThreadProjection", { threadId })) as Json).turnItems as Json[];
      const approval = async (threadId: string) =>
        (await items(threadId)).find((item) => item.type === "approval_request");
      assert.match((await approval("thread-hll-bill")).prompt, /R\$ 184,20/);
      assert.equal((await approval("thread-hll-push")).prompt, "git push --force origin main");
      const asks = async (threadId: string) =>
        (await items(threadId)).filter((item) => String(item.toolName).endsWith("location_ask"));
      const answers = async (threadId: string) =>
        (await items(threadId)).flatMap((item) => {
          const answer = item.type === "user_message" ? readLocationAnswerId(item.messageId) : null;
          return answer ? [answer.choice] : [];
        });
      assert.equal((await asks("thread-hll-trip")).length, 1);
      assert.deepEqual(await answers("thread-hll-trip"), []);
      assert.deepEqual(await answers("thread-hll-sent"), ["approximate"]);
      assert.deepEqual(await answers("thread-hll-declined"), ["no"]);
      assert.deepEqual(await answers("thread-hll-moved"), []);
      const trip = (await items("thread-hll-trip")).find((item) => item.type === "assistant_message");
      assert.match(trip.text, /https:\/\/www\.paraty\.rj\.gov\.br\//);
      assert.match(trip.text, /\(24\) 3371-1897/);
    } finally {
      rpc.close();
      await fixture.close();
    }
  },
);
