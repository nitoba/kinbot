// The channel between the profiles parent and its gateway (ipc.mts), on real child processes and
// on in-memory pipes. `bun test` and `node --test` both run it, so the same file proves both runtimes.
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { closeSync, openSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import { test, type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import {
  Channel,
  CHANNEL_ENV,
  CHANNEL_STDIO,
  MAX_LINE_CHARS,
  openChannelToParent,
  openParentChannel,
  withChannelEnv,
} from "./ipc.mts";

const here = path.dirname(fileURLToPath(import.meta.url));
const child = (...args: string[]) => path.join(here, ...args);

/** A child running ipc-child.mts, its channel, and everything it sent so far. */
async function start(t: TestContext, script = "ipc-child.mts") {
  const proc = spawn(process.execPath, [child(script)], { stdio: CHANNEL_STDIO, env: withChannelEnv(process.env) });
  t.after(() => void proc.kill("SIGKILL"));
  const channel = openParentChannel(proc);
  assert.ok(channel, "spawned with a channel pipe");
  const messages: any[] = [];
  const malformed: string[] = [];
  channel.on("message", (message) => messages.push(message));
  channel.on("malformed", (line) => malformed.push(line));
  const exited = once(proc, "exit") as Promise<[number | null, NodeJS.Signals | null]>;
  const next = async (match: (message: any) => boolean = () => true, ms = 10_000) => {
    const deadline = Date.now() + ms;
    for (;;) {
      const at = messages.findIndex(match);
      if (at !== -1) return messages.splice(at, 1)[0];
      if (Date.now() > deadline) throw new Error(`no matching message; got ${JSON.stringify(messages)}`);
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
  };
  await next((message) => message.type === "ready");
  return { proc, channel, messages, malformed, exited, next };
}

const disconnected = (channel: Channel) => (channel.connected ? once(channel, "disconnect") : Promise.resolve());

test("messages go both ways, with every JSON value kept", async (t) => {
  const { channel, next } = await start(t);
  const values = [{ a: [1, { b: null }], text: "olá, 世界 💡 \n line break" }, "plain", 0, null, [], true];
  for (const value of values) {
    assert.equal(channel.send({ type: "echo", value }), true);
    assert.deepEqual((await next()).value, value);
  }
  channel.disconnect();
});

test("messages arrive in the order they were sent, in both directions, across chunks", async (t) => {
  const { channel, next } = await start(t);
  channel.send({ type: "count", n: 400, pad: 3000 }); // well past one pipe read
  for (let n = 0; n < 400; n++) assert.equal((await next()).n, n);
  for (let n = 0; n < 300; n++) channel.send({ type: "echo", value: n });
  for (let n = 0; n < 300; n++) assert.equal((await next()).value, n);
  channel.disconnect();
});

test("disconnect() from the parent stops the child, and both sides report it", async (t) => {
  const { channel, exited } = await start(t);
  const closed = disconnected(channel);
  channel.disconnect();
  assert.equal(channel.connected, false);
  assert.equal(channel.send({ type: "echo", value: 1 }), false);
  const [[code, signal]] = await Promise.all([exited, closed]);
  assert.deepEqual([code, signal], [0, null]);
});

test("a message sent right before disconnect() still reaches the child", async (t) => {
  const { channel, exited } = await start(t);
  channel.send({ type: "exit", code: 5 });
  channel.disconnect();
  assert.deepEqual((await exited).slice(0, 2), [5, null]);
});

test("the child closing its side makes the parent disconnect and the child exit", async (t) => {
  const { channel, exited } = await start(t);
  const closed = disconnected(channel);
  channel.send({ type: "disconnect" });
  await closed;
  assert.equal(channel.connected, false);
  assert.deepEqual((await exited).slice(0, 2), [0, null]);
});

test("a child that exits ends the channel", async (t) => {
  const { channel, exited } = await start(t);
  const closed = disconnected(channel);
  channel.send({ type: "exit", code: 3 });
  assert.deepEqual((await exited).slice(0, 2), [3, null]);
  await closed;
  assert.equal(channel.connected, false);
  assert.equal(channel.send({ type: "echo", value: 1 }), false);
});

test("a child that crashes ends the channel", async (t) => {
  const { channel, exited } = await start(t);
  const closed = disconnected(channel);
  channel.send({ type: "crash" });
  // Windows has no signals: a killed process ends with 1.
  assert.deepEqual((await exited).slice(0, 2), process.platform === "win32" ? [1, null] : [null, "SIGKILL"]);
  await closed;
  assert.equal(channel.connected, false);
});

test("a child whose parent dies with no goodbye stops by itself", async (t) => {
  // The parent here is a process of its own, killed hard: nothing runs on its side to close the pipe.
  const parent = spawn(
    process.execPath,
    [
      "-e",
      `import { spawn } from "node:child_process";
       import { CHANNEL_STDIO, withChannelEnv } from ${JSON.stringify(new URL("./ipc.mts", import.meta.url).href)};
       const kid = spawn(process.execPath, [${JSON.stringify(child("ipc-child.mts"))}], { stdio: CHANNEL_STDIO, env: withChannelEnv(process.env) });
       console.log(kid.pid);
       setInterval(() => {}, 1000);`,
      "--input-type=module",
    ],
    { stdio: ["ignore", "pipe", "inherit"] },
  );
  t.after(() => void parent.kill("SIGKILL"));
  parent.stdout.setEncoding("utf8");
  const [chunk] = (await once(parent.stdout, "data")) as [string];
  const kid = Number(chunk.trim());
  assert.ok(kid > 0, `a child pid, got ${JSON.stringify(chunk)}`);
  const alive = () => {
    try {
      process.kill(kid, 0);
      return true;
    } catch {
      return false;
    }
  };
  t.after(() => {
    try {
      process.kill(kid, "SIGKILL");
    } catch {
      // gone, as it should be
    }
  });
  await new Promise((resolve) => setTimeout(resolve, 300)); // let the child open its end
  parent.kill("SIGKILL");
  await once(parent, "exit");
  for (let waited = 0; alive() && waited < 10_000; waited += 50)
    await new Promise((resolve) => setTimeout(resolve, 50));
  assert.equal(alive(), false, "the child outlived its parent");
});

test("a line that isn't JSON is reported and skipped, and the channel stays open", async (t) => {
  const { proc, channel, malformed, next } = await start(t);
  const socket = proc.stdio[3] as NodeJS.WritableStream;
  socket.write("{not json\n");
  assert.deepEqual((await next((m) => m.type === "malformed")).line, "{not json");
  channel.send({ type: "echo", value: "after" });
  assert.equal((await next()).value, "after");
  assert.deepEqual(malformed, []);
  channel.disconnect();
});

test("without a channel the child says so, and a descriptor that isn't a pipe is no channel", async () => {
  const bare = spawn(process.execPath, [child("ipc-child.mts")], { stdio: "ignore" });
  assert.equal((await once(bare, "exit"))[0], 7);
  assert.equal(openChannelToParent(99, { [CHANNEL_ENV]: "99" }), undefined);
  const file = openSync(path.join(tmpdir(), `ipc-${process.pid}`), "w");
  try {
    assert.equal(openChannelToParent(file, { [CHANNEL_ENV]: String(file) }), undefined);
  } finally {
    closeSync(file);
  }
  const noPipe = spawn(process.execPath, ["-e", ""], { stdio: "ignore" });
  assert.equal(openParentChannel(noPipe as ChildProcess), undefined);
  await once(noPipe, "exit");
});

test("a socket on fd 3 without the parent's marker is someone else's: no channel, nothing to stop for", async () => {
  // A launch that happens to hand down a socket on fd 3 (here, a pipe the spawner never marked).
  const stranger = spawn(process.execPath, [child("ipc-child.mts")], {
    stdio: CHANNEL_STDIO,
    env: { ...process.env, [CHANNEL_ENV]: undefined },
  });
  assert.equal((await once(stranger, "exit"))[0], 7, "the child found no channel");
});

test("the marker leaves the environment once the channel is open, so grandchildren don't claim fd 3", () => {
  const env: NodeJS.ProcessEnv = { [CHANNEL_ENV]: "99" };
  assert.equal(openChannelToParent(99, env), undefined, "fd 99 isn't open");
  assert.ok(!(CHANNEL_ENV in env));
  assert.equal(withChannelEnv({ A: "1" })[CHANNEL_ENV], "3");
});

/** Two channels joined end to end by in-memory pipes. */
function pair() {
  const toB = new PassThrough();
  const toA = new PassThrough();
  const a = new Channel({ input: toA, output: toB, close: () => (toA.destroy(), toB.destroy()) });
  const b = new Channel({ input: toB, output: toA, close: () => (toA.destroy(), toB.destroy()) });
  return { a, b, toA, toB };
}

test("a message split over chunks, or several in one chunk, comes out whole and in order", () => {
  const { a, toA } = pair();
  const got: unknown[] = [];
  a.on("message", (message) => got.push(message));
  const bytes = Buffer.from('{"k":"é世"}\n[1]\n"x"\n{"y":2}');
  toA.write(bytes.subarray(0, 8)); // cuts the é in half
  toA.write(bytes.subarray(8, 20));
  toA.write(bytes.subarray(20));
  toA.write("\n");
  assert.deepEqual(got, [{ k: "é世" }, [1], "x", { y: 2 }]);
});

test("blank lines are ignored, and a line that is too long is dropped to its newline", () => {
  const { a, toA } = pair();
  const got: unknown[] = [];
  const bad: string[] = [];
  a.on("message", (message) => got.push(message));
  a.on("malformed", (line) => bad.push(line));
  toA.write("\n  \n1\n");
  toA.write("x".repeat(MAX_LINE_CHARS + 10));
  toA.write("y".repeat(100) + "\n2\n");
  assert.deepEqual(got, [1, 2]);
  assert.equal(bad.length, 1);
  assert.ok(bad[0].length <= 200);
});

test("disconnect() reports once on each side, closes writes and drops what arrives after", async () => {
  const { a, b } = pair();
  const events: string[] = [];
  const got: unknown[] = [];
  a.on("disconnect", () => events.push("a"));
  b.on("disconnect", () => events.push("b"));
  b.on("message", (message) => got.push(message));
  a.send(1);
  a.disconnect();
  a.disconnect();
  assert.equal(a.send(2), false);
  await new Promise((resolve) => setTimeout(resolve, 50));
  assert.deepEqual(got, [1]);
  assert.deepEqual(events.toSorted(), ["a", "b"]);
  assert.equal(b.connected, false);
});

test("send() refuses what JSON can't hold", () => {
  const { a } = pair();
  assert.throws(() => a.send(undefined), TypeError);
  assert.throws(() => a.send(1n));
});
