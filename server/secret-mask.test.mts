// (#67) The mask that keeps a secret out of the chat, the audit and the logs, on its own, through the T3 proxy (HTTP and socket),
// and in the audit store.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { WebSocket, WebSocketServer } from "ws";
import { secretMark, splitSecretMarks } from "../shared/secret-mark.mts";
import { createDatabase } from "./db.mts";
import { createMasker, maskableValue } from "./secret-mask.mts";
import { memoryTextError } from "./memory.mts";
import { proxyT3, upgradeT3 } from "./t3-proxy.mts";

const PASSWORD = "Tr0ub4dor&3-bank";
const GH = "ghp_abcdefghijklmnopqrstuvwxyz0123456789";
const BOT_TOKEN = "a".repeat(32) + "b".repeat(32);

function masker() {
  const mask = createMasker();
  mask.setKnown([PASSWORD, BOT_TOKEN, 'pa"ss\\word-9']);
  return mask;
}
const idIn = (text: string) => (splitSecretMarks(text).find((part) => "secret" in part) as { secret: string }).secret;

test("a Vault value, a Kinbot token and token shapes come out as marks, and only the marks", () => {
  const mask = masker();
  const out = mask.mask(`Logged in with ${PASSWORD}, bearer ${BOT_TOKEN}, token ${GH}, aws AKIAABCDEFGHIJKLMNOP`);
  for (const secret of [PASSWORD, BOT_TOKEN, GH, "AKIAABCDEFGHIJKLMNOP"]) assert.ok(!out.includes(secret), secret);
  assert.equal(splitSecretMarks(out).filter((part) => "secret" in part).length, 4);
  assert.ok(out.startsWith("Logged in with ⟦••••••••·"));
});

test("a mark says nothing about the value, and is the same for the same value", () => {
  const mask = masker();
  const one = mask.mask(`pw ${PASSWORD}`);
  const two = mask.mask(`again ${PASSWORD}!`);
  assert.equal(idIn(one), idIn(two));
  assert.match(secretMark(idIn(one)), /^⟦••••••••·[0-9a-f]{12}⟧$/u);
  // A longer and a shorter secret leave marks of the same width.
  assert.equal(mask.mask(GH).length, mask.mask(`${GH}ABCDEFGH`).length);
});

test("a private key is masked whole, header to footer", () => {
  const key =
    "-----BEGIN OPENSSH PRIVATE KEY-----\nb3BlbnNzaC1rZXktdjEAAAAA\nAAAABG5vbmU=\n-----END OPENSSH PRIVATE KEY-----";
  const out = createMasker().mask(`here:\n${key}\nthat was it`);
  assert.equal(splitSecretMarks(out).filter((part) => "secret" in part).length, 1);
  assert.ok(!out.includes("b3BlbnNzaC1rZXktdjEAAAAA") && !out.includes("END OPENSSH"));
  assert.ok(out.startsWith("here:\n") && out.endsWith("\nthat was it"));
});

test("a value too short to be told from a word is not masked; a short one with a digit is", () => {
  assert.equal(maskableValue("password"), true);
  assert.equal(maskableValue("hunter"), false, "six letters would hide a word");
  assert.equal(maskableValue("hunt3r"), true);
  assert.equal(maskableValue("abc"), false);
  const mask = createMasker();
  mask.setKnown(["hunter", "hunt3r1"]);
  assert.equal(mask.mask("the hunter said hunt3r1 to me"), `the hunter said ${mask.mask("hunt3r1")} to me`);
  assert.ok(!mask.mask("the hunter said hunt3r1 to me").includes("hunt3r1"));
  // Not inside a longer word.
  assert.equal(mask.mask("xhunt3r1y"), "xhunt3r1y");
});

