// fork: T3's browser stream through the real gateway and the fake T3 (#119): a Bot's own tab streams read-only with the
// quality capped for its use and the page's inputs dropped, the control route is the only one that can operate, another
// thread or a closed tab is refused with the codes the page maps to a state, and the stream's HTTP routes are scoped the
// same way. The fake stream paces frames as T3 does (an empty probe first, nothing more until every message is acked).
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

type Stream = {
  socket: any;
  json: Json[];
  binary: number[];
  closed: Promise<{ code: number }>;
  send: (message: Json) => void;
};
const connect = (fixture: { url: string }, path: string, { acks = true } = {}): Promise<Stream> =>
  new Promise((resolve, reject) => {
    const socket = new WebSocket(fixture.url.replace("http", "ws") + path);
    const stream: Stream = {
      socket,
      json: [],
      binary: [],
      closed: new Promise((done) => socket.on("close", (code: number) => done({ code }))),
      send: (message) => socket.send(JSON.stringify(message)),
    };
    socket.on("message", (data: Buffer, isBinary: boolean) => {
      if (isBinary) {
        stream.binary.push(data.length);
        if (acks) socket.send(JSON.stringify({ type: "ack" }));
      } else stream.json.push(JSON.parse(data.toString()));
    });
    socket.on("open", () => resolve(stream));
    socket.on("error", reject);
  });
const logOf = async (fixture: { t3Port?: number }) =>
  (await (await fetch(`http://127.0.0.1:${fixture.t3Port}/fixture/browser`)).json()) as Json;

test(
  "a Bot's tab streams read-only through the gateway, capped, with its inputs dropped; the control route operates",
  { timeout: 60000 },
  async () => {
    const fixture = await createFixture({ scenario: "browser" });
    try {
      // A thumbnail asks for too much and for interactive: the gateway gives T3 less, and read-only.
      const view = await connect(
        fixture,
        "/t3/api/preview-stream/ws?threadId=thread-alpha&tabId=tab-1&use=thumb&quality=100&maxWidth=1600&maxHeight=1000&interactive=true",
      );
      await until(
        () => view.json.some((message) => message.type === "control") && view.binary.length >= 2,
        "a control message and the first picture",
      );
      assert.deepEqual(
        view.json.find((message) => message.type === "viewport"),
        { type: "viewport", width: 1280, height: 800 },
      );
      const control = view.json.find((message) => message.type === "control");
      assert.deepEqual(
        [control.canOperate, control.controller],
        [false, "agent"],
        "a view can't operate, and the Bot has the tab",
      );
      assert.equal(view.binary[0], 0, "T3 times the link with an empty message first");
      assert.ok(view.binary[1]! > 1000, "then the picture (a PNG here)");
      view.send({ type: "takeControl" });
      view.send({ type: "text", text: "never typed" });
      view.send({ type: "pause" });
      await wait(300);
      const first = (await logOf(fixture)).log;
      const open = first.find((entry: Json) => entry.event === "open");
      assert.deepEqual(
        [open.query.interactive, open.query.quality, open.query.maxWidth, open.query.maxHeight],
        ["false", "40", "480", "300"],
      );
      assert.deepEqual(
        first.filter((entry: Json) => entry.event === "message").map((entry: Json) => entry.type),
        ["pause"],
        "only the pause got through",
      );
      view.socket.close();

      // The control route is the only one with interactive=true, and takeControl works on it.
      const operate = await connect(
        fixture,
        "/t3/api/preview-stream/control/ws?threadId=thread-alpha&tabId=tab-1&interactive=false&quality=100",
      );
      await until(() => operate.json.some((message) => message.type === "control"), "control");
      assert.equal(operate.json.find((message) => message.type === "control").canOperate, true);
      operate.send({ type: "takeControl" });
      await until(
        () => operate.json.some((message) => message.type === "control" && message.controller === "you"),
        "control for you",
      );
      operate.send({ type: "text", text: "typed by a person" });
      await wait(200);
      const second = (await logOf(fixture)).log;
      const controlOpen = second.filter((entry: Json) => entry.event === "open").at(-1);
      assert.deepEqual([controlOpen.query.interactive, controlOpen.query.quality], ["true", "80"]);
      assert.deepEqual(
        second.filter((entry: Json) => entry.event === "message").at(-1),
        { event: "message", id: controlOpen.id, type: "text", length: 17 },
        "the log keeps a count, not the text",
      );
      operate.socket.close();
    } finally {
      await fixture.close();
    }
  },
);

test(
  "the Bot's cursor: T3 moves it, waits, then clicks; and a picture waits for the previous one's ack",
  { timeout: 60000 },
  async () => {
    const fixture = await createFixture({ scenario: "browser" });
    try {
      const slow = await connect(fixture, "/t3/api/preview-stream/ws?threadId=thread-alpha&tabId=tab-1", {
        acks: false,
      });
      await until(() => slow.json.filter((message) => message.type === "pointer").length >= 2, "a move and a click");
      const [move, click] = slow.json.filter((message) => message.type === "pointer");
      assert.deepEqual([move.phase, click.phase, click.sequence > move.sequence], ["move", "click", true]);
      assert.deepEqual([click.x, click.y], [1204, 329]);
      await wait(900);
      assert.equal(slow.binary.length, 2, "nothing follows the probe and the picture until they are acked");
      slow.socket.send(JSON.stringify({ type: "ack" }));
      slow.socket.send(JSON.stringify({ type: "ack" }));
      await until(() => slow.binary.length >= 4, "the next picture after both acks");
      slow.socket.close();
    } finally {
      await fixture.close();
    }
  },
);

