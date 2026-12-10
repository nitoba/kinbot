// (#180) The doors text leaves the gateway through besides the chat socket, each with a Vault value and a token a bot wrote: they
// reach the page or the phone as a mark. And the Projects board, which the page saves whole, never gets a mark saved over a secret.
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { generateVAPIDKeys } from "web-push";
import { splitSecretMarks } from "../shared/secret-mark.mts";
import { createMemoryRoutes } from "./memory-routes.mts";
import { createBotRoutes } from "./routes/bots.mts";
import { createProjectRoutes } from "./projects-routes.mts";
import { createProjects } from "./projects.mts";
import { createRoutineHistoryRoutes } from "./routine-history.mts";
import { realT3 } from "../scripts/t3-methods.mts";
import { createPushStore } from "./push.mts";
import { createMasker } from "./secret-mask.mts";
import { PREVIEW_HEADER, proxyT3 } from "./t3-proxy.mts";
import { createThreadPreviews } from "./thread-meta.mts";

const PASSWORD = "Tr0ub4dor&3-bank";
const TOKEN = `ghp_${"Q7xZ2kLm9P".repeat(3)}abcdef`;
const masker = () => {
  const mask = createMasker();
  mask.setKnown([PASSWORD]);
  return mask;
};
const marked = (text: string) => splitSecretMarks(text).some((part) => "secret" in part);
/** No six characters in a row of the token past its prefix, and no Vault value. */
const clean = (text: string) =>
  !text.includes(PASSWORD) &&
  Array.from({ length: TOKEN.length - 9 }, (_, at) => TOKEN.slice(4 + at, 10 + at)).every(
    (piece) => !text.includes(piece),
  );
/** A request to a route's `handle`, its body read already. */
const request = (method: string, body?: unknown) => ({ method, headers: {}, body, on() {} }) as never;
const listen = (server: http.Server) =>
  new Promise<number>((resolve) =>
    server.listen(0, "127.0.0.1", () => resolve((server.address() as AddressInfo).port)),
  );

test("a push says a mark, also for a token its caller cut to fit", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "kb-push-mask-"));
  try {
    const sent: string[] = [];
    const store = createPushStore({
      file: path.join(dir, "push.json"),
      generateKeys: generateVAPIDKeys,
      sender: async (_subscription, payload) => void sent.push(String(payload)),
      mask: masker().maskNotice,
    });
    await store.subscribe({
      endpoint: "https://push.example/sub/1",
      keys: { p256dh: "p256dh-value-1234567890", auth: "auth-value-1234" },
    });
    await store.send({ title: "Atlas", body: `logged in with ${PASSWORD}`, tag: "a", url: "/" });
    await store.send({ title: "Atlas", body: `the token is ${TOKEN.slice(0, 22)}…`, tag: "b", url: "/" });
    assert.equal(sent.length, 2);
    for (const payload of sent) assert.ok(clean(payload), payload);
    assert.ok(marked(JSON.parse(sent[0]!).body));
    assert.equal(JSON.parse(sent[1]!).body, "the token is …");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("a chat preview is masked before it is cut, and a reply still streaming is held", async () => {
  const mask = masker();
  let text = `${"word ".repeat(37)}${TOKEN} and more`; // the token crosses the 200th character
  let streaming = false;
  const previews = createThreadPreviews({
    nameFor: async () => () => null,
    projection: async () => ({
      turnItems: [{ ordinal: 1, type: "assistant_message", startedAt: "2026-12-09T10:00:00.000Z", text, streaming }],
    }),
    mask: mask.maskValue,
    hold: mask.holdTail,
  });
  const cut = (await previews({ "thread-a": "1" }))["thread-a"]!.text;
  assert.ok(clean(cut), cut);
  assert.ok(cut.length <= 200 && !cut.includes("⟦"), "cut before the mark, not through it");
  text = `Here: ${TOKEN.slice(0, 20)}`;
  streaming = true;
  const live = (await previews({ "thread-a": "2" }))["thread-a"]!.text;
  assert.equal(live, "Here:");
});

test("the Memory tab's search hits and pages are masked", async () => {
  const mask = masker();
  const routes = createMemoryRoutes({
    search: {
      search: async () => ({
        // The word that was found splits the token in two pieces.
        hits: [
          {
            path: "bank.md",
            snippet: [
              { text: `password ${PASSWORD}, token ${TOKEN.slice(0, 12)}`, hit: false },
              { text: TOKEN.slice(12, 16), hit: true },
              { text: TOKEN.slice(16), hit: false },
            ],
          },
        ],
      }),
      read: async () => ({ path: "bank.md", text: `- ${TOKEN}` }),
      status: async () => ({}),
    } as never,
    botExists: async () => true,
    send: (res: http.ServerResponse, status: number, body: unknown) => {
      res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify(body));
    },
    mask: mask.maskValue,
    maskSnippet: mask.maskSnippet,
  });
  const server = http.createServer((req, res) => void routes.handle(req, res, new URL(req.url!, "http://x")));
  const base = `http://127.0.0.1:${await listen(server)}/api/bots/atlas/memory`;
  try {
    const hits = await (await fetch(`${base}/search?q=bank`)).text();
    const page = await (await fetch(`${base}/page?scope=bot&path=bank.md`)).text();
    for (const body of [hits, page]) assert.ok(clean(body) && marked(body), body);
  } finally {
    server.close();
    server.closeAllConnections();
  }
});