test("the reveal gives back the value for a mark this process made, and nothing for a mark it never saw", () => {
  const mask = masker();
  const id = idIn(mask.mask(`x ${PASSWORD}`));
  assert.equal(mask.reveal(id), PASSWORD);
  const shaped = idIn(mask.mask(`y ${GH}`));
  assert.equal(mask.reveal(shaped), GH);
  assert.equal(mask.reveal("0123456789ab"), null);
  // A known value is revealable before anything printed it (a mark kept in the audit, after a restart).
  const fresh = createMasker({ key: Buffer.alloc(32, 7) });
  fresh.setKnown([PASSWORD]);
  const stable = createMasker({ key: Buffer.alloc(32, 7) });
  stable.setKnown([PASSWORD]);
  assert.equal(idIn(fresh.mask(PASSWORD)), idIn(stable.mask(PASSWORD)), "the id is keyed, not random per process");
  assert.equal(stable.reveal(idIn(fresh.mask(PASSWORD))), PASSWORD);
});

test("a JSON frame with a password that JSON escapes is masked; a clean frame comes back as the same text", () => {
  const mask = masker();
  const frame = JSON.stringify({
    type: "message",
    text: `used pa"ss\\word-9 and ${GH}`,
    nested: [{ cmd: `echo ${PASSWORD}` }],
    n: 3,
  });
  const out = mask.maskJsonText(frame);
  const parsed = JSON.parse(out);
  assert.ok(!out.includes(PASSWORD) && !out.includes("ss\\\\word-9") && !out.includes(GH));
  assert.equal(parsed.n, 3);
  assert.equal(splitSecretMarks(parsed.text).filter((part) => "secret" in part).length, 2);
  const clean = JSON.stringify({ type: "message", text: "all quiet" });
  assert.equal(mask.maskJsonText(clean), clean);
  assert.equal(mask.maskJsonText("not json " + GH).includes(GH), false, "text that isn't JSON is masked as text");
});

test("the mask and the Memory tab's filter agree on what a credential looks like", () => {
  const samples = [
    GH,
    "github_pat_" + "A1b2".repeat(6),
    "AKIAABCDEFGHIJKLMNOP",
    "xoxb-1234567890-abcdefghij",
    "sk-proj-" + "AbC123".repeat(5),
    "eyJhbGciOiJI.eyJzdWIiOiIx.SflKxwRJSMeKKF2QT4",
    "Bearer " + "x1".repeat(12),
    "-----BEGIN RSA PRIVATE KEY-----",
  ];
  for (const sample of samples) {
    assert.notEqual(memoryTextError(`note ${sample}`), null, `memory refuses ${sample}`);
    assert.notEqual(createMasker().mask(`note ${sample}`), `note ${sample}`, `the mask takes ${sample}`);
  }
  for (const plain of ["ghp_short", "just a sentence with sk- in it", "AKIA lowercase"]) {
    assert.equal(memoryTextError(plain), null);
    assert.equal(createMasker().mask(plain), plain);
  }
});

test("a megabyte and a half of chat with 400 known secrets is checked in well under a frame's time", () => {
  const mask = createMasker();
  mask.setKnown(Array.from({ length: 400 }, (_, i) => `Vault-pass-${i}-xYz!${"q".repeat(i % 7)}`));
  const text = JSON.stringify({
    messages: Array.from({ length: 1500 }, (_, i) => ({
      id: i,
      text: "Ran the deploy and checked p95 across routes. ".repeat(20),
    })),
  });
  assert.ok(text.length > 1_400_000);
  const start = performance.now();
  for (let i = 0; i < 5; i++) assert.equal(mask.maskJsonText(text), text);
  const each = (performance.now() - start) / 5;
  assert.ok(each < 150, `${each.toFixed(1)} ms per pass`);
});

// ---- the doors ----

const listen = (server: http.Server) =>
  new Promise<number>((resolve) =>
    server.listen(0, "127.0.0.1", () => resolve((server.address() as AddressInfo).port)),
  );

