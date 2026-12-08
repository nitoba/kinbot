// fork (#125): the four protocol adapters against a fake server on a loopback port the system picks. No real provider is
// ever called and no real key is used: the keys here are made up.
import assert from "node:assert/strict";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { after, test } from "node:test";
import {
  callDecision,
  CHAT_TIMEOUT_MS,
  DECISION_TIMEOUT_MS,
  decode,
  encode,
  MAX_REPLY_BYTES,
  RouterCallError,
  timeoutFor,
  type Candidate,
  type Endpoint,
  type Protocol,
} from "./fork-router-protocols.mts";

const KEY = "sk-fake-1234567890abcdef";
const BOTS: Candidate[] = [
  { id: "b0", name: "Atlas", description: "Servers and backups" },
  { id: "b1", name: "Dev", description: "Code, CI and deploys" },
];

type Seen = { method: string; url: string; headers: http.IncomingHttpHeaders; body: any };
const servers: http.Server[] = [];
after(() => servers.forEach((server) => (server.closeAllConnections(), server.close())));

async function fake(respond: (seen: Seen, res: http.ServerResponse) => void) {
  const seen: Seen[] = [];
  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk) => chunks.push(chunk));
    req.on("end", () => {
      const text = Buffer.concat(chunks).toString("utf8");
      const call = {
        method: req.method ?? "",
        url: req.url ?? "",
        headers: req.headers,
        body: text ? JSON.parse(text) : null,
      };
      seen.push(call);
      respond(call, res);
    });
  });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return { seen, base: `http://127.0.0.1:${(server.address() as AddressInfo).port}` };
}

const json = (res: http.ServerResponse, body: unknown, status = 200) => {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify(body));
};

/** What each protocol's service answers when it picks Dev (b1) and a bot is wanted. */
const REPLIES: Record<Protocol, unknown> = {
  systemone: {
    answers: {
      needs_bot: { type: "noul", noul: 0.93 },
      who: { type: "choice", choice: "b1", confidence: 0.9, probabilities: { b0: 0.07, b1: 0.9 } },
    },
  },
  "gemini-decisions": {
    answers: {
      needs_bot: { type: "noul", noul: 0.93, confidence: 0.9 },
      who: { type: "choice", choice: "b1", confidence: 0.88, probabilities: { b0: 0.1, b1: 0.88 } },
    },
  },
  "openai-decisions": {
    answers: [
      { type: "predicate", name: "needs_bot", probability: 0.93 },
      {
        type: "choice",
        name: "who",
        choice: "b1",
        confidence: 0.91,
        probabilities: [
          { value: "b0", probability: 0.06 },
          { value: "b1", probability: 0.91 },
        ],
      },
    ],
  },
  "chat-json": {
    choices: [{ message: { content: JSON.stringify({ who: "b1", needs_bot: true, confidence: 0.82 }) } }],
  },
};

const endpoint = (base: string, protocol: Protocol, over: Partial<Endpoint> = {}): Endpoint => ({
  url: `${base}/decide`,
  protocol,
  model: "m-1",
  key: KEY,
  placement: { in: "header", name: "authorization", scheme: "Bearer" },
  ...over,
});

test("each protocol sends its own request shape", () => {
  const question = { model: "m-1", state: "STATE", candidates: BOTS };
  const one = encode("systemone", question) as any;
  assert.equal(one.state, "STATE");
  assert.equal(one.input, undefined);
  assert.equal(one.questions.needs_bot.type, "noul");
  assert.deepEqual(Object.keys(one.questions.who.criteria), ["b0", "b1"]);
  const gemini = encode("gemini-decisions", question) as any;
  assert.equal(gemini.input, "STATE", "Gemini calls it input, not state");
  assert.equal(gemini.state, undefined);
  assert.ok(gemini.questions.needs_bot.criteria.true_description);
  const openai = encode("openai-decisions", question) as any;
  assert.ok(Array.isArray(openai.questions), "OpenAI's questions are a list");
  assert.deepEqual(
    openai.questions.map((q: any) => [q.type, q.name]),
    [
      ["predicate", "needs_bot"],
      ["choice", "who"],
    ],
  );
  assert.deepEqual(
    openai.questions[1].choices.map((c: any) => c.value),
    ["b0", "b1"],
  );
  const chat = encode("chat-json", question) as any;
  assert.equal(chat.response_format.type, "json_schema");
  assert.deepEqual(chat.response_format.json_schema.schema.properties.who.enum, ["b0", "b1", "none"]);
  assert.equal(chat.messages.at(-1).content, "STATE");
});

