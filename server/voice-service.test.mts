// (#75) The OpenAI-compatible transcription service behind Settings › Voice. A fake service stands in for every
// provider (no real service is ever called, no real key is ever used). The key is never in a response or in the file in
// the clear, a failed test saves nothing and says in plain words what the service answered, and a redirect is not followed.
import assert from "node:assert/strict";
import http from "node:http";
import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { createVoiceRoutes, parseHint } from "./voice-routes.mts";
import { isPrivateAddress } from "../shared/private-host.mts";
import { createVoiceService, MAX_TEXT, parseDraft, parseServiceAddress, silentWav } from "./voice-service.mts";

const KEY = "sk-fake-voice-0123456789abcdef3f9a";
const servers: http.Server[] = [];
after(() => servers.forEach((server) => (server.closeAllConnections(), server.close())));

const listen = async (handler: http.RequestListener, host = "127.0.0.1") => {
  const server = http.createServer(handler);
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, host, resolve));
  return `http://${host}:${(server.address() as AddressInfo).port}`;
};

type Mode =
  "good" | "slow" | "redirect" | "html" | "no-text" | "limit" | "boom" | "no-model" | "huge" | "long" | "plain-json";
type Seen = { url: string; auth?: string; fields: Record<string, string>; fileBytes: number };

/** A service that answers like OpenAI's /audio/transcriptions: Bearer KEY, a multipart form, {"text": …}. */
async function fakeService(mode: () => Mode = () => "good", { path: where = "/v1" }: { path?: string } = {}) {
  const seen: Seen[] = [];
  const base = await listen(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    const body = Buffer.concat(chunks);
    const form = await new Response(body, { headers: { "content-type": String(req.headers["content-type"] ?? "") } })
      .formData()
      .catch(() => null);
    const fields: Record<string, string> = {};
    let fileBytes = 0;
    for (const [name, value] of form?.entries() ?? []) {
      if (typeof value === "string") fields[name] = value;
      else fileBytes = value.size;
    }
    seen.push({ url: req.url ?? "", auth: req.headers.authorization, fields, fileBytes });
    const json = (status: number, payload: unknown) => (
      res.writeHead(status, { "content-type": "application/json" }),
      res.end(JSON.stringify(payload))
    );
    if (req.url !== `${where}/audio/transcriptions`) return json(404, { error: { message: "Not found" } });
    const m = mode();
    if (m === "slow") return;
    if (m === "redirect") return void (res.writeHead(302, { location: "http://127.0.0.1:9/login" }), res.end());
    if (m === "html") return void (res.writeHead(200, { "content-type": "text/html" }), res.end("<html>hello</html>"));
    if (req.headers.authorization !== `Bearer ${KEY}`)
      return json(401, { error: { message: `Incorrect API key provided: ${KEY}` } });
    if (m === "no-model") return json(404, { error: { message: "The model `x` does not exist" } });
    if (m === "limit") return json(429, { error: { message: "quota" } });
    if (m === "boom") return json(502, {});
    if (m === "no-text") return json(200, { ok: true });
    if (m === "huge") return json(200, { text: "x".repeat(2 * 1024 * 1024) });
    if (m === "long") return json(200, { text: "palavra ".repeat(6000) });
    if (m === "plain-json")
      return void (res.writeHead(200, { "content-type": "text/plain" }), res.end('{"text":"ok"}'));
    return json(200, { text: "faz o deploy do branch main" });
  });
  return { base: `${base}${where}`, seen };
}

const collect = async (req: AsyncIterable<unknown>) => {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk as Buffer);
  return Buffer.concat(chunks);
};