test("a page of chat history from T3 reaches the browser masked", async () => {
  const body = JSON.stringify({ thread: { messages: [{ role: "assistant", text: `password is ${PASSWORD}` }] } });
  const t3 = http.createServer(
    (_req, res) => (res.writeHead(200, { "content-type": "application/json" }), res.end(body)),
  );
  const t3Port = await listen(t3);
  const mask = masker();
  const gateway = http.createServer(
    (req, res) =>
      void proxyT3(
        req,
        res,
        "/api/orchestration/thread",
        { baseUrl: `http://127.0.0.1:${t3Port}`, token: "t" },
        { mask },
      ),
  );
  const port = await listen(gateway);
  try {
    const text = await (
      await fetch(`http://127.0.0.1:${port}/x`, { headers: { "accept-encoding": "identity" } })
    ).text();
    assert.ok(!text.includes(PASSWORD));
    assert.match(JSON.parse(text).thread.messages[0].text, /^password is ⟦••••••••·[0-9a-f]{12}⟧$/u);
    // Without a mask the same route passes it through (the control).
    const open = http.createServer(
      (req, res) =>
        void proxyT3(req, res, "/api/orchestration/thread", { baseUrl: `http://127.0.0.1:${t3Port}`, token: "t" }),
    );
    const openPort = await listen(open);
    assert.ok(
      (
        await (await fetch(`http://127.0.0.1:${openPort}/x`, { headers: { "accept-encoding": "identity" } })).text()
      ).includes(PASSWORD),
    );
    open.close();
    open.closeAllConnections();
  } finally {
    gateway.close();
    gateway.closeAllConnections();
    t3.close();
    t3.closeAllConnections();
  }
});

test("a frame T3 sends over the chat socket reaches the browser masked, and a clean one as it is", async () => {
  const upstream = new WebSocketServer({ port: 0, host: "127.0.0.1" });
  await new Promise((resolve) => upstream.on("listening", resolve));
  upstream.on("connection", (socket) => {
    socket.send(JSON.stringify({ _tag: "Chunk", text: `typed ${PASSWORD}` }));
    socket.send(JSON.stringify({ _tag: "Chunk", text: "fine" }));
  });
  const t3Port = (upstream.address() as AddressInfo).port;
  const mask = masker();
  const gateway = http.createServer();
  gateway.on(
    "upgrade",
    (req, socket, head) =>
      void upgradeT3(req, socket, head, new URL(req.url!, "http://x"), {
        authed: async () => true,
        resolveEnvironment: async () => ({ baseUrl: `http://127.0.0.1:${t3Port}`, token: "t" }),
        previewGate: (() => ({ ok: true })) as never,
        streams: {} as never,
        mask,
      }),
  );
  const port = await listen(gateway);
  const client = new WebSocket(`ws://127.0.0.1:${port}/t3/ws`);
  try {
    const frames = await new Promise<string[]>((resolve, reject) => {
      const got: string[] = [];
      client.on("message", (data) => {
        got.push(data.toString());
        if (got.length === 2) resolve(got);
      });
      client.on("error", reject);
    });
    assert.ok(!frames[0]!.includes(PASSWORD));
    assert.match(JSON.parse(frames[0]!).text, /^typed ⟦••••••••·[0-9a-f]{12}⟧$/u);
    assert.equal(frames[1], JSON.stringify({ _tag: "Chunk", text: "fine" }));
  } finally {
    client.terminate();
    upstream.close();
    gateway.close();
    gateway.closeAllConnections();
  }
});

