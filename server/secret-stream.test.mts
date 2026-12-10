// (#179) A secret T3 streams in pieces never shows in the page, whole or in readable pieces: the tail of a reply still being written
// is held while it could be the start of one, and released when it can't be or when the reply ends.
import assert from "node:assert/strict";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { test } from "node:test";
import { WebSocket, WebSocketServer } from "ws";
import { secretMarkPattern } from "../shared/secret-mark.mts";
import { hasSecretShape } from "./secret-shapes.mts";
import { createMasker } from "./secret-mask.mts";
import { upgradeT3 } from "./t3-proxy.mts";

const PASSWORD = "sénha-Ç0rreta🔑x";
const SAMPLES: { secret: string; opener: number }[] = [
  { secret: "ghp_Q7xZ2kLm9PqR4sTv8WyB3nCd6FgH1jK5aE0u", opener: 4 },
  { secret: `github_pat_${"Q7xZ2kLm9P".repeat(4)}`, opener: 11 },
  { secret: "AKIAQ7XZ2KLM9PQR4STV", opener: 4 },
  { secret: `xoxb-${"1234567890"}-${"Q7xZ2kLm9PqR4sTv"}`, opener: 5 },
  { secret: "xapp-1-Q7xZ2kLm9PqR4sTv8WyB", opener: 5 },
  { secret: `sk-proj-${"Q7xZ2kLm9P".repeat(3)}`, opener: 8 },
  { secret: `sk-or-v1-${"Q7xZ2kLm9P".repeat(3)}`, opener: 9 },
  { secret: `sk-${"Q7xZ2kLm9PqR4sTv".repeat(3)}`, opener: 3 },
  { secret: "sk-0123456789abcdef0123456789abcdef", opener: 3 },
  { secret: `gsk_${"Q7xZ2kLm9P".repeat(3)}`, opener: 4 },
  { secret: "AIzaQ7xZ2kLm9PqR4sTv8WyB3nCd6FgH1jK5aE0", opener: 4 },
  { secret: "hf_Q7xZ2kLm9PqR4sTv8WyB3nCd6FgH1jK5aE", opener: 3 },
  { secret: `glpat-${"Q7xZ2kLm9P".repeat(3)}`, opener: 6 },
  { secret: "npm_Q7xZ2kLm9PqR4sTv8WyB3nCd6FgH1jK5aE0u", opener: 4 },
  { secret: `sk_live_${"Q7xZ2kLm9P".repeat(3)}`, opener: 8 },
  { secret: "eyJhbGciOiJIUzI1.eyJzdWIiOiIxMjM0NTY3.Q7xZ2kLm9PqR4sTv", opener: 3 },
  { secret: "Bearer Q7xZ2kLm9PqR4sTv8WyB3nCd", opener: 7 },
  {
    secret: "-----BEGIN RSA PRIVATE KEY-----\nQ7xZ2kLm9PqR4sTv8WyB\n3nCd6FgH1jK5aE0u\n-----END RSA PRIVATE KEY-----",
    opener: 31,
  },
  { secret: PASSWORD, opener: 0 },
];

function masker() {
  const mask = createMasker();
  mask.setKnown([PASSWORD]);
  return mask;
}
/** Six characters in a row of what makes a secret (past its public prefix): a readable piece. */
const pieces = (secret: string, opener: number) =>
  Array.from({ length: Math.max(0, secret.length - opener - 5) }, (_, at) =>
    secret.slice(opener + at, opener + at + 6),
  );
const withoutMarks = (text: string) => text.replace(secretMarkPattern(), "");
function assertNoPiece(shown: string, sample: (typeof SAMPLES)[number], where: string) {
  const plain = withoutMarks(shown);
  for (const piece of pieces(sample.secret, sample.opener))
    assert.ok(
      !plain.includes(piece),
      `${where}: "${piece}" of ${sample.secret.slice(0, 12)}… shows in ${JSON.stringify(shown)}`,
    );
}