async function scratch() {
  const dir = await mkdtemp(path.join(tmpdir(), "voice-service-"));
  const file = path.join(dir, "voice-service.json");
  const keyFile = path.join(dir, ".vault-key");
  const make = (extra: Partial<Parameters<typeof createVoiceService>[0]> = {}) =>
    createVoiceService({ file, keyFile, warn: () => {}, ...extra });
  return { dir, file, keyFile, make, done: () => rm(dir, { recursive: true, force: true }) };
}
const exists = (file: string) =>
  stat(file).then(
    () => true,
    () => false,
  );

test("an address is cut back to the folder the routes sit in, and only a safe one is taken", () => {
  assert.equal(parseServiceAddress("https://api.groq.com/openai/v1"), "https://api.groq.com/openai/v1");
  assert.equal(parseServiceAddress("https://api.groq.com/openai/v1/"), "https://api.groq.com/openai/v1");
  assert.equal(parseServiceAddress("https://api.example.com/v1/audio/transcriptions"), "https://api.example.com/v1");
  assert.equal(parseServiceAddress("https://api.example.com/v1?x=1#y"), "https://api.example.com/v1");
  assert.equal(parseServiceAddress("http://localhost:8000/v1"), "http://localhost:8000/v1");
  assert.throws(() => parseServiceAddress("api.example.com/v1"), /whole address/);
  assert.throws(() => parseServiceAddress("ftp://example.com"), /https/);
  assert.throws(() => parseServiceAddress("http://api.example.com/v1"), /https/);
  assert.throws(() => parseServiceAddress("https://user:pass@example.com/v1"), /user or password/);
  assert.throws(() => parseServiceAddress("http://169.254.169.254/latest"), /isn't a transcription service/);
  assert.throws(() => parseServiceAddress("https://metadata.google.internal/v1"), /isn't a transcription service/);
  assert.throws(() => parseServiceAddress(""), /whole address/);
});

test("a draft needs an address; the model defaults and the key may be blank", () => {
  assert.deepEqual(parseDraft({ url: "https://x.example.com/v1" }), {
    url: "https://x.example.com/v1",
    model: "whisper-1",
    key: null,
  });
  assert.equal(
    parseDraft({ url: "https://x.example.com/v1", model: " whisper-large-v3-turbo ", apiKey: ` ${KEY} ` }).key,
    KEY,
  );
  assert.throws(() => parseDraft({ url: "https://x.example.com/v1", apiKey: "has space" }), /API key/);
  assert.throws(() => parseDraft({ url: "https://x.example.com/v1", model: "a\nb" }), /model name/);
});

test("Test & save calls the service, saves it, and the key is only ever in the sealed file", async () => {
  const s = await scratch();
  try {
    const service = await fakeService();
    const store = s.make();
    const answer = await store.save({ url: service.base, model: "whisper-large-v3-turbo", key: KEY });
    assert.equal(answer.saved, true);
    assert.ok(answer.result.ok);
    assert.equal(service.seen.length, 1);
    assert.equal(service.seen[0]!.auth, `Bearer ${KEY}`);
    assert.equal(service.seen[0]!.fields.model, "whisper-large-v3-turbo");
    assert.ok(service.seen[0]!.fileBytes > 1000, "a recording was sent");
    const view = store.view();
    assert.deepEqual(
      { ...view, lastTest: undefined, url: undefined, host: undefined },
      {
        configured: true,
        enabled: true,
        url: undefined,
        host: undefined,
        model: "whisper-large-v3-turbo",
        keyLast4: "3f9a",
        lastTest: undefined,
      },
    );
    assert.ok(view.lastTest && view.lastTest.ms >= 0);
    // The page's whole view, and the file on disk, never hold the key.
    assert.ok(!JSON.stringify(answer).includes(KEY.slice(0, -4)), "the response has no key");
    const onDisk = await readFile(s.file, "utf8");
    assert.ok(
      !onDisk.includes(KEY) && !onDisk.includes("sk-fake") && !onDisk.includes("3f9a".repeat(2)),
      "the key is sealed",
    );
    assert.match(onDisk, /"keyLast4": "3f9a"/, "beside the seal only the last four");
    if (process.platform !== "win32")
      assert.equal((await stat(s.file)).mode & 0o077, 0, "the file is private to the user");
    // A fresh process reads it back and can still use it.
    const again = s.make();
    assert.equal(again.view().keyLast4, "3f9a");
    assert.equal(await again.usable(), true);
  } finally {
    await s.done();
  }
});

test("a failed test saves nothing and says in plain words what the service answered", async () => {
  const s = await scratch();
  try {
    let mode: Mode = "good";
    const service = await fakeService(() => mode);
    const store = s.make({ testTimeoutMs: 300 });
    const cases: [Mode | "wrong-key", RegExp, string][] = [
      ["wrong-key", /answered 401: the key was refused/, "key"],
      ["no-model", /doesn't know the model/, "model"],
      ["limit", /answered 429.*limiting requests/, "limit"],
      ["boom", /answered 502.*problem on its side/, "server"],
      ["html", /not like an OpenAI-compatible transcription service/, "format"],
      ["no-text", /no text in the reply/, "format"],
      ["slow", /took too long/, "timeout"],
      ["redirect", /redirected the request somewhere else/, "redirect"],
    ];
    for (const [what, words, kind] of cases) {
      mode = what === "wrong-key" ? "good" : what;
      const draft = { url: service.base, model: "m", key: what === "wrong-key" ? "sk-the-wrong-key-0000" : KEY };
      const answer = await store.save(draft);
      assert.equal(answer.saved, false, what);
      assert.ok(!answer.result.ok);
      if (!answer.result.ok) {
        assert.match(answer.result.message, words, what);
        assert.equal(answer.result.kind, kind, what);
        assert.ok(
          !answer.result.message.includes(KEY) && !answer.result.message.includes("sk-"),
          "no key in the words",
        );
      }
      assert.equal(await exists(s.file), false, `${what}: nothing was saved`);
      assert.equal(store.view().configured, false);
    }
    // A wrong address on a real host answers 404; a closed port is "nothing is listening".
    const wrongPath = await store.save({ url: `${service.base}/nope`, model: "m", key: KEY });
    assert.ok(
      !wrongPath.result.ok &&
        /nothing is at that address/.test(wrongPath.result.message) &&
        wrongPath.result.kind === "not-found",
    );
    const gone = await fakeService();
    servers.at(-1)!.closeAllConnections();
    await new Promise((resolve) => servers.at(-1)!.close(resolve));
    const closed = await store.save({ url: gone.base, model: "m", key: KEY });
    assert.ok(
      !closed.result.ok && /Nothing is listening at 127\.0\.0\.1:\d+/.test(closed.result.message),
      JSON.stringify(closed.result),
    );
    assert.equal(await exists(s.file), false);
  } finally {
    await s.done();
  }
});

test("a reply is read to a cap: a huge one is a failure, a long transcript is cut, and it must say it is JSON", async () => {
  const s = await scratch();
  try {
    let mode: Mode = "huge";
    const service = await fakeService(() => mode);
    const store = s.make();
    const huge = await store.test({ url: service.base, model: "m", key: KEY });
    assert.ok(!huge.ok && huge.kind === "format", JSON.stringify(huge));
    mode = "plain-json";
    const plain = await store.test({ url: service.base, model: "m", key: KEY });
    assert.ok(!plain.ok && /isn't JSON/.test(plain.message));
    mode = "good";
    await store.save({ url: service.base, model: "m", key: KEY });
    mode = "long";
    const text = await store.transcribe(silentWav(1), { mode: "mixed" });
    assert.equal(text.length, MAX_TEXT, "the transcript is cut at the cap");
  } finally {
    await s.done();
  }
});

test("a service on the home network may take no key; a public one may not (the rule is shared with the page)", () => {
  for (const host of ["192.168.1.5", "172.20.0.1", "10.0.0.2", "100.100.1.1", "localhost", "[::1]", "nas.local"])
    assert.equal(isPrivateAddress(host), true, host);
  for (const host of ["8.8.8.8", "172.32.0.1", "api.groq.com", "192.169.0.1"])
    assert.equal(isPrivateAddress(host), false, host);
});

test("a redirect is not followed: the key goes to the address typed and to no other", async () => {
  const s = await scratch();
  try {
    const elsewhere = await fakeService();
    const redirector = await listen(
      (_req, res) => (res.writeHead(307, { location: `${elsewhere.base}/audio/transcriptions` }), res.end()),
    );
    const answer = await s.make().test({ url: `${redirector}/v1`, model: "m", key: KEY });
    assert.ok(!answer.ok && answer.kind === "redirect");
    assert.equal(elsewhere.seen.length, 0, "the other address never heard from us");
  } finally {
    await s.done();
  }
});

test("editing keeps the saved key for the same address only; another address asks for it again", async () => {
  const s = await scratch();
  try {
    const service = await fakeService();
    const store = s.make();
    await store.save({ url: service.base, model: "a", key: KEY });
    const same = await store.save({ url: service.base, model: "b", key: null });
    assert.equal(same.saved, true);
    assert.equal(service.seen.at(-1)!.auth, `Bearer ${KEY}`);
    assert.equal(store.view().model, "b");
    assert.equal(store.view().keyLast4, "3f9a");
    // Another address is another place for the key: it is asked for again, not reused.
    const publicOne = await store.test({ url: "https://api.example.invalid/v1", model: "b", key: null });
    assert.ok(!publicOne.ok && publicOne.kind === "key-missing");
  } finally {
    await s.done();
  }
});

test("a service on this computer may take no key; none is sent", async () => {
  const s = await scratch();
  try {
    const seen: (string | undefined)[] = [];
    const base = await listen((req, res) => {
      seen.push(req.headers.authorization);
      req.resume();
      req.on("end", () => (res.writeHead(200, { "content-type": "application/json" }), res.end('{"text":"ok"}')));
    });
    const store = s.make();
    const answer = await store.save({ url: `${base}/v1`.replace("/v1", "") + "/v1", model: "whisper-1", key: null });
    assert.equal(answer.saved, true);
    assert.deepEqual(seen, [undefined]);
    assert.equal(store.view().keyLast4, null);
    assert.equal(await s.make().usable(), true);
  } finally {
    await s.done();
  }
});

test("dictation sends the language and a prompt that keeps the English terms", async () => {
  const s = await scratch();
  try {
    const service = await fakeService();
    const store = s.make();
    await store.save({ url: service.base, model: "whisper-1", key: KEY });
    service.seen.length = 0;
    const wav = silentWav(1);
    assert.equal(
      await store.transcribe(wav, { mode: "mixed", hint: ["run_quality", "deployCheck"] }),
      "faz o deploy do branch main",
    );
    const mixed = service.seen[0]!.fields;
    assert.equal(mixed.language, "pt");
    assert.match(mixed.prompt!, /português/i);
    assert.match(mixed.prompt!, /deploy/);
    assert.match(mixed.prompt!, /run_quality/, "words from the bot's replies go in");
    await store.transcribe(wav, { mode: "en" });
    assert.equal(service.seen[1]!.fields.language, "en");
    assert.equal(service.seen[1]!.fields.prompt, undefined);
    await store.transcribe(wav, { mode: "pt" });
    assert.equal(service.seen[2]!.fields.language, "pt");
    assert.doesNotMatch(service.seen[2]!.fields.prompt!, /deploy/);
    // An older General › Voice language in another language is told as it is, with no hint of English terms.
    await store.transcribe(wav, { mode: "pt", lang: "es-ES" });
    assert.equal(service.seen[3]!.fields.language, "es");
    assert.equal(service.seen[3]!.fields.prompt, undefined);
    await store.transcribe(wav, { mode: "mixed", lang: "pt-BR", hint: [] });
    assert.equal(service.seen[4]!.fields.language, "pt");
    assert.match(service.seen[4]!.fields.prompt!, /deploy/, "Portuguese keeps the mixed prompt");
  } finally {
    await s.done();
  }
});

test("off means this device: the setup and its key stay, and dictation isn't sent", async () => {
  const s = await scratch();
  try {
    const service = await fakeService();
    const store = s.make();
    await assert.rejects(() => store.setEnabled(true), /Set the service up first/);
    await store.save({ url: service.base, model: "whisper-1", key: KEY });
    assert.equal((await store.setEnabled(false)).enabled, false);
    assert.equal(await store.usable(), false);
    await assert.rejects(() => store.transcribe(silentWav(1), { mode: "mixed" }), /isn't set up/);
    assert.equal((await store.setEnabled(true)).enabled, true);
    assert.equal(await store.usable(), true);
    assert.equal(s.make().view().keyLast4, "3f9a");
    await store.remove();
    assert.equal(store.view().configured, false);
    assert.equal(await store.usable(), false);
    assert.ok(!(await readFile(s.file, "utf8")).includes('sealed": {'), "the seal is gone");
  } finally {
    await s.done();
  }
});

test("dictation failures are plain words too, and a bad recording is refused before the service hears it", async () => {
  const s = await scratch();
  try {
    let mode: Mode = "good";
    const service = await fakeService(() => mode);
    const store = s.make();
    await store.save({ url: service.base, model: "whisper-1", key: KEY });
    service.seen.length = 0;
    mode = "limit";
    await assert.rejects(
      () => store.transcribe(silentWav(1), { mode: "mixed" }),
      (error: any) => error.status === 502 && /429/.test(error.message),
    );
    await assert.rejects(
      () => store.transcribe(Buffer.from("not a wav"), { mode: "mixed" }),
      (error: any) => error.status === 415,
    );
    await assert.rejects(
      () => store.transcribe(Buffer.alloc(0), { mode: "mixed" }),
      (error: any) => error.status === 413,
    );
    assert.equal(service.seen.length, 1, "only the real recording was sent");
  } finally {
    await s.done();
  }
});

test("the service's files are in the keys' folder list the isolation wrapper hides", async () => {
  const { APP_KEY_FILES } = await import("./app-keys.mts");
  assert.ok(APP_KEY_FILES.includes("voice-service.json" as never));
});

test("a seal that won't open (the vault key changed) is configured but not usable, never half used", async () => {
  const s = await scratch();
  try {
    const service = await fakeService();
    await s.make().save({ url: service.base, model: "whisper-1", key: KEY });
    await rm(s.keyFile);
    const moved = s.make();
    assert.equal(moved.view().configured, true);
    assert.equal(await moved.usable(), false);
    assert.equal(
      (await moved.test({ url: service.base, model: "whisper-1", key: null })).ok,
      false,
      "the key isn't guessed",
    );
  } finally {
    await s.done();
  }
});

test("beforeWrite runs before every write, and a refusal writes nothing", async () => {
  const s = await scratch();
  try {
    const service = await fakeService();
    let refused = true;
    const store = s.make({
      beforeWrite: () => {
        if (refused) throw new Error("keys folder changed");
      },
    });
    await assert.rejects(() => store.save({ url: service.base, model: "m", key: KEY }), /keys folder changed/);
    assert.equal(await exists(s.file), false);
    refused = false;
    assert.equal((await store.save({ url: service.base, model: "m", key: KEY })).saved, true);
  } finally {
    await s.done();
  }
});

test("the hint is a short list of names, never a sentence", () => {
  assert.deepEqual(parseHint("run_quality,deployCheck, a, ,bad word,x".concat(",ok-name")), [
    "run_quality",
    "deployCheck",
    "ok-name",
  ]);
  assert.deepEqual(parseHint(null), []);
  assert.equal(parseHint(Array.from({ length: 100 }, (_, i) => `name${i}`).join(",")).length, 40);
});

test("the routes: a key is never in a response, a wrong key saves nothing, and audio goes through only with the service on", async () => {
  const s = await scratch();
  try {
    const service = await fakeService();
    const store = s.make();
    const routes = createVoiceRoutes({
      service: store,
      send: (res, status, body, headers) => (
        res.writeHead(status, { "content-type": "application/json", ...headers }),
        res.end(JSON.stringify(body))
      ),
      readBody: async (req) => JSON.parse((await collect(req)).toString("utf8") || "null"),
      readRaw: collect,
      requireJson: (req) => {
        if (!/json/.test(String(req.headers["content-type"]))) throw Object.assign(new Error("json"), { status: 415 });
      },
      checkOrigin: (req) => req.headers.origin !== "https://evil.example",
    });
    const gateway = await listen(async (req, res) => {
      const url = new URL(req.url ?? "/", "http://x");
      if (await routes.handle(req, res, url)) return;
      res.writeHead(404);
      res.end();
    });
    const call = async (method: string, where: string, body?: unknown, headers: Record<string, string> = {}) => {
      const res = await fetch(gateway + where, {
        method,
        headers: body instanceof Uint8Array ? headers : { "content-type": "application/json", ...headers },
        body: body === undefined ? undefined : body instanceof Uint8Array ? (body as any) : JSON.stringify(body),
      });
      return { status: res.status, body: await res.json().catch(() => null), text: "" };
    };
    assert.deepEqual((await call("GET", "/api/voice/service")).body.configured, false);
    const bad = await call("PUT", "/api/voice/service", {
      url: service.base,
      model: "m",
      apiKey: "sk-wrong-key-123456",
    });
    assert.equal(bad.status, 200);
    assert.equal(bad.body.saved, false);
    assert.match(bad.body.result.message, /401: the key was refused/);
    assert.equal((await call("GET", "/api/voice/service")).body.configured, false);
    const good = await call("PUT", "/api/voice/service", {
      url: service.base,
      model: "whisper-large-v3-turbo",
      apiKey: KEY,
    });
    assert.equal(good.body.saved, true);
    assert.equal(good.body.service.keyLast4, "3f9a");
    assert.ok(!JSON.stringify(good.body).includes(KEY.slice(0, 20)));
    assert.ok(!JSON.stringify((await call("GET", "/api/voice/service")).body).includes("sk-fake"));
    assert.equal(
      (await call("PUT", "/api/voice/service", { url: service.base }, { origin: "https://evil.example" })).status,
      403,
    );
    assert.equal((await call("POST", "/api/voice/service/test", { url: "ftp://x" })).status, 400);
    // Audio: wav only, a known mode.
    const wav = new Uint8Array(silentWav(1));
    const ok = await call("POST", "/api/voice/service/transcribe?mode=mixed&hint=deployCheck", wav, {
      "content-type": "audio/wav",
    });
    assert.deepEqual(ok.body, { text: "faz o deploy do branch main" });
    assert.equal(
      (await call("POST", "/api/voice/service/transcribe?mode=klingon", wav, { "content-type": "audio/wav" })).status,
      400,
    );
    assert.equal(
      (await call("POST", "/api/voice/service/transcribe", wav, { "content-type": "text/plain" })).status,
      415,
    );
    assert.equal((await call("PATCH", "/api/voice/service", { enabled: false })).body.enabled, false);
    assert.equal(
      (await call("POST", "/api/voice/service/transcribe", wav, { "content-type": "audio/wav" })).status,
      409,
    );
    assert.equal((await call("PATCH", "/api/voice/service", { enabled: "yes" })).status, 400);
    assert.equal((await call("DELETE", "/api/voice/service")).body.configured, false);
  } finally {
    await s.done();
  }
});