test("the audit keeps a mark, never the secret, in what it stores and in what it lists", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "kb-mask-"));
  try {
    const mask = masker();
    const db = createDatabase(path.join(dir, "kinbot.db"), { auditMask: mask });
    const entry = db.recordAudit({
      action: "tool.run",
      botSlug: "atlas",
      target: `curl -H "Authorization: Bearer ${GH}" https://x`,
      details: { password: PASSWORD, note: "ok", n: 1 },
    });
    assert.ok(!JSON.stringify(entry).includes(GH) && !JSON.stringify(entry).includes(PASSWORD));
    const [listed] = db.listAudit({ botSlug: "atlas" });
    assert.ok(listed!.target!.startsWith('curl -H "Authorization: ') && !listed!.target!.includes(GH));
    assert.deepEqual(Object.keys(listed!.details!), ["password", "note", "n"]);
    assert.equal(listed!.details!.note, "ok");
    // What is on disk: the same. A plain (unmasked) database object reading the same file sees only marks.
    const raw = createDatabase(path.join(dir, "kinbot.db"));
    const [stored] = raw.listAudit({ botSlug: "atlas" });
    assert.ok(!JSON.stringify(stored).includes(GH) && !JSON.stringify(stored).includes(PASSWORD));
    // A row written before the mask existed is masked on the way out.
    raw.recordAudit({ action: "old", target: `token ${GH}` });
    assert.ok(!JSON.stringify(db.listAudit({})).includes(GH));
    raw.close();
    db.close(); // Windows doesn't delete an open file
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// ---- security review of #183 ----

/** Milliseconds one call takes, best of three, so a slow neighbour on the machine doesn't fail it. */
const ms = (run: () => unknown) => {
  let best = Infinity;
  for (let i = 0; i < 3; i++) {
    const start = performance.now();
    run();
    best = Math.min(best, performance.now() - start);
  }
  return best;
};

for (const SIZE of [256 * 1024, 1024 * 1024])
  test(`adversarial input of ${SIZE / 1024} KB is scanned in linear time (under 400 ms per 256 KB), by mask, maskJsonText and the Memory filter`, () => {
    // The budget grows with the input: a linear scan stays inside it on a loaded machine, a quadratic one (the old JWT shape took 10 s on 128 KB) never does.
    const budget = 400 * (SIZE / (256 * 1024));
    const repeat = (unit: string) => unit.repeat(Math.ceil(SIZE / unit.length)).slice(0, SIZE);
    const inputs: Record<string, string> = {
      "eyJ- repeated": repeat("eyJ-"),
      "eyJ.. repeated": repeat("eyJaaaaaaaa."),
      "eyJeyJ repeated": repeat("eyJ"),
      "BEGIN then words": "-----BEGIN " + "A ".repeat(SIZE / 2),
      "BEGIN PRIVATE KEY then END words": "-----BEGIN PRIVATE KEY-----\n-----END " + "A ".repeat(SIZE / 2),
      "gsk_ repeated": repeat("gsk_"),
      "AIza repeated": repeat("AIza"),
      "AIza with 35": repeat("AIzaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"),
      "hf_ repeated": repeat("hf_"),
      "hf_ with 34": repeat("hf_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"),
      "glpat- repeated": repeat("glpat-"),
      "npm_ repeated": repeat("npm_"),
      "sk_live_ repeated": repeat("sk_live_"),
      "sk-or-v1- repeated": repeat("sk-or-v1-"),
      "sk- with hex": repeat("sk-0123456789abcdef0123456789abcdef0"),
      "eyJ header, then eyJ run": "eyJaaaaaaaa." + "eyJ".repeat(SIZE / 3),
      "eyJ.eyJ repeated": repeat("eyJaaaaaaaa.eyJ"),
      "ghp_ short runs": repeat("ghp_abc "),
      "AKIA with 17 capitals": repeat("AKIAABCDEFGHIJKLMNOPQ"),
      "u00 escapes": repeat("\\u0067"),
      "-eyJ- repeated": repeat("-eyJaaaaaaaa"),
      "sk-sk- repeated": repeat("sk-sk-"),
      "JSON newlines between prefixes": repeat("sk-\\neyJ\\nBearer\\n"),
      "eyJ two segments, no third": repeat("eyJaaaaaaaa.bbbbbbbbb.") + "x",
      "one long eyJ run": "eyJ" + "a".repeat(SIZE),
      "sk- repeated": repeat("sk-"),
      "sk- with spaces": repeat("sk- "),
      "ghp_ repeated": repeat("ghp_"),
      "github_pat_ repeated": repeat("github_pat_"),
      "xoxb- repeated": repeat("xoxb-"),
      "AKIA repeated": repeat("AKIA"),
      "Bearer + spaces": repeat("Bearer" + " ".repeat(40)),
      "Bearer repeated": repeat("Bearer "),
      "Bearer long no digit": "Bearer " + "a".repeat(SIZE),
      "BEGIN headers, no key": repeat("-----BEGIN A A A A A A "),
      "BEGIN PRIVATE KEY repeated": repeat("-----BEGIN PRIVATE KEY-----\n"),
      "known-secret prefix repeated": repeat("Vault-pass-"),
      escapes: repeat('\\"\\\\'),
    };
    const mask = createMasker();
    mask.setKnown(Array.from({ length: 400 }, (_, i) => `Vault-pass-${i}-xYz!${"q".repeat(i % 7)}`));
    for (const [name, text] of Object.entries(inputs)) {
      const json = JSON.stringify({ text });
      for (const [what, run] of [
        ["mask", () => mask.mask(text)],
        ["maskJsonText", () => mask.maskJsonText(json)],
        ["memoryTextError", () => memoryTextError(text)],
      ] as const) {
        const took = ms(run);
        assert.ok(took < budget, `${what} on "${name}" took ${took.toFixed(0)} ms (budget ${budget} ms)`);
      }
    }
  });

test("names and sentences that only look like a credential are left alone", () => {
  const mask = createMasker();
  for (const plain of [
    "the bearer authentication_middleware_component",
    "Bearer authentication_middleware_component",
    "akiapacificregionsalesq",
    "sk-learn-pipeline-transformer-mixin",
    "task-ghp_notatoken and mask-eyJ-notajwt",
    "AKIA is the prefix, AKIAlowercase1234567890 is not one",
  ]) {
    assert.equal(mask.mask(plain), plain, plain);
    assert.equal(memoryTextError(plain), null, plain);
  }
  // Standard base64 images are not read as credentials: none of the shapes can be written in its alphabet (they need `_`, `-` or `.`).
  const png = Buffer.from(Array.from({ length: 60_000 }, (_, i) => (i * 2654435761) % 251)).toString("base64");
  assert.equal(mask.mask(`data:image/png;base64,${png}`), `data:image/png;base64,${png}`);
  let seed = 12345;
  const random = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) & 255;
  for (let image = 0; image < 100; image++) {
    const base64 = Buffer.from(Array.from({ length: 30_000 }, random)).toString("base64");
    assert.equal(mask.mask(base64), base64, `image ${image}`);
    assert.equal(mask.maskJsonText(JSON.stringify({ image: base64 })), JSON.stringify({ image: base64 }));
  }
  // And the real ones still are.
  for (const secret of [
    "AKIAABCDEFGHIJKLMNOP",
    "sk-proj-AbC123AbC123AbC123AbC123",
    "Bearer abcdef0123456789abcdef",
    `ghp_${"a1".repeat(18)}`,
  ]) {
    assert.notEqual(mask.mask(`x ${secret} y`), `x ${secret} y`, secret);
  }
});