test("the Projects board reaches the page masked, and a save of what the page shows keeps the secret", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "kb-projects-mask-"));
  const mask = masker();
  try {
    const store = createProjects({ file: path.join(dir, "projects.json") });
    const {
      items: [made],
    } = await store.save([{ kind: "task", title: "Rotate keys", body: `old: ${TOKEN}\nnew: ${PASSWORD}` }], {
      type: "bot",
      name: "Ops",
      slug: "ops",
    });
    const sent: { status: number; body: any }[] = [];
    const routes = createProjectRoutes({
      projects: store,
      send: (_res: unknown, status: number, body: unknown) => void sent.push({ status, body }),
      readBody: async (req) => (req as unknown as { body?: unknown }).body,
      requireJson: () => {},
      checkOrigin: () => true,
      mask: mask.maskValue,
      restore: mask.restore,
    });
    await routes.handle(request("GET"), {} as never, new URL("http://x/api/projects"));
    const shown = sent.at(-1)!.body.items.find((item: { id: string }) => item.id === made!.id);
    assert.ok(clean(JSON.stringify(sent.at(-1)!.body)) && marked(shown.body));
    // The page edits the title and sends the item whole, its body as it was shown, plus a line the owner typed around a mark.
    const edited = { id: made!.id, kind: "task", title: "Rotate keys today", body: `${shown.body}\nchecked` };
    await routes.handle(request("POST", { items: [edited] }), {} as never, new URL("http://x/api/projects/items"));
    assert.equal(sent.at(-1)!.status, 200);
    assert.ok(clean(JSON.stringify(sent.at(-1)!.body)), "the answer is masked too");
    const stored = (await store.snapshot()).items.find((item) => item.id === made!.id)!;
    assert.equal(stored.title, "Rotate keys today");
    assert.equal(
      stored.body,
      `old: ${TOKEN}\nnew: ${PASSWORD}\nchecked`,
      "the secrets are still there, not their marks",
    );
    // After a restart (a new mask, the same key) a mark the page kept is still put back.
    const restarted = createMasker({ key: Buffer.alloc(32, 1) });
    const before = createMasker({ key: Buffer.alloc(32, 1) });
    const kept = before.mask(`x ${TOKEN}`).slice(2);
    assert.equal(restarted.restore({ body: `${kept}!` }, [{ body: `old: ${TOKEN}` }]).body, `${TOKEN}!`);
    // A mark that stands for a value the board never held stays a mark.
    const other = mask.mask("ghp_" + "Z".repeat(36));
    await routes.handle(
      request("POST", { items: [{ id: made!.id, body: `${other}` }] }),
      {} as never,
      new URL("http://x/api/projects/items"),
    );
    assert.equal((await store.snapshot()).items.find((item) => item.id === made!.id)!.body, other);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("a file shown as text is masked, whatever type it comes as; its download is the file as it is", async () => {
  const file = `API_KEY=${TOKEN}\nPASSWORD=${PASSWORD}\n`;
  const t3 = http.createServer(
    (_req, res) => (res.writeHead(200, { "content-type": "application/octet-stream" }), res.end(file)),
  );
  const t3Port = await listen(t3);
  const gateway = http.createServer(
    (req, res) =>
      void proxyT3(
        req,
        res,
        "/api/assets/abc",
        { baseUrl: `http://127.0.0.1:${t3Port}`, token: "t" },
        { mask: masker() },
      ),
  );
  const port = await listen(gateway);
  try {
    const preview = await (await fetch(`http://127.0.0.1:${port}/x`, { headers: { [PREVIEW_HEADER]: "text" } })).text();
    assert.ok(clean(preview) && marked(preview), preview);
    assert.ok(preview.startsWith("API_KEY=⟦"));
    assert.equal(await (await fetch(`http://127.0.0.1:${port}/x`)).text(), file);
  } finally {
    for (const server of [gateway, t3]) {
      server.close();
      server.closeAllConnections();
    }
  }
});

test("a routine's history and its latest runs go through the mask", async (t) => {
  const dir = await mkdtemp(path.join(tmpdir(), "kb-history-mask-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const task = {
    id: "task-1",
    projectId: "project",
    threadId: "thread",
    lastRunAt: "2026-10-31T12:00:00Z",
    runCount: 12,
  };
  const client = realT3({
    stream(tag: string, _payload: unknown, onItem: (event: unknown) => void) {
      queueMicrotask(() =>
        onItem(
          tag === "scheduledTasks.subscribe"
            ? { tasks: [task] }
            : { kind: "snapshot", snapshot: { threads: [{ id: "thread", projectId: "project", updatedAt: "now" }] } },
        ),
      );
      return { cancel() {}, done: new Promise(() => {}) };
    },
    async call() {
      return { messages: [], runs: [] };
    },
  });
  const seen: unknown[] = [];
  const routes = createRoutineHistoryRoutes({
    rpc: async () => client,
    file: path.join(dir, "history.json"),
    mask: <T,>(value: T): T => (seen.push(value), value),
  });
  const server = http.createServer(
    async (req, res) => void (await routes.handle(req, res, new URL(req.url!, "http://x"))),
  );
  const base = `http://127.0.0.1:${await listen(server)}/api/routine-history`;
  t.after(() => {
    routes.close();
    server.closeAllConnections();
    server.close();
  });
  assert.equal((await fetch(`${base}?task=task-1`)).status, 200);
  assert.equal((await fetch(`${base}/latest?tasks=task-1`)).status, 200);
  assert.ok(seen.length >= 3, "the result, its rows and the latest runs");
});

test("a Memory tab save puts a secret back where the tab was shown its mark", async () => {
  const mask = masker();
  const saved: string[] = [];
  const memory = `- vault: ${PASSWORD}\n`;
  const routes = createBotRoutes({
    maskValue: mask.maskValue,
    restore: mask.restore,
    appDir: "/nowhere",
    getBot: async (slug: string) => (slug === "atlas" ? { slug, dataDir: "/nowhere/atlas", adopted: false } : null),
    readMemoryFiles: async () => ({ bot: { text: memory }, shared: { text: "" } }),
    saveMemoryFile: async ({ text }: { text: string }) =>
      text === "stale" ? { ok: false, code: "conflict", text: memory } : (saved.push(text), { ok: true }),
    readBody: async (req: http.IncomingMessage) => JSON.parse(await new Response(req as never).text()),
    requireJson: () => {},
    send: (res: http.ServerResponse, status: number, body: unknown) => {
      res.writeHead(status, { "content-type": "application/json" });
      res.end(JSON.stringify(body));
    },
  } as never);
  const server = http.createServer((req, res) => void routes.handle(req, res, new URL(req.url!, "http://x")));
  const base = `http://127.0.0.1:${await listen(server)}`;
  try {
    const shown = mask.mask(memory);
    const put = await fetch(`${base}/api/memory`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ slug: "atlas", scope: "bot", text: `${shown}- new line\n` }),
    });
    assert.equal(put.status, 200);
    assert.equal(saved[0], `${memory}- new line\n`);
    const conflict = await fetch(`${base}/api/memory`, {
      method: "PUT",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ slug: "atlas", scope: "bot", text: "stale" }),
    });
    assert.equal(conflict.status, 409);
    assert.ok(clean(await conflict.text()), "a conflict's copy of the file is masked");
  } finally {
    server.close();
    server.closeAllConnections();
  }
});