test("every shape the mask knows is held at every cut, and the page's text only grows", () => {
  const mask = masker();
  const before = "Here it is — ação 🎉 done: ";
  const after = " and that was all, obrigado.";
  for (const sample of SAMPLES) {
    if (sample.opener) assert.ok(hasSecretShape(sample.secret), `${sample.secret} is a shape`);
    const full = before + sample.secret + after;
    let shown = "";
    // One character at a time: every cut there is.
    for (let end = 1; end <= full.length; end++) {
      if (end < full.length && /[\uD800-\uDBFF]/u.test(full[end - 1]!)) continue; // T3 never cuts a character in two
      const next = mask.holdTail(full.slice(0, end));
      assertNoPiece(next, sample, `cut at ${end}`);
      assert.ok(
        next.startsWith(shown),
        `the text went back at ${end}: ${JSON.stringify(shown)} -> ${JSON.stringify(next)}`,
      );
      shown = next;
    }
    // The reply ends: the whole text, masked.
    assert.equal(mask.maskValue({ type: "assistant_message", streaming: false, text: full }).text, mask.mask(full));
    assert.ok(mask.mask(full).startsWith(shown));
  }
});

test("prose is held only for the few letters that could open a secret", () => {
  const mask = masker();
  assert.equal(mask.holdTail("the cat sat on the mat"), "the cat sat on the mat");
  assert.equal(mask.holdTail("two things"), "two thin", "gs could start gsk_");
  assert.equal(mask.holdTail("a cookie"), "a cooki", "an e could start eyJ");
  assert.equal(mask.holdTail("Bearer of bad news."), "Bearer of bad news.");
  assert.equal(mask.holdTail("sk-learn-pipeline is a name."), "sk-learn-pipeline is a name.");
  assert.equal(mask.holdTail("token ghp_abc"), "token ");
  assert.equal(mask.holdTail("password sénha-Ç0r"), "password ", "the start of a Vault value");
});

/** One `turn-item.updated` event, as T3 sends it: the item whole, its text so far. */
const event = (thread: string, id: string, text: string, streaming: boolean) =>
  JSON.stringify({
    _tag: "Chunk",
    requestId: thread,
    values: [
      {
        kind: "event",
        sequence: 1,
        event: {
          type: "turn-item.updated",
          payload: { id, threadId: thread, type: "assistant_message", status: "inProgress", streaming, text },
        },
      },
    ],
  });
/** A reconnect's snapshot, with the reply still streaming. */
const snapshot = (thread: string, id: string, text: string) =>
  JSON.stringify({
    _tag: "Chunk",
    requestId: thread,
    values: [
      {
        kind: "snapshot",
        projection: {
          turnItems: [{ id, threadId: thread, type: "assistant_message", streaming: true, text }],
          visibleTurnItems: [{ item: { id, threadId: thread, type: "assistant_message", streaming: true, text } }],
        },
      },
    ],
  });

test("a token streamed in three pieces never reaches the page through the socket, with two replies at once and a reconnect", async () => {
  const gh = SAMPLES[0]!;
  const one = `Your token is ${gh.secret} — keep it.`;
  const two = `Senha: ${PASSWORD} ✅ fim`;
  const cutsOne = [one.indexOf("ghp_") + 6, one.indexOf("ghp_") + 22];
  const cutsTwo = [two.indexOf("Ç"), two.indexOf("🔑")];
  const frames = [
    event("a", "m1", one.slice(0, cutsOne[0]), true),
    event("b", "m2", two.slice(0, cutsTwo[0]), true),
    event("a", "m1", one.slice(0, cutsOne[1]), true),
    snapshot("b", "m2", two.slice(0, cutsTwo[1])), // the page came back mid-reply
    event("b", "m2", two.slice(0, cutsTwo[1] + 2), true),
    event("a", "m1", one, true),
    event("a", "m1", one, false),
    event("b", "m2", two, false),
  ];
  const upstream = new WebSocketServer({ port: 0, host: "127.0.0.1" });
  await new Promise((resolve) => upstream.on("listening", resolve));
  upstream.on("connection", (socket) => {
    for (const frame of frames) socket.send(frame);
  });
  const t3Port = (upstream.address() as AddressInfo).port;
  const gateway = http.createServer();
  gateway.on(
    "upgrade",
    (req, socket, head) =>
      void upgradeT3(req, socket, head, new URL(req.url!, "http://x"), {
        authed: async () => true,
        resolveEnvironment: async () => ({ baseUrl: `http://127.0.0.1:${t3Port}`, token: "t" }),
        previewGate: (() => ({ ok: true })) as never,
        streams: {} as never,
        mask: masker(),
      }),
  );
  const port = await new Promise<number>((resolve) =>
    gateway.listen(0, "127.0.0.1", () => resolve((gateway.address() as AddressInfo).port)),
  );
  const client = new WebSocket(`ws://127.0.0.1:${port}/t3/ws`);
  try {
    const got = await new Promise<string[]>((resolve, reject) => {
      const all: string[] = [];
      client.on("message", (data) => {
        all.push(data.toString());
        if (all.length === frames.length) resolve(all);
      });
      client.on("error", reject);
    });
    const texts = got.map((frame) => {
      const value = JSON.parse(frame).values[0];
      return {
        thread: JSON.parse(frame).requestId as string,
        text: (value.event?.payload ?? value.projection.turnItems[0]).text as string,
      };
    });
    for (const { thread, text } of texts)
      assertNoPiece(text, thread === "a" ? gh : SAMPLES.at(-1)!, `thread ${thread}`);
    // The pieces the page saw of each reply only grow, and each reply ends whole and masked.
    for (const thread of ["a", "b"]) {
      const seen = texts.filter((entry) => entry.thread === thread).map((entry) => entry.text);
      seen.reduce((shown, next) => (assert.ok(next.startsWith(shown), `${shown} -> ${next}`), next));
      assert.equal(secretMarkPattern().test(seen.at(-1)!), true);
    }
    assert.ok(texts[0]!.text.endsWith("is "), "the opener waits");
    assert.ok(texts.at(-1)!.text.endsWith("✅ fim"));
  } finally {
    client.terminate();
    upstream.close();
    gateway.close();
    gateway.closeAllConnections();
  }
});