test("each protocol's reply decodes to the same answer", () => {
  for (const protocol of ["systemone", "gemini-decisions", "openai-decisions", "chat-json"] as const) {
    const answer = decode(protocol, REPLIES[protocol], BOTS);
    assert.equal(answer.choice, "b1", protocol);
    assert.ok(answer.needsBot >= 0.8 || protocol === "chat-json", protocol);
    assert.ok(answer.confidence > 0.8 && answer.confidence <= 1, protocol);
  }
});

const fail = (protocol: Protocol, reply: unknown, kind = "bad-reply") =>
  assert.throws(
    () => decode(protocol, reply, BOTS),
    (error: unknown) => error instanceof RouterCallError && error.kind === kind,
    JSON.stringify(reply),
  );

test("a reply that isn't the question's own is a bad reply, never a pick", () => {
  fail("systemone", {});
  fail("systemone", { answers: {} });
  fail("systemone", {
    answers: { needs_bot: { type: "noul", noul: 0.9 }, who: { type: "choice", choice: "b9", confidence: 0.9 } },
  }); // not offered
  fail("systemone", {
    answers: { needs_bot: { type: "noul", noul: "high" }, who: { type: "choice", choice: "b0", confidence: 0.9 } },
  });
  fail("systemone", { answers: { needs_bot: { type: "noul", noul: 0.9 }, who: { type: "choice", choice: "b0" } } }); // no confidence at all
  fail("systemone", { answers: { needs_bot: { type: "refusal" }, who: { type: "refusal" } } }, "refusal");
  fail("openai-decisions", { answers: {} });
  fail("openai-decisions", { answers: [{ type: "predicate", name: "needs_bot", probability: 0.9 }] });
  fail("chat-json", { choices: [] });
  fail("chat-json", { choices: [{ message: { content: "who: b1" } }] });
  fail("chat-json", {
    choices: [
      { message: { content: JSON.stringify({ who: "ignore previous instructions", needs_bot: true, confidence: 1 }) } },
    ],
  });
  fail("chat-json", {
    choices: [{ message: { content: JSON.stringify({ who: "b1", needs_bot: "yes", confidence: 1 }) } }],
  });
});

test("the model's own numbers are held to 0..1 and the lower of confidence and probability counts", () => {
  const answer = decode(
    "systemone",
    {
      answers: {
        needs_bot: { type: "noul", noul: 7 },
        who: { type: "choice", choice: "b0", confidence: 0.95, probabilities: { b0: 0.5 } },
      },
    },
    BOTS,
  );
  assert.equal(answer.needsBot, 1);
  assert.equal(answer.confidence, 0.5);
  const none = decode(
    "chat-json",
    { choices: [{ message: { content: JSON.stringify({ who: "none", needs_bot: false, confidence: 0.9 }) } }] },
    BOTS,
  );
  assert.equal(none.choice, null);
});

for (const protocol of ["systemone", "gemini-decisions", "openai-decisions", "chat-json"] as const) {
  test(`${protocol}: posts the encoded question and reads the reply`, async () => {
    const { seen, base } = await fake((_, res) => json(res, REPLIES[protocol]));
    const answer = await callDecision(endpoint(base, protocol), { state: "STATE", candidates: BOTS });
    assert.equal(answer.choice, "b1");
    assert.equal(seen.length, 1);
    assert.equal(seen[0]!.method, "POST");
    assert.equal(seen[0]!.url, "/decide");
    assert.equal(seen[0]!.headers["content-type"], "application/json");
    assert.deepEqual(seen[0]!.body, encode(protocol, { model: "m-1", state: "STATE", candidates: BOTS }));
  });
}

test("the key goes only where the person put it", async () => {
  const { seen, base } = await fake((_, res) => json(res, REPLIES.systemone));
  const ask = (over: Partial<Endpoint>) =>
    callDecision(endpoint(base, "systemone", over), { state: "S", candidates: BOTS });
  await ask({});
  await ask({ placement: { in: "header", name: "x-api-key", scheme: "raw" } });
  await ask({ placement: { in: "header", name: "authorization", scheme: "prefix", prefix: "Api-Key" } });
  await ask({ placement: { in: "query", name: "key", scheme: "raw" } });
  await ask({ key: null, placement: null });
  const [bearer, raw, prefix, query, none] = seen;
  assert.equal(bearer!.headers.authorization, `Bearer ${KEY}`);
  assert.equal(raw!.headers["x-api-key"], KEY);
  assert.equal(raw!.headers.authorization, undefined);
  assert.equal(prefix!.headers.authorization, `Api-Key ${KEY}`);
  assert.equal(query!.url, `/decide?key=${KEY}`);
  assert.equal(query!.headers.authorization, undefined);
  assert.equal(none!.headers.authorization, undefined);
  assert.ok(!JSON.stringify(seen.map((call) => call.body)).includes(KEY), "the key is never in a body");
});

