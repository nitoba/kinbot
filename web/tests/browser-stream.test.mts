// T3's browser stream as the page reads it (#119): each JSON message, and what they add up to. The contract is T3's
// serverBrowserStream.ts; the protocol moves fast, so anything this page does not know is ignored, never an error.
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  checks,
  initialStream,
  parseStreamMessage,
  reduceStream,
  retryDelay,
  type StreamAction,
  type StreamState,
} from "../src/lib/kinbot/browserStream.ts";

const message = (value: unknown): StreamAction => {
  const parsed = parseStreamMessage(JSON.stringify(value));
  assert.ok(parsed, `${JSON.stringify(value)} is a message`);
  return { kind: "message", message: parsed };
};
const run = (...actions: StreamAction[]): StreamState => actions.reduce(reduceStream, initialStream);
const closed = (code: number, reason = ""): StreamAction => ({ kind: "closed", code, reason, online: true });

test("the messages T3 sends are read, and what it adds that this page does not know is ignored", () => {
  assert.deepEqual(parseStreamMessage('{"type":"viewport","width":1280,"height":800}'), {
    type: "viewport",
    width: 1280,
    height: 800,
  });
  assert.deepEqual(
    parseStreamMessage('{"type":"control","canOperate":true,"controller":"you","generation":2,"dialog":null}'),
    { type: "control", canOperate: true, controller: "you", generation: 2, dialog: null },
  );
  assert.deepEqual(parseStreamMessage('{"type":"pointer","phase":"click","x":10,"y":20,"sequence":3}'), {
    type: "pointer",
    phase: "click",
    x: 10,
    y: 20,
    sequence: 3,
  });
  assert.equal(parseStreamMessage('{"type":"somethingNew","x":1}'), null);
  assert.equal(parseStreamMessage("not json"), null);
  assert.equal(parseStreamMessage('{"type":"viewport","width":0,"height":800}'), null);
  assert.equal(parseStreamMessage('{"type":"control","canOperate":"yes","controller":"you"}'), null);
  assert.equal(parseStreamMessage('{"type":"control","canOperate":true,"controller":"somebody"}'), null);
  assert.equal(parseStreamMessage('{"type":"pointer","phase":"drag","x":1,"y":1,"sequence":1}'), null);
});

test("a control message carries the page's dialog; a dialog of an unknown shape is no control message at all", () => {
  const control = parseStreamMessage(
    '{"type":"control","canOperate":true,"controller":"agent","generation":1,"dialog":{"type":"confirm","message":"Sure?","defaultValue":""}}',
  );
  assert.deepEqual(control && control.type === "control" && control.dialog, {
    type: "confirm",
    message: "Sure?",
    defaultValue: "",
  });
  assert.equal(
    parseStreamMessage('{"type":"control","canOperate":true,"controller":"agent","dialog":{"type":"confirm"}}'),
    null,
  );
});

test("the Bot's cursor: a move sets the point, a click sets the ring, and a later move keeps the last click", () => {
  const state = run(
    message({ type: "pointer", phase: "move", x: 5, y: 6, sequence: 1 }),
    message({ type: "pointer", phase: "click", x: 5, y: 6, sequence: 2 }),
    message({ type: "pointer", phase: "move", x: 9, y: 9, sequence: 3 }),
  );
  assert.deepEqual(state.pointer, { x: 9, y: 9, sequence: 3, click: 2 });
});

test("connecting turns live with the first picture, and a stream that drops after one keeps it and reconnects", () => {
  assert.equal(run().link, "connecting");
  const live = run({ kind: "frame", at: 1 });
  assert.equal(live.link, "live");
  const dropped = reduceStream(live, closed(1012));
  assert.equal(dropped.link, "reconnecting");
  assert.equal(dropped.frames, 1);
  assert.equal(dropped.control, null);
  assert.equal(reduceStream(dropped, { kind: "frame", at: 2 }).link, "live");
});

test("a stream that never showed a picture gives up after three tries and says what it checked", () => {
  let state = run();
  state = reduceStream(state, closed(1006));
  assert.deepEqual([state.link, state.failures], ["connecting", 1]);
  state = reduceStream(state, closed(1006));
  assert.equal(state.link, "connecting");
  state = reduceStream(state, { kind: "closed", code: 1006, reason: "", online: false });
  assert.deepEqual([state.link, state.checked], ["failed", { network: false }]);
  assert.deepEqual(
    checks({ network: true, t3: true }).map((check) => [check.label, check.ok]),
    [
      ["your connection", true],
      ["Kinbot's engine", true],
      ["the browser", false],
    ],
  );
});

test("the close codes of T3 and the gateway: the tab closed, refused, the host needs setup, unavailable", () => {
  assert.equal(reduceStream(run({ kind: "frame", at: 1 }), closed(4404)).link, "gone");
  const refused = reduceStream(initialStream, closed(4403, "That thread isn't one of your Bots'."));
  assert.deepEqual([refused.link, refused.reason], ["failed", "That thread isn't one of your Bots'."]);
  const setup = reduceStream(initialStream, closed(4503, '{"need":"libraries","command":"sudo npx t3 browser setup"}'));
  assert.deepEqual(
    [setup.link, setup.setup],
    ["unavailable", { need: "libraries", command: "sudo npx t3 browser setup" }],
  );
  assert.deepEqual(reduceStream(initialStream, closed(4503, "garbage")).setup, {
    need: "sandbox",
    command: "sudo npx t3 browser setup",
  });
  const unavailable = run(
    message({ type: "unavailable", message: "Kinbot's engine isn’t running on this computer." }),
    closed(1011),
  );
  assert.deepEqual(
    [unavailable.link, unavailable.reason],
    ["unavailable", "Kinbot's engine isn’t running on this computer."],
  );
});

test("a file picker, a select menu and a download are kept until the page withdraws them", () => {
  let state = run(
    message({ type: "fileChooser", id: "c1", multiple: false, accept: ".pdf" }),
    message({
      type: "selectMenu",
      id: "m1",
      options: [{ label: "A", disabled: false }],
      selectedIndex: 0,
      x: 1,
      y: 2,
      width: 3,
      height: 4,
    }),
    message({ type: "download", id: "d1", fileName: "a.pdf", sizeBytes: 9 }),
  );
  assert.equal(state.chooser?.id, "c1");
  assert.equal(state.menu?.options.length, 1);
  assert.equal(state.download?.fileName, "a.pdf");
  state = reduceStream(state, message({ type: "fileChooserClosed", id: "other" }));
  assert.equal(state.chooser?.id, "c1");
  state = reduceStream(
    reduceStream(state, message({ type: "fileChooserClosed", id: "c1" })),
    message({ type: "selectMenuClosed", id: "m1" }),
  );
  assert.deepEqual([state.chooser, state.menu], [null, null]);
  // A dropped connection withdraws both: their answers only reach the session that offered them.
  const again = reduceStream(run(message({ type: "fileChooser", id: "c1", multiple: true, accept: "" })), closed(1006));
  assert.equal(again.chooser, null);
});

test("retries start at half a second and never wait more than ten", () => {
  assert.deepEqual([1, 2, 3, 4, 5, 6, 7, 8].map(retryDelay), [500, 1000, 2000, 4000, 8000, 10000, 10000, 10000]);
});
