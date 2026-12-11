// The `dictation` fixture scenario (board "40 · Dictation"): T3 0.1.16's speech models through the real gateway's /t3 proxy.
// A download moves and is checked, a stopped one keeps what it had for Continue, a failure says why, and choosing or
// deleting a model changes what T3 says is in use. The gateway's own /api/voice/disk says how much room is free.
import assert from "node:assert/strict";
import { test } from "node:test";
import { createFixture } from "./fixture.mts";

type Json = any;
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

test(
  "dictation scenario: list, download, stop and continue, fail, select and remove, through the gateway",
  { timeout: 60000 },
  async () => {
    const fixture = await createFixture({ scenario: "dictation" });
    const headers = { origin: fixture.url, "content-type": "application/json", "x-t3-orchestration-protocol": "2" };
    const voice = async (path: string, body?: unknown) => {
      const res = await fetch(`${fixture.url}/t3/api/voice${path}`, {
        method: body === undefined ? "GET" : "POST",
        headers,
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      return { status: res.status, body: (await res.json()) as Json };
    };
    const control = (path: string, body: unknown) =>
      fetch(`http://127.0.0.1:${fixture.t3Port}/fixture/voice/${path}`, { method: "POST", body: JSON.stringify(body) });
    const one = async (id: string) =>
      (await voice("/models?benchmarks=1")).body.models.find((model: Json) => model.id === id);
    try {
      const disk = (await (await fetch(`${fixture.url}/api/voice/disk`, { headers })).json()) as Json;
      assert.equal(typeof disk.free, "number");
      assert.ok(disk.free > 0);

      const status = await voice("/status");
      assert.equal(status.body.state, "missing-model", "nothing is downloaded at first");
      const { models } = (await voice("/models?benchmarks=1")).body;
      assert.ok(models.length >= 10);
      assert.ok(models.every((model: Json) => model.state === "downloadable"));
      assert.equal(models[0].benchmark.accuracy.pt.grade, "A-");

      // A download runs until it is installed; meanwhile the bytes grow.
      const done = voice("/models/download", { modelId: "whisper-small" });
      await wait(250);
      const running = await one("whisper-small");
      assert.equal(running.state, "downloading");
      assert.ok(running.downloaded > 0);
      assert.equal((await done).status, 200);
      assert.equal((await one("whisper-small")).state, "installed");

      // Stopped halfway, it keeps what it had, and Continue goes on from there.
      await control("speed", { perSecond: 100_000_000 });
      const stopped = voice("/models/download", { modelId: "whisper-large-v3" });
      await wait(450);
      assert.equal((await voice("/models/cancel", { modelId: "whisper-large-v3" })).status, 200);
      assert.deepEqual((await stopped).body, { cancelled: true });
      const kept = await one("whisper-large-v3");
      assert.equal(kept.state, "downloadable");
      assert.ok(kept.downloaded > 0, "the partial file stays");

      // A failure says why: the disk ran out.
      await control("next", { fail: "no-space" });
      const failed = await voice("/models/download", { modelId: "voxtral-mini-3b" });
      assert.equal(failed.status, 507);
      assert.equal(failed.body.reason, "insufficient_disk_space");

      // Choosing makes it the one in use; deleting frees it.
      assert.equal((await voice("/models/select", { modelId: "whisper-small" })).status, 200);
      assert.equal((await voice("/status")).body.modelId, "whisper-small");
      assert.equal((await voice("/models/remove", { modelId: "whisper-small" })).status, 200);
      assert.equal((await voice("/status")).body.state, "missing-model");

      // T3 off: the routes answer 503, and the board's preset puts every state back.
      await control("down", { down: true });
      assert.equal((await voice("/status")).status, 503);
      await control("preset", { name: "board" });
      assert.equal((await voice("/status")).body.modelId, "parakeet-ultra");
      assert.equal((await one("whisper-large-v3")).state, "downloading");
    } finally {
      await fixture.close();
    }
  },
);
