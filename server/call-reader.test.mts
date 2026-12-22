// No call a bot can write holds the gateway: the caps are one short pass, the reading is on a thread of its own with a deadline, and
// what can't be read in time is refused. The numbers leave room for a slow machine.
import assert from "node:assert/strict";
import { Worker } from "node:worker_threads";
import { test } from "node:test";
import { CallRefused, checkCaps } from "./call-caps.mts";
import { createCallReader } from "./call-reader.mts";

const base = { appId: "gmail", appName: "Gmail", tool: "messages.send", toolTitle: "Send", marks: ["sends" as const] };
const code = (text: string) => Buffer.from(text).toString("base64url");
const html = (body: string) => ({ raw: code(`To: ana@x.example\nContent-Type: text/html\n\n${body}`) });

/** The longest the gateway's own thread was held while `work` went on. */
async function heldBy(work: () => Promise<unknown>) {
  let longest = 0;
  let last = performance.now();
  const beat = setInterval(() => {
    const now = performance.now();
    longest = Math.max(longest, now - last);
    last = now;
  }, 5);
  try {
    await work();
    longest = Math.max(longest, performance.now() - last);
  } finally {
    clearInterval(beat);
  }
  return longest;
}

test("a call past the caps is refused in one short pass, whatever is too much of it", () => {
  let deep: unknown = 1;
  for (let level = 0; level < 5_000; level++) deep = level % 2 ? [deep] : { a: deep };
  const cases: [string, unknown, RegExp][] = [
    ["values", { a: Array(3_900_000).fill(1) }, /more than 2000 values/],
    ["empty ones", { a: Array.from({ length: 100_000 }, () => ({})) }, /more than 2000 values/],
    ["depth", deep, /inside more than 20/],
    ["one name", { ["n".repeat(1_000_000)]: Array(1_900).fill(1) }, /field names/],
    [
      "all names",
      Object.fromEntries(Array.from({ length: 1_900 }, (_, i) => [`${i}${"n".repeat(150)}`, 1])),
      /field names/,
    ],
    ["text", { body: "x".repeat(9_000_001) }, /too much text/],
  ];
  for (const [label, input, why] of cases) {
    const at = performance.now();
    assert.throws(
      () => checkCaps(input),
      (error: unknown) => error instanceof CallRefused && why.test(error.message),
      label,
    );
    assert.ok(performance.now() - at < 2_000, label);
  }
  checkCaps({ a: Array(1_990).fill("x"), body: "x".repeat(1_000_000), b: null, c: [], d: {} });
});

test("what took the gateway many seconds is read or refused without holding it", async () => {
  const read = createCallReader();
  const nbsp = " ".repeat(199_000);
  const cases: [string, unknown][] = [
    ["special spaces", html(`${nbsp}x`)],
    ["five of them", { a: html(`${nbsp}x`), b: html(`${nbsp}y`), c: html(nbsp), d: html(nbsp), e: html(nbsp) }],
    ["nested tags", html("<div>".repeat(100_000))],
    [
      "lists of commas",
      Object.fromEntries(Array.from({ length: 160 }, (_, i) => [`to${i}`, `${",".repeat(25_000)}@`])),
    ],
    ["lists of commas, by name", { recipients: Array.from({ length: 160 }, () => `${",".repeat(25_000)}@`) }],
    [
      "prices",
      { lines: Array.from({ length: 480 }, (_, i) => ({ price: i, currency: `C${i}`, to: `a${i}@x.example` })) },
    ],
    ["spaces before a line", { body: `${" ".repeat(500_000)}\n`, to: `${"a.".repeat(400_000)}@` }],
    ["a big file", { raw: code(`To: ana@x.example\n\n${"A".repeat(5_000_000)}`) }],
  ];
  for (const [label, input] of cases) {
    const at = performance.now();
    const held = await heldBy(() =>
      read("notas", [{ input, base }]).catch((error) => assert.ok(error instanceof CallRefused, label)),
    );
    assert.ok(held < 1_500, `${label} held the gateway ${Math.round(held)} ms`);
    assert.ok(performance.now() - at < 20_000, `${label} took ${Math.round(performance.now() - at)} ms`);
  }
});