test("a Vault value of 8 characters or more is masked inside other text; one of 6 or 7 only as a word of its own", () => {
  const mask = createMasker();
  mask.setKnown(["Passw0rd1", "hunter2"]);
  for (const text of ["%3APassw0rd1", "xPassw0rd1y", "pw=Passw0rd1&x"])
    assert.ok(!mask.mask(text).includes("Passw0rd1"), text);
  assert.ok(mask.mask("it is hunter2!").indexOf("hunter2") === -1);
  assert.equal(mask.mask("xhunter2!!"), "xhunter2!!", "the known limit for 6 and 7 characters");
});

test("a message the person wrote keeps its text on the socket; one another bot or a routine wrote is masked", () => {
  const mask = masker();
  const frame = JSON.stringify({
    exit: {
      value: {
        turnItems: [
          { type: "user_message", text: `my password is ${PASSWORD}`, creationSource: "client" },
          { type: "user_message", text: `from a bot: ${PASSWORD}`, senderThreadId: "thread-b" },
          { type: "user_message", text: `routine: ${PASSWORD}`, scheduledTaskId: "task-1" },
          { type: "assistant_message", text: `it is ${PASSWORD}` },
        ],
      },
    },
  });
  const out = JSON.parse(mask.maskJsonText(frame)).exit.value.turnItems;
  assert.equal(
    out[0].text,
    `my password is ${PASSWORD}`,
    "their own words reach 'Try again' and Copy as they wrote them",
  );
  for (const item of out.slice(1)) assert.ok(!item.text.includes(PASSWORD), item.text);
  // The audit's walk has no exception.
  assert.ok(!JSON.stringify(mask.maskValue({ type: "user_message", text: PASSWORD })).includes(PASSWORD));
});

