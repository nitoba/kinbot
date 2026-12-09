// fork (#67): the mask that keeps a secret out of the chat, the audit and the logs, on its own, through the T3 proxy (HTTP and socket),
// and in the audit store.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { WebSocket, WebSocketServer } from "ws";
import { secretMark, splitSecretMarks } from "../shared/fork-secret-mark.mts";
import { createDatabase } from "./db.mts";
import { createMasker, maskableValue } from "./fork-secret-mask.mts";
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
    "sk-proj-" + "a".repeat(24),
    "eyJhbGciOiJI.eyJzdWIiOiIx.SflKxwRJSMeKKF2QT4",
    "Bearer " + "x".repeat(24),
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
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
