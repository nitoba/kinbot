// A Bot's tab that T3 Code's desktop app draws in its own window (T3 doesn't say `headless`): while that window doesn't show
// it, T3 attaches the stream and sends no picture, so the page must not wait on "Connecting" forever (the view says so after
// 10 s, web/tests/browser-view.test.mts). Once T3 Code draws the tab again, the picture comes on the same stream.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { test } from "node:test";
import { createFixture } from "./fixture.mts";

const require = createRequire(new URL("../server/package.json", import.meta.url));
const { WebSocket } = require("ws");

type Json = any;
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const until = async (check: () => boolean, what: string, ms = 5000) => {
  for (let waited = 0; waited < ms && !check(); waited += 25) await wait(25);
  assert.ok(check(), `timed out: ${what}`);
};

test(
  "a tab in T3 Code's window: attached, no picture while off screen, then the picture on the same stream",
  { timeout: 60000 },
  async () => {
    const fixture = await createFixture({ scenario: "browser" });
    const drive = (op: Json) =>
      fetch(`http://127.0.0.1:${fixture.t3Port}/fixture/browser/state`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(op),
      });
    try {
      await drive({ op: "t3Window", on: true });
      const socket = new WebSocket(
        fixture.url.replace("http", "ws") + "/t3/api/preview-stream/ws?threadId=thread-alpha&tabId=tab-1",
      );
      const json: Json[] = [];
      const binary: number[] = [];
      socket.on("message", (data: Buffer, isBinary: boolean) => {
        if (!isBinary) return json.push(JSON.parse(data.toString()));
        binary.push(data.length);
        socket.send(JSON.stringify({ type: "ack" }));
      });
      await until(() => json.some((message) => message.type === "control"), "the stream attached");
      await wait(800);
      assert.equal(binary.length, 0, "no picture while T3 Code's window doesn't show the tab");
      await drive({ op: "t3Window", on: false });
      await until(() => binary.length >= 2, "the first picture once T3 Code draws the tab");
      assert.ok(binary[1]! > 1000);
      socket.close();
    } finally {
      await fixture.close();
    }
  },
);