// ---- second security review of #183 ----

const exitFrame = (item: object) => JSON.stringify({ _tag: "Exit", exit: { value: { turnItems: [item] } } });

const TOKENS: Record<string, string> = {
  ghp: `ghp_${"a1B2".repeat(9)}`,
  github_pat: `github_pat_${"a1B2c3".repeat(8)}`,
  "sk-proj": `sk-proj-${"AbC123".repeat(8)}`,
  "sk-svcacct": `sk-svcacct-${"AbC123".repeat(8)}`,
  "sk-legacy": `sk-${"aB3dE6gH9jK2".repeat(4)}`,
  xoxa: "xoxa-1234567890-abcdefghij",
  "sk-or-v1": `sk-or-v1-${"0123456789abcdef".repeat(4)}`,
  "sk-None": `sk-None-${"AbC123".repeat(7)}`,
  "sk-deepseek": `sk-${"0123456789abcdef".repeat(2)}`,
  gsk: `gsk_${"aB3dE6gH9jK2".repeat(4)}abcd`,
  AIza: `AIza${"aB3-_6gH9jK2".repeat(2)}aB3-_6gH9jK`,
  hf: `hf_${"aB3dE6gH9jK2".repeat(2)}aB3dE6gH9j`,
  glpat: `glpat-${"aB3dE6gH9jK2".repeat(2)}`,
  npm: `npm_${"aB3dE6gH9jK2".repeat(3)}`,
  sk_live: `sk_live_${"aB3dE6gH9jK2".repeat(3)}`,
  rk_live: `rk_live_${"aB3dE6gH9jK2".repeat(3)}`,
  "sk-ant": `sk-ant-api03-${"AbC123-_".repeat(8)}`,
  AKIA: "AKIAABCDEFGHIJKLMNOP",
  ASIA: "ASIAABCDEFGHIJKLMNOP",
  xoxb: "xoxb-1234567890-abcdefghij",
  xoxp: "xoxp-1234567890-abcdefghij-0123456789",
  xapp: "xapp-1-A0123456789-0123456789-abcdef0123456789",
  JWT: "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJV",
  Bearer: `Bearer ${"abcdef0123456789".repeat(2)}`,
};

/** What can come before a token: whatever the transport wrote there (JSON escapes, a literal backslash-n of nested JSON, colour codes, URL encoding, a word). */
const BEFORE: Record<string, string> = {
  "a newline": "line one\n",
  "a tab": "col\t",
  "a carriage return": "a\r",
  "a quote": 'said "',
  "a literal backslash-n": "a\\n",
  "a literal backslash-t": "a\\t",
  "an ANSI colour": "\u001b[32m",
  "ANSI bold red and erase": "\u001b[01;31m\u001b[K",
  "%2F": "https%3A%2F%2Fx.test%2F",
  MY_: "MY_",
  id9: "id9",
};