test("a live message with no type and a live tool's output object are held too", () => {
  const mask = masker();
  const part = SAMPLES[0]!.secret.slice(0, 20);
  const shown = mask.maskJsonText(
    JSON.stringify({
      messages: [{ role: "assistant", streaming: true, text: `token ${part}` }],
      turnItems: [{ type: "command_execution", status: "running", output: { stdout: `token ${part}` } }],
    }),
  );
  assertNoPiece(shown, SAMPLES[0]!, "page");
  assert.equal(JSON.parse(shown).turnItems[0].output.stdout, "token ");
});

test("a search snippet that T3 cut inside a token shows no piece of it", () => {
  const mask = masker();
  const gh = SAMPLES[0]!.secret;
  const frame = JSON.stringify({
    _tag: "Exit",
    exit: {
      _tag: "Success",
      value: {
        matches: [
          { threadId: "t", snippet: `…the token was ${gh.slice(0, 20)}` },
          { threadId: "t", snippet: `…${gh.slice(14)} and then it worked…` },
          { threadId: "t", snippet: "nothing secret in these glasses" },
        ],
      },
    },
  });
  const [cutEnd, cutStart, plain] = JSON.parse(mask.maskJsonText(frame)).exit.value.matches;
  assert.equal(cutEnd.snippet, "…the token was …");
  assertNoPiece(cutStart.snippet, SAMPLES[0]!, "snippet");
  assert.ok(cutStart.snippet.endsWith(" and then it worked…"));
  assert.equal(plain.snippet, "nothing secret in these glasses");
});

test("the hold costs little: a long reply's frames, a clean frame, and a tail built to be slow", () => {
  const mask = masker();
  const reply = "Ran the deploy and checked the routes; all green. ".repeat(1200); // 60 kB so far
  const frame = event("a", "m1", reply, true);
  const start = performance.now();
  for (let i = 0; i < 50; i++) JSON.parse(mask.maskJsonText(frame));
  const each = (performance.now() - start) / 50;
  assert.ok(each < 15, `${each.toFixed(2)} ms per 60 kB frame`);
  // A frame with no live item and no secret is passed on as it came, unparsed.
  const done = event("a", "m1", reply, false).replace('"inProgress"', '"completed"');
  assert.equal(mask.maskJsonText(done), done);
  for (const tail of ["eyJ".repeat(4000), "sk-".repeat(4000), `ghp_${"a".repeat(300)}`.repeat(30)]) {
    const at = performance.now();
    mask.holdTail(`text ${tail}`);
    assert.ok(performance.now() - at < 100, `${(performance.now() - at).toFixed(1)} ms for ${tail.slice(0, 6)}…`);
  }
});
