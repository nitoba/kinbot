// (#67) The `access` scenario against the real gateway: a password saved in the Vault and a token a bot printed come out of the
// gateway's chat socket as marks, the audit keeps marks too, Show gives the owner the value (and writes an audit row without it),
// and the Access view and the criteria answer from the gateway's own plan.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { test } from "node:test";
import { createFixture } from "./fixture.mts";
import { FIXTURE_ACCESS_PASSWORD, FIXTURE_ACCESS_TOKEN } from "./fixture-conversation.mts";

const require = createRequire(new URL("../server/", import.meta.url));
const { WebSocket } = require("ws");
type Json = any;
const TAG = "_tag";

/** One request over the gateway's chat socket, the way the page makes it; the raw text of the answer comes back. */
function ask(url: string, tag: string, payload: unknown): Promise<string> {
  const socket = new WebSocket(url.replace(/^http/, "ws") + "/t3/ws");
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => (socket.terminate(), reject(new Error("no answer"))), 15_000);
    socket.on("open", () => socket.send(JSON.stringify({ [TAG]: "Request", id: "1", tag, payload, headers: [] })));
    socket.on("message", (data: Buffer) => {
      const text = data.toString();
      if (!text.includes('"Exit"') || !text.includes('"requestId":"1"')) return;
      clearTimeout(timer);
      socket.close();
      resolve(text);
    });
    socket.on("error", reject);
  });
}

test(
  "a password and a token a bot printed reach the page as marks; Show gives the value back; the audit keeps marks",
  { timeout: 120_000 },
  async () => {
    const fixture = await createFixture({ scenario: "access" });
    try {
      // Under Node's permission model the Vault can't write (it forbids fsync): the password half runs under Bun's sandbox only.
      const vaultWrites = fixture.isolation !== "node-permissions";
      if (vaultWrites) {
        const saved = await fixture.request("/api/vault", "POST", {
          type: "login",
          title: "bank login",
          website: "https://bank.example.test",
          username: "sam",
          password: FIXTURE_ACCESS_PASSWORD,
        });
        assert.equal(saved.status, 200);
      }
      // The mask reads the Vault again after a change; the next frame is masked.
      const projection = await ask(fixture.url, "orchestration.getThreadProjection", { threadId: "thread-conv-prod" });
      assert.ok(projection.includes("Logged in with the password"), "the message is there");
      assert.ok(!projection.includes(FIXTURE_ACCESS_PASSWORD) || !vaultWrites, "the password never reaches the page");
      assert.ok(!projection.includes(FIXTURE_ACCESS_TOKEN), "the token shape never reaches the page");
      const marks = [...projection.matchAll(/⟦••••••••·([0-9a-f]{12})⟧/gu)].map((match) => match[1]!);
      assert.ok(marks.length >= (vaultWrites ? 2 : 1), `marks in the frame, found ${marks.length}`);

      // Show: the owner's own request returns the value for a mark; a made-up one is refused.
      const values: string[] = [];
      for (const id of new Set(marks)) {
        const shown = await fixture.request("/api/secrets/reveal", "POST", { id });
        if (shown.status === 200) values.push(shown.body.value);
      }
      if (vaultWrites) assert.ok(values.includes(FIXTURE_ACCESS_PASSWORD), "Show gives the Vault password back");
      assert.ok(
        values.some((value) => value.includes(FIXTURE_ACCESS_TOKEN)),
        "and the token (with its Bearer, which is what the mask took)",
      );
      assert.equal((await fixture.request("/api/secrets/reveal", "POST", { id: "0123456789ab" })).status, 404);
      assert.equal((await fixture.request("/api/secrets/reveal", "POST", { id: "nope" })).status, 400);

      // The audit has a row for each Show, with the id and never the value.
      const audit = (await fixture.request("/api/audit?limit=50")).body.entries as Json[];
      const reveals = audit.filter((entry) => entry.action === "secret.reveal");
      assert.ok(reveals.length >= (vaultWrites ? 2 : 1));
      const everything = JSON.stringify(audit);
      assert.ok(!everything.includes(FIXTURE_ACCESS_PASSWORD) && !everything.includes(FIXTURE_ACCESS_TOKEN));

      // The log doesn't have them either.
      assert.ok(!fixture.logs.includes(FIXTURE_ACCESS_PASSWORD) && !fixture.logs.includes(FIXTURE_ACCESS_TOKEN));
      // The password half, when the Vault could be written, is also in the criteria's count of what the mask knows.

      // The Access view comes from the gateway's plan; this fixture's gateway can't start a sandbox of its own, which it says.
      const access = (await fixture.request("/api/bots/alpha/access")).body;
      assert.equal(access.remote, false);
      assert.equal(access.slug, "alpha");
      assert.ok(["on", "off", "unavailable"].includes(access.isolation.state));
      assert.equal(access.folders[0].mode, "write");
      assert.deepEqual(access.vault, { logins: vaultWrites ? 1 : 0, tokens: 0 });
      assert.equal((await fixture.request("/api/bots/nobody/access")).status, 404);

      const criteria = (await fixture.request("/api/isolation/criteria")).body;
      assert.equal(criteria.total, 5);
      assert.equal(criteria.defaultOn, false);
      const byId = Object.fromEntries(criteria.criteria.map((entry: Json) => [entry.id, entry.state]));
      assert.equal(byId.gaps, "met");
      assert.equal(byId.masking, "met");
      assert.equal(byId.macos, "met", "macOS isolation exists now (#78)");
    } finally {
      await fixture.close();
    }
  },
);