test("a token after anything is masked by mask, on the T3 frame, in a history page and in nested tool output, and the Memory tab refuses it", () => {
  const mask = createMasker();
  for (const [name, token] of Object.entries(TOKENS)) {
    for (const [what, before] of Object.entries(BEFORE)) {
      const text = `${before}${token} and more`;
      const where = `${name} after ${what}`;
      assert.ok(!mask.mask(text).includes(token), `${where}: mask`);
      assert.notEqual(memoryTextError(text), null, `${where}: the Memory tab`);
      const frame = JSON.stringify({
        _tag: "Chunk",
        values: [{ kind: "event", event: { payload: { type: "assistant_message", text } } }],
      });
      assert.ok(!mask.maskJsonText(frame).includes(token), `${where}: frame`);
      assert.ok(!mask.maskBody(Buffer.from(frame)).toString().includes(token), `${where}: history body`);
      // A tool result that is itself JSON text: its newline is a backslash and an n in the decoded string.
      const nested = JSON.stringify({
        exit: { value: { turnItems: [{ type: "command_execution", output: JSON.stringify({ stdout: text }) }] } },
      });
      assert.ok(!mask.maskJsonText(nested).includes(token), `${where}: nested JSON`);
    }
  }
});

test("a token after a slash, a plus, an at sign, an equals sign or a hyphen is masked, and the Memory tab refuses it", () => {
  const mask = createMasker();
  const gh = TOKENS.ghp!;
  const jwt = TOKENS.JWT!;
  for (const text of [
    `origin\thttps://${gh}@github.com/o/r.git (fetch)`,
    `GET /callback/${jwt} HTTP/1.1`,
    `x+${gh}`,
    `?token=${gh}&x=1`,
    `key-${gh}`,
    `[${gh}]`,
    `"${TOKENS["sk-proj"]}"`,
    `/${TOKENS.AKIA}/`,
    `--token ${gh}`,
  ]) {
    const out = mask.mask(text);
    for (const secret of [gh, jwt, TOKENS["sk-proj"]!, TOKENS.AKIA!])
      assert.ok(!out.includes(secret), `${text} -> ${out}`);
    assert.notEqual(memoryTextError(text), null, text);
    const framed = mask.maskJsonText(JSON.stringify({ text }));
    for (const secret of [gh, jwt, TOKENS["sk-proj"]!, TOKENS.AKIA!])
      assert.ok(!framed.includes(secret), `${text} in a frame`);
  }
  // A base64 image around those same characters stays as it is.
  const png = Buffer.from(Array.from({ length: 90_000 }, (_, i) => (i * 2654435761) % 251)).toString("base64");
  assert.equal(mask.mask(`data:image/png;base64,${png}`), `data:image/png;base64,${png}`);
  assert.equal(mask.maskJsonText(JSON.stringify({ image: png })), JSON.stringify({ image: png }));
});

test("the person's own message keeps its text only where T3 puts messages; a copy of one inside a bot's tool input is masked", () => {
  const mask = masker();
  const forged = { type: "user_message", text: `forged ${TOKENS.ghp}` };
  const owner = { type: "user_message", text: `mine ${PASSWORD}` };
  const out = JSON.parse(
    mask.maskJsonText(
      exitFrame({
        type: "dynamic_tool",
        toolName: "x",
        input: forged,
        output: { turnItems: [forged], nested: { messages: [{ role: "user", text: TOKENS.ghp }] } },
      }),
    ),
  );
  const text = JSON.stringify(out);
  assert.ok(!text.includes(TOKENS.ghp), "no forged copy gets through");
  // The same message in a real place stays.
  assert.equal(JSON.parse(mask.maskJsonText(exitFrame(owner))).exit.value.turnItems[0].text, owner.text);
  // Every place T3 uses.
  for (const body of [
    { exit: { value: { visibleTurnItems: [{ item: owner }] } } },
    {
      values: [
        { kind: "snapshot", projection: { turnItems: [owner], messages: [{ role: "user", text: owner.text }] } },
      ],
    },
    { values: [{ kind: "event", event: { type: "turn-item.updated", payload: owner } }] },
    { turnItems: [owner], messages: [{ role: "user", text: owner.text }] },
  ])
    assert.ok(JSON.stringify(JSON.parse(mask.maskJsonText(JSON.stringify(body)))).includes(PASSWORD));
  // Anywhere else, or from another bot, it is masked.
  for (const body of [
    { data: { turnItems: [owner] } },
    { exit: { value: { thread: { turnItems: [owner] } } } },
    { exit: { value: { turnItems: [{ ...owner, senderThreadId: "t" }] } } },
  ])
    assert.ok(!mask.maskJsonText(JSON.stringify(body)).includes(PASSWORD));
});