test(
  "another thread is refused (4403), a tab it does not have is gone (4404); the stream's downloads are scoped the same",
  { timeout: 60000 },
  async () => {
    const fixture = await createFixture({ scenario: "browser" });
    try {
      const stranger = await connect(fixture, "/t3/api/preview-stream/ws?threadId=thread-not-a-bot&tabId=tab-1");
      assert.equal((await stranger.closed).code, 4403);
      const gone = await connect(fixture, "/t3/api/preview-stream/ws?threadId=thread-alpha&tabId=tab-404");
      assert.equal((await gone.closed).code, 4404);
      const beta = await connect(fixture, "/t3/api/preview-stream/ws?threadId=thread-beta&tabId=tab-1");
      assert.equal((await beta.closed).code, 4404, "a Bot's own thread, but not its tab");
      assert.equal(
        (await logOf(fixture)).log.filter((entry: Json) => entry.event === "open").length,
        0,
        "T3 was never asked",
      );

      const download = await fetch(
        `${fixture.url}/t3/api/preview-stream/download?threadId=thread-alpha&tabId=tab-1&id=d1`,
      );
      assert.equal(download.status, 200);
      assert.match(await download.text(), /^%PDF/);
      assert.equal(
        (await fetch(`${fixture.url}/t3/api/preview-stream/download?threadId=thread-not-a-bot&tabId=tab-1&id=d1`))
          .status,
        403,
      );
      assert.equal(
        (await fetch(`${fixture.url}/t3/api/preview-stream/download?threadId=thread-alpha&tabId=tab-404&id=d1`)).status,
        404,
      );
      assert.equal(
        (await fetch(`${fixture.url}/t3/api/preview-stream/other?threadId=thread-alpha&tabId=tab-1`)).status,
        404,
        "only the stream's own routes pass",
      );
    } finally {
      await fixture.close();
    }
  },
);

test(
  "only the stream's two HTTP routes exist, an upload needs a control stream that says you, and a closed stream gives control up",
  { timeout: 60000 },
  async () => {
    const fixture = await createFixture({ scenario: "browser" });
    try {
      const route = "threadId=thread-alpha&tabId=tab-1";
      for (const path of [
        "//api/preview-stream/download",
        "/api//preview-stream/download",
        "/api/preview-stream/download/",
        "/api/preview%2Dstream/download",
        "/api/Preview-Stream/download",
        "/api/preview-stream/ws",
      ]) {
        assert.equal((await fetch(`${fixture.url}/t3${path}?${route}&id=d1`)).status, 404, path);
      }
      const upload = () =>
        fetch(`${fixture.url}/t3/api/preview-stream/upload?${route}&chooser=c1`, {
          method: "POST",
          body: new FormData(),
        });
      assert.equal((await upload()).status, 403, "no one holds control");
      const view = await connect(fixture, `/t3/api/preview-stream/ws?${route}`);
      await until(() => view.json.some((message) => message.type === "control"), "a view");
      assert.equal((await upload()).status, 403, "a view never holds it");
      const operate = await connect(fixture, `/t3/api/preview-stream/control/ws?${route}`);
      await until(() => operate.json.some((message) => message.type === "control"), "control stream");
      assert.equal((await upload()).status, 403, "connected, but not holding it yet");
      operate.send({ type: "takeControl" });
      await until(() => operate.json.some((message) => message.controller === "you"), "control for you");
      assert.equal((await upload()).status, 200);
      operate.socket.close();
      await operate.closed;
      await wait(100);
      assert.equal((await upload()).status, 403, "the control stream is gone, and so is the right to upload");
      view.socket.close();
    } finally {
      await fixture.close();
    }
  },
);

test(
  "Kinbot's clear is two steps with a token; the raw RPC is refused; the shared profile needs its name",
  { timeout: 60000 },
  async () => {
    const fixture = await createFixture({ scenario: "browser" });
    try {
      const post = (body: Json) => fixture.request("/api/preview/clear-profile", "POST", body);
      const prepared = await post({ step: "prepare", threadId: "thread-alpha", tabId: "tab-1" });
      assert.deepEqual([prepared.status, prepared.body.profileId, prepared.body.shared], [200, "default", true]);
      assert.equal(
        (await post({ step: "confirm", threadId: "thread-alpha", tabId: "tab-1", token: prepared.body.token })).status,
        400,
        "the name wasn't typed",
      );
      assert.deepEqual((await logOf(fixture)).cleared, [], "nothing was cleared");
      const again = await post({ step: "prepare", threadId: "thread-alpha", tabId: "tab-1" });
      const done = await post({
        step: "confirm",
        threadId: "thread-alpha",
        tabId: "tab-1",
        token: again.body.token,
        typed: "default",
      });
      assert.equal(done.status, 200);
      assert.deepEqual((await logOf(fixture)).cleared, ["default"]);
      assert.equal((await post({ step: "prepare", threadId: "thread-not-a-bot", tabId: "tab-1" })).status, 403);
      // The raw RPC, as the page's socket would send it, never reaches T3.
      const raw = new WebSocket(fixture.url.replace("http", "ws") + "/t3/ws");
      const answer = await new Promise<Json>((resolve, reject) => {
        raw.on("open", () =>
          raw.send(
            JSON.stringify({
              _tag: "Request",
              id: "1",
              tag: "preview.clearProfile",
              payload: { profileId: "default" },
            }),
          ),
        );
        raw.on("message", (data: Buffer) => {
          const message = JSON.parse(data.toString());
          if (message.requestId === "1") resolve(message);
        });
        raw.on("error", reject);
      });
      assert.equal(answer.exit["_tag"], "Failure");
      raw.close();
      assert.deepEqual((await logOf(fixture)).cleared, ["default"], "still only the confirmed one");
    } finally {
      await fixture.close();
    }
  },
);