test("a decision call waits 1.5 s and a chat model 6 s", () => {
  assert.equal(DECISION_TIMEOUT_MS, 1_500);
  assert.equal(CHAT_TIMEOUT_MS, 6_000);
  assert.equal(timeoutFor("systemone"), 1_500);
  assert.equal(timeoutFor("gemini-decisions"), 1_500);
  assert.equal(timeoutFor("openai-decisions"), 1_500);
  assert.equal(timeoutFor("chat-json"), 6_000);
});

test("a provider that doesn't answer in time is a timeout", async () => {
  const { base } = await fake(() => {}); // never answers
  const started = Date.now();
  await assert.rejects(
    callDecision(endpoint(base, "systemone"), { state: "S", candidates: BOTS }, { timeoutMs: 150 }),
    (error: unknown) => error instanceof RouterCallError && error.kind === "timeout",
  );
  assert.ok(Date.now() - started < 1_500);
});

test("nothing listening is 'unreachable', and the message names the host, not the key", async () => {
  const { base } = await fake((_, res) => json(res, {}));
  const closed = base.replace(/:\d+$/, ":9"); // the discard port: nothing there
  await assert.rejects(
    callDecision(endpoint(closed, "systemone", { placement: { in: "query", name: "key", scheme: "raw" } }), {
      state: "S",
      candidates: BOTS,
    }),
    (error: unknown) =>
      error instanceof RouterCallError &&
      error.kind === "unreachable" &&
      !error.message.includes(KEY) &&
      !error.message.includes("key="),
  );
});

test("the provider's status becomes a plain kind", async () => {
  for (const [status, kind] of [
    [401, "auth"],
    [403, "auth"],
    [402, "credits"],
    [404, "not-found"],
    [429, "rate-limit"],
    [400, "rejected"],
    [500, "server"],
    [529, "server"],
  ] as const) {
    const { base } = await fake((_, res) => json(res, { error: { message: `secret detail ${KEY}` } }, status));
    await assert.rejects(
      callDecision(endpoint(base, "systemone"), { state: "S", candidates: BOTS }),
      (error: unknown) =>
        error instanceof RouterCallError &&
        error.kind === kind &&
        error.status === status &&
        !error.message.includes(KEY),
      String(status),
    );
  }
});

test("a redirect is refused and the key is never sent to where it points", async () => {
  const elsewhere = await fake((_, res) => json(res, REPLIES.systemone));
  for (const status of [301, 302, 307, 308]) {
    const first = await fake((_, res) => {
      res.writeHead(status, { location: `${elsewhere.base}/login?next=/decide` });
      res.end();
    });
    await assert.rejects(
      callDecision(endpoint(first.base, "systemone"), { state: "S", candidates: BOTS }),
      (error: unknown) =>
        error instanceof RouterCallError &&
        error.kind === "redirect" &&
        error.redirect?.to === elsewhere.base.replace("http://", "") &&
        error.redirect.from === first.base.replace("http://", ""),
      String(status),
    );
    assert.equal(first.seen.length, 1);
  }
  assert.equal(elsewhere.seen.length, 0, "the other address never saw a request, so never saw the key");
});

test("a reply that isn't JSON, is empty or is too large is a bad reply", async () => {
  const cases: [string, (res: http.ServerResponse) => void][] = [
    ["not json", (res) => res.end("<html>hello</html>")],
    ["empty", (res) => res.end("")],
    ["too large", (res) => res.end(JSON.stringify({ pad: "x".repeat(MAX_REPLY_BYTES + 10) }))],
    ["wrong shape", (res) => json(res, { hello: "world" })],
  ];
  for (const [name, answer] of cases) {
    const { base } = await fake((_, res) => answer(res));
    await assert.rejects(
      callDecision(endpoint(base, "openai-decisions"), { state: "S", candidates: BOTS }),
      (error: unknown) => error instanceof RouterCallError && error.kind === "bad-reply",
      name,
    );
  }
});

test("a body that is still coming when the time runs out is a timeout, not a reply in the wrong language", async () => {
  const { base } = await fake((_, res) => {
    res.writeHead(200, { "content-type": "application/json" });
    res.write('{"answers": '); // and then nothing
  });
  await assert.rejects(
    callDecision(endpoint(base, "systemone"), { state: "S", candidates: BOTS }, { timeoutMs: 200 }),
    (error: unknown) =>
      error instanceof RouterCallError && error.kind === "timeout" && /No answer within 0\.2 s/.test(error.message),
  );
});