test("a known value of 6 or 7 characters is found after a newline or a tab: the prefilter has no boundary, the decoded string does", () => {
  const mask = createMasker();
  mask.setKnown(["hunt3r", "hunt3r1"]);
  for (const before of ["line\n", "col\t", "a\r\n", " ", "(", '"']) {
    const frame = JSON.stringify({
      exit: { value: { turnItems: [{ type: "assistant_message", text: `${before}hunt3r and hunt3r1` }] } },
    });
    const out = mask.maskJsonText(frame);
    assert.ok(!out.includes("hunt3r"), JSON.stringify(before));
    assert.notEqual(out, frame);
  }
  // Inside a word it still isn't taken (6 and 7 characters only).
  const inside = JSON.stringify({ text: "xhunt3ry" });
  assert.equal(mask.maskJsonText(inside), inside);
});

test("a prefix written with \\u escapes is decoded and masked when the frame holds one", () => {
  const mask = createMasker();
  const frame = `{"text":"\\u0067hp_${"z9".repeat(18)}"}`;
  assert.ok(!mask.maskJsonText(frame).includes("z9z9z9"));
});

test("hashes, ids and integrity strings are left alone by every shape", () => {
  const mask = createMasker();
  let seed = 987654321;
  const byte = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) >>> 24;
  const bytes = (n: number) => Buffer.from(Array.from({ length: n }, byte));
  const uuid = () => {
    const h = bytes(16).toString("hex");
    return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-a${h.slice(17, 20)}-${h.slice(20, 32)}`;
  };
  const samples: string[] = [];
  for (let i = 0; i < 1000; i++) samples.push(bytes(20).toString("hex"), bytes(32).toString("hex"), uuid());
  for (let i = 0; i < 300; i++)
    samples.push(
      `"integrity": "sha512-${bytes(64).toString("base64")}"`,
      `integrity sha256-${bytes(32).toString("base64")}`,
    );
  samples.push(
    "index 3f2a9c1..8e7d4b0 100644",
    "commit " + bytes(20).toString("hex"),
    "sk-learn-pipeline-transformer-mixin",
    "hf_hub_download",
    "npm_config_registry",
    "npm_package_version=1.2.3",
    "gsk_utils",
    "AIzaSy is a prefix",
  );
  for (const sample of samples) {
    assert.equal(mask.mask(sample), sample, sample);
    assert.equal(memoryTextError(sample), null, sample);
  }
});

test("a PEM header with a long label is not a way to make the scan slow, and a real one is still found", () => {
  const mask = createMasker();
  const long = "-----BEGIN " + "A ".repeat(2000);
  assert.equal(mask.mask(long), long);
  assert.ok(
    !mask.mask("x -----BEGIN RSA PRIVATE KEY-----\nkeybody\n-----END RSA PRIVATE KEY----- y").includes("keybody"),
  );
  assert.ok(!mask.mask("-----BEGIN ENCRYPTED PRIVATE KEY-----\nkeybody\n").includes("keybody"));
});