const LOOP = "require('node:worker_threads').parentPort.postMessage({ ready: true }); for (;;);";
const EATER =
  "require('node:worker_threads').parentPort.postMessage({ ready: true }); const a = []; for (;;) a.push(new Array(1e5).fill(a.length));";

test("a reading that doesn't end is cut at its deadline and refused, and the next one goes on", async () => {
  let script = LOOP;
  const read = createCallReader({ readMs: 200, start: () => new Worker(script, { eval: true }) });
  const held = await heldBy(() =>
    assert.rejects(read("notas", [{ input: {}, base }]), (error: unknown) => {
      assert.ok(error instanceof CallRefused);
      assert.match(error.message, /takes too long to check/);
      return true;
    }),
  );
  assert.ok(held < 1_500, `${Math.round(held)} ms`);
  script = "require('node:worker_threads').parentPort.postMessage({ reads: [] });";
  assert.deepEqual(await read("notas", [{ input: {}, base }]), []);
  script = "process.exit(3)";
  await assert.rejects(read("notas", [{ input: {}, base }]), CallRefused, "one that goes without a word");
});

test(
  "a reading that eats the memory it has is refused, and nothing else falls",
  { skip: Boolean(process.versions.bun) },
  async () => {
    const read = createCallReader({
      readMs: 20_000,
      start: () => new Worker(EATER, { eval: true, resourceLimits: { maxOldGenerationSizeMb: 32 } }),
    });
    await assert.rejects(read("notas", [{ input: {}, base }]), CallRefused);
  },
);

test("one bot's calls are read one after another, and only so many wait", async () => {
  let going = 0;
  let most = 0;
  const read = createCallReader({
    start: () => {
      most = Math.max(most, ++going);
      const worker = new Worker(
        "setTimeout(() => require('node:worker_threads').parentPort.postMessage({ reads: [] }), 60)",
        {
          eval: true,
        },
      );
      worker.once("message", () => going--);
      return worker;
    },
  });
  const all = await Promise.allSettled(Array.from({ length: 22 }, () => read("notas", [{ input: {}, base }])));
  assert.equal(most, 1);
  assert.equal(all.filter((one) => one.status === "rejected").length, 2);
  assert.match(String((all.at(-1) as PromiseRejectedResult).reason), /still being checked/);
});

test("a dozen calls a bot makes at once are all read, in order; one that waited too long is refused unread", async () => {
  const read = createCallReader();
  const done: number[] = [];
  const all = await Promise.all(
    Array.from({ length: 12 }, async (_, index) => {
      const [one] = await read("notas", [{ input: { to: `p${index}@x.example` }, base }]);
      done.push(index);
      return one!.subject.fields[0]!.value;
    }),
  );
  assert.deepEqual(
    all,
    Array.from({ length: 12 }, (_, index) => `p${index}@x.example`),
  );
  assert.deepEqual(
    done,
    all.map((_, index) => index),
  );
  let started = 0;
  const late = createCallReader({
    readMs: 300,
    lineMs: 100,
    start: () => {
      started++;
      return new Worker(LOOP, { eval: true });
    },
  });
  const first = late("notas", [{ input: {}, base }]);
  const second = late("notas", [{ input: {}, base }]);
  await assert.rejects(first, /takes too long/);
  await assert.rejects(second, /still being checked/);
  assert.equal(started, 1);
});

test("where no thread can be started only a small call is read", async () => {
  const read = createCallReader({
    start: () => {
      throw new Error("not allowed");
    },
  });
  const [small] = await read("notas", [{ input: { to: "ana@x.example" }, base }]);
  assert.equal(small!.subject.fields[0]!.value, "ana@x.example");
  await assert.rejects(read("notas", [{ input: { body: "x".repeat(60_000) }, base }]), CallRefused);
});

test("the secrets the gateway knows are out of everything that is shown or kept", async () => {
  const read = createCallReader({ mask: (text) => text.replaceAll("s3nha", "••••") });
  const [one] = await read("notas", [
    {
      input: {
        to: "s3nha@x.example",
        subject: "s3nha",
        body: "a s3nha",
        raw: code("To: a@x.example\n\ns3nha"),
        other: "s3nha",
      },
      base,
    },
  ]);
  assert.ok(!JSON.stringify(one).includes("s3nha"));
});
