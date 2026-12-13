// (#304) The reply voices through the real gateway: T3 0.1.16's local voices behind /t3 (list, download, stop, delete),
// speech that comes back as audio for a token, a voice that isn't downloaded refused, and the choice of voices saved in
// the gateway's settings, checked there.
import assert from "node:assert/strict";
import { test } from "node:test";
import { createFixture } from "./fixture.mts";

type Json = any;
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

test(
  "reply voices: list, speak, download and delete through the gateway; the choice is saved and checked",
  { timeout: 60000 },
  async () => {
    const fixture = await createFixture({ scenario: "dictation" });
    const headers = { origin: fixture.url, "content-type": "application/json", "x-t3-orchestration-protocol": "2" };
    const synthesis = async (path: string, body?: unknown) => {
      const res = await fetch(`${fixture.url}/t3/api/voice/synthesis${path}`, {
        method: body === undefined ? "GET" : "POST",
        headers,
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      return { status: res.status, body: (await res.json().catch(() => null)) as Json };
    };
    const control = (path: string, body: unknown) =>
      fetch(`http://127.0.0.1:${fixture.t3Port}/fixture/reply-voices/${path}`, {
        method: "POST",
        body: JSON.stringify(body),
      });
    const one = async (id: string) =>
      (await synthesis("/local/models")).body.models.find((model: Json) => model.id === id);
    try {
      const { body } = await synthesis("/local/models");
      assert.ok(body.models.length >= 4);
      assert.equal(
        (await one("kokoro-82m")).install.state,
        "installed",
        "the board's state: Kokoro is on the computer",
      );
      assert.equal((await one("pocket-tts-portuguese")).install.state, "downloading");
      assert.ok((await one("kokoro-82m")).voices.includes("pf_dora"));

      const spoken = await synthesis("/local/stream", {
        text: "Oi, meu nome é Dora.",
        model: "kokoro-82m",
        voice: "pf_dora",
        speed: 1,
        language: "pt",
      });
      assert.equal(spoken.status, 200);
      assert.equal(typeof spoken.body.token, "string");
      const audio = await fetch(
        `${fixture.url}/t3/api/voice/synthesis/audio?token=${encodeURIComponent(spoken.body.token)}`,
        { headers: { origin: fixture.url } },
      );
      assert.equal(audio.status, 200);
      assert.match(audio.headers.get("content-type") ?? "", /^audio\//);
      assert.ok((await audio.arrayBuffer()).byteLength > 1000, "the gateway streams the audio through");

      const missing = await synthesis("/local/stream", {
        text: "Olá.",
        model: "pocket-tts-portuguese",
        voice: "Anna",
        speed: 1,
        language: "pt",
      });
      assert.equal(missing.status, 422, "a voice that isn't downloaded can't speak");

      // The held download goes on and finishes; then a second one is stopped and keeps what it had.
      await control("speed", { perSecond: 400_000_000 });
      for (let tries = 0; (await one("pocket-tts-portuguese")).install.state !== "installed"; tries++) {
        assert.ok(tries < 50, "the download finished");
        await wait(100);
      }
      await control("speed", { perSecond: 20_000_000 });
      const started = synthesis("/local/models/download", { modelId: "pocket-tts-english" });
      await wait(450);
      assert.equal((await synthesis("/local/models/cancel", { modelId: "pocket-tts-english" })).status, 200);
      await started;
      const stopped = await one("pocket-tts-english");
      assert.equal(stopped.install.state, "downloadable");
      assert.ok(stopped.install.downloaded > 0, "what is on disk stays for Continue");

      assert.equal((await synthesis("/local/models/remove", { modelId: "kokoro-82m" })).status, 200);
      assert.equal((await one("kokoro-82m")).install.state, "downloadable");

      const settings = (patch: unknown) =>
        fetch(`${fixture.url}/api/settings`, { method: "PUT", headers, body: JSON.stringify(patch) });
      const saved = await settings({
        replyVoices: { voice: { model: "kokoro-82m", voice: "pf_dora" }, bots: { atlas: "browser" } },
      });
      assert.equal(saved.status, 200);
      assert.deepEqual(((await saved.json()) as Json).replyVoices, {
        voice: { model: "kokoro-82m", voice: "pf_dora" },
        bots: { atlas: "browser" },
      });
      const refused = await settings({ replyVoices: { voice: "loud", bots: {} } });
      assert.equal(refused.status, 400);
      const read = (await (await fetch(`${fixture.url}/api/settings`, { headers })).json()) as Json;
      assert.deepEqual(read.replyVoices.bots, { atlas: "browser" }, "a refused save changed nothing");

      await control("down", { down: true });
      assert.equal((await synthesis("/local/models")).status, 503);
    } finally {
      await fixture.close();
    }
  },
);
