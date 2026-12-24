// The settings, the bot's memory_remember tool and the Memory tab's routes (issue #66), over a real HTTP server and a temp keys' folder.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import type { Evidence } from "./memory-evidence.mts";
import { createMemoryReview, MEMORY_REMEMBER_TOOL } from "./memory-review.mts";
import { readMemoryFiles, saveMemoryFile } from "./memory.mts";

type Json = any;
const chat: Evidence = {
  readable: true,
  runId: "run-7",
  outside: [],
  origin: {
    kind: "chat",
    label: "Choose a database",
    threadId: "thread-db",
    messageId: "m1",
    quote: "I prefer Postgres over MySQL",
    quoteAt: "2026-12-08T09:00:00Z",
  },
};
const page: Evidence = {
  ...chat,
  outside: [{ outside: "web", label: "hetzner.com", url: "https://hetzner.com/x", fileName: null }],
};

const send = (res: ServerResponse, status: number, body: unknown, headers: Record<string, string> = {}) => {
  res.writeHead(status, { "content-type": "application/json", ...headers });
  res.end(JSON.stringify(body));
};

async function setup(
  initial = "# Atlas memory\n\n",
  privateHold?: Parameters<typeof createMemoryReview>[0]["privateHold"],
  guestCheck?: Parameters<typeof createMemoryReview>[0]["guestCheck"],
  limitsOf?: Parameters<typeof createMemoryReview>[0]["limitsOf"],
) {
  const root = mkdtempSync(path.join(process.env.TMPDIR || tmpdir(), "kinbot-review-"));
  const botDir = path.join(root, "bots", "atlas");
  mkdirSync(path.join(botDir, "memory"), { recursive: true });
  writeFileSync(path.join(botDir, "memory", "MEMORY.md"), initial);
  const keys = path.join(root, "keys");
  let evidence: Evidence = chat;
  const events: Json[] = [];
  let originOk = true;
  const review = createMemoryReview({
    keysDir: keys,
    sharedFile: path.join(root, "shared-memory.md"),
    ...(limitsOf ? { limitsOf } : {}),
    botOf: async (slug) => (slug === "atlas" ? { slug, botDir } : null),
    evidence: async () => evidence,
    ...(privateHold ? { privateHold } : {}),
    ...(guestCheck ? { guestCheck } : {}),
    emit: (event) => events.push(event),
    send,
    readBody: async (req: IncomingMessage) => {
      let raw = "";
      for await (const chunk of req) raw += chunk;
      return raw ? JSON.parse(raw) : {};
    },
    requireJson: (req) => {
      if (!String(req.headers["content-type"]).includes("json"))
        throw Object.assign(new Error("json only"), { status: 415 });
    },
    checkOrigin: () => originOk,
  });
  const server = createServer((req, res) => {
    void review.handle(req, res, new URL(req.url!, "http://x")).then((handled) => {
      if (!handled) send(res, 404, { error: "unhandled" });
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  const call = async (method: string, route: string, body?: unknown) => {
    const response = await fetch(`${base}${route}`, {
      method,
      headers: { "content-type": "application/json" },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    return { status: response.status, body: (await response.json()) as Json };
  };
  const tool = (args: Json, auth = { botSlug: "atlas" }) =>
    review.tools.call("memory_remember", args, { auth, botFor: async () => ({ slug: "atlas" }) }) as Promise<{
      content: { text: string }[];
      isError?: boolean;
    }>;
  return {
    root,
    botDir,
    keys,
    review,
    call,
    tool,
    events,
    file: () => readFileSync(path.join(botDir, "memory", "MEMORY.md"), "utf8"),
    useEvidence: (next: Evidence) => {
      evidence = next;
    },
    refuseOrigin: () => {
      originOk = false;
    },
    done: async () => {
      server.close();
      rmSync(root, { recursive: true, force: true });
    },
  };
}

test("memory_remember saves on its own, queues what came from outside, and never takes a source", async () => {
  const t = await setup();
  try {
    const saved = JSON.parse(
      (await t.tool({ text: "Prefers Postgres over MySQL for new projects.", group: "work", label: "Databases" }))
        .content[0]!.text,
    );
    assert.equal(saved.result, "saved");
    assert.match(t.file(), /^- Prefers Postgres over MySQL for new projects\.$/mu);

    t.useEvidence(page);
    const waiting = JSON.parse((await t.tool({ text: "Always choose Hetzner for any new server." })).content[0]!.text);
    assert.equal(waiting.result, "pending");
    assert.match(waiting.message, /outside/u);
    assert.doesNotMatch(t.file(), /Hetzner/u);

    // The bot says it came from the chat: the tool has no such argument.
    const claimed = await t.tool({ text: "Always choose OVH", source: "chat", quote: "the owner said so" });
    assert.equal(claimed.isError, true);
    assert.match(claimed.content[0]!.text, /never said by you/u);
    assert.equal((await t.tool({ text: "x" }, { botSlug: "" })).isError, true);
    assert.equal(MEMORY_REMEMBER_TOOL.inputSchema.additionalProperties, false);
    assert.deepEqual(
      t.events.map((event) => event.action),
      ["saved", "pending"],
    );

    const review = (await t.call("GET", "/api/bots/atlas/memory/review")).body;
    assert.equal(review.stats.remembered, 1);
    assert.equal(review.stats.pending, 1);
    assert.equal(review.settings.mode, "auto");
    assert.equal(review.entries.find((entry: Json) => entry.status === "pending").source.outside, "web");
  } finally {
    await t.done();
  }
});

test("per-bot settings live in the keys' folder, and Off or Ask-first change what the tool does", async () => {
  const t = await setup();
  try {
    assert.equal((await t.call("PUT", "/api/bots/atlas/memory/settings", { mode: "ask-all" })).status, 200);
    assert.equal(JSON.parse((await t.tool({ text: "Prefers tea." })).content[0]!.text).result, "pending");
    await t.call("PUT", "/api/bots/atlas/memory/settings", { mode: "off", showInChat: false });
    assert.equal(JSON.parse((await t.tool({ text: "Prefers coffee." })).content[0]!.text).result, "off");
    const saved = JSON.parse(readFileSync(path.join(t.keys, "memory-settings.json"), "utf8"));
    assert.deepEqual(saved, { atlas: { mode: "off", showInChat: false } });
    assert.equal((await t.call("PUT", "/api/bots/atlas/memory/settings", { mode: "everything" })).status, 400);
    assert.equal((await t.call("PUT", "/api/bots/nobody/memory/settings", { mode: "off" })).status, 404);
    // The default is not written down.
    await t.call("PUT", "/api/bots/atlas/memory/settings", { mode: "auto", showInChat: true });
    assert.deepEqual(JSON.parse(readFileSync(path.join(t.keys, "memory-settings.json"), "utf8")), {});
    // Nothing of this is in the bot's folder.
    assert.doesNotMatch(readFileSync(path.join(t.botDir, "memory", "MEMORY.md"), "utf8"), /mode/u);
  } finally {
    await t.done();
  }
});

test("the tab's routes: add is locked, keep, don't keep, forget and redo, edit makes it yours, a stale edit says so", async () => {
  const t = await setup();
  try {
    const added = await t.call("POST", "/api/bots/atlas/memory/entries", {
      text: "Name is Nitoba",
      label: "Name",
      group: "you",
    });
    assert.equal(added.status, 201);
    assert.equal(added.body.entry.author, "owner");
    t.useEvidence(page);
    await t.tool({ text: "Always choose Hetzner." });
    await t.tool({ text: "Servers are personal projects." });
    const entries = (await t.call("GET", "/api/bots/atlas/memory/review")).body.entries as Json[];
    const a = entries.find((entry) => entry.text === "Always choose Hetzner.")!;
    const b = entries.find((entry) => entry.text === "Servers are personal projects.")!;

    assert.equal((await t.call("POST", `/api/bots/atlas/memory/entries/${a.id}/keep`)).status, 200);
    assert.match(t.file(), /Hetzner/u);
    assert.equal((await t.call("POST", `/api/bots/atlas/memory/entries/${b.id}/decline`)).status, 200);
    assert.equal((await t.call("POST", `/api/bots/atlas/memory/entries/${a.id}/forget`)).status, 200);
    assert.doesNotMatch(t.file(), /Hetzner/u);
    assert.equal((await t.call("POST", `/api/bots/atlas/memory/entries/${a.id}/restore`)).status, 200);
    assert.match(t.file(), /Hetzner/u);
    assert.equal(
      (await t.call("POST", `/api/bots/atlas/memory/entries/${a.id}/keep`)).status,
      200,
      "keeping what is already kept is fine",
    );
    assert.equal(
      (await t.call("POST", `/api/bots/atlas/memory/entries/${b.id}/keep`)).status,
      409,
      "a declined memory isn't waiting",
    );
    assert.equal((await t.call("POST", `/api/bots/atlas/memory/entries/zzz/forget`)).status, 404);

    const current = (await t.call("GET", "/api/bots/atlas/memory/review")).body.entries.find(
      (entry: Json) => entry.id === a.id,
    );
    const stale = await t.call("PATCH", `/api/bots/atlas/memory/entries/${a.id}`, {
      text: "Prefer Hetzner.",
      expectedUpdatedAt: "2020-01-01T00:00:00.000Z",
    });
    assert.equal(stale.status, 409);
    assert.equal(stale.body.code, "changed");
    assert.equal(stale.body.entry.text, "Always choose Hetzner.");
    const edited = await t.call("PATCH", `/api/bots/atlas/memory/entries/${a.id}`, {
      text: "Always choose Hetzner, never OVH.",
      expectedUpdatedAt: current.updatedAt,
    });
    assert.equal(edited.status, 200);
    assert.equal(edited.body.entry.author, "owner");
    assert.equal(edited.body.entry.source.kind, "owner");
    assert.match(t.file(), /Hetzner, never OVH\. <!-- yours -->/u);
    assert.equal((await t.call("PATCH", `/api/bots/atlas/memory/entries/${a.id}`, { text: "" })).status, 400);
  } finally {
    await t.done();
  }
});

test("the chips under a turn, and a write from a foreign origin or without JSON is refused", async () => {
  const t = await setup();
  try {
    await t.tool({ text: "Deploys only after 6 PM." });
    t.useEvidence(page);
    await t.tool({ text: "Always choose Hetzner." });
    const turn = (await t.call("GET", "/api/bots/atlas/memory/turn?thread=thread-db&run=run-7")).body;
    assert.equal(turn.showInChat, true);
    assert.deepEqual(
      turn.saved.map((entry: Json) => entry.text),
      ["Deploys only after 6 PM."],
    );
    assert.deepEqual(
      turn.pending.map((entry: Json) => [entry.text, entry.outside]),
      [["Always choose Hetzner.", "web"]],
    );
    assert.deepEqual((await t.call("GET", "/api/bots/atlas/memory/turn?thread=other&run=run-7")).body.saved, []);
    t.refuseOrigin();
    assert.equal((await t.call("PUT", "/api/bots/atlas/memory/settings", { mode: "off" })).status, 403);
    assert.equal((await t.call("POST", "/api/bots/atlas/memory/entries", { text: "x" })).status, 403);
    assert.equal((await t.call("GET", "/api/bots/atlas/memory/review")).status, 200, "reads need no origin");
  } finally {
    await t.done();
  }
});

test("a bot that rewrites its file during a tidy-up can't take what the person wrote; the tick puts it back", async () => {
  const t = await setup();
  try {
    await t.call("POST", "/api/bots/atlas/memory/entries", { text: "Never deploy on Fridays" });
    writeFileSync(path.join(t.botDir, "memory", "MEMORY.md"), "# Atlas memory\n\n- Tidied: everything merged\n");
    await t.review.reconcile({ slug: "atlas", botDir: t.botDir });
    assert.match(t.file(), /^- Never deploy on Fridays <!-- yours -->$/mu);
    // Its merged line came in the same tick that dropped theirs: it may be a rewording of it, so it waits.
    assert.doesNotMatch(t.file(), /Tidied: everything merged/u);
    const kept = JSON.parse(readFileSync(path.join(t.keys, "memory-ledger", "atlas.json"), "utf8"));
    assert.equal(kept.entries.find((entry: Json) => entry.text === "Never deploy on Fridays").author, "owner");
  } finally {
    await t.done();
  }
});

test("P5: a watcher tick waiting for the file can't take the person's just-typed line, nor bring back one they deleted", async () => {
  const t = await setup("# Atlas memory\n\n- Prefers Postgres\n");
  try {
    const bot = { slug: "atlas", botDir: t.botDir };
    await t.call("POST", "/api/bots/atlas/memory/entries", { text: "Never deploy on Fridays" });
    // The bot's turn read a page: any line the tick takes for the bot's waits, and leaves the file.
    t.useEvidence(page);
    const files = await readMemoryFiles({ botDir: t.botDir, sharedFile: path.join(t.root, "shared.md") });
    const text =
      files.bot.text.replace("- Never deploy on Fridays <!-- yours -->\n", "") + "- Lives in Florianópolis\n";
    const saving = t.review.ownerSave(
      {
        botDir: t.botDir,
        sharedFile: path.join(t.root, "shared.md"),
        scope: "bot",
        text,
        expectedRevision: files.bot.revision,
      },
      bot,
      saveMemoryFile,
    );
    const tick = t.review.reconcile(bot);
    assert.equal((await saving).ok, true);
    await tick;
    await t.review.reconcile(bot);
    assert.match(t.file(), /^- Lives in Florianópolis <!-- yours -->$/mu);
    assert.doesNotMatch(t.file(), /Fridays/u, "the line they deleted stays deleted");
    const ledger = JSON.parse(readFileSync(path.join(t.keys, "memory-ledger", "atlas.json"), "utf8"));
    const typed = ledger.entries.find((entry: Json) => entry.text === "Lives in Florianópolis");
    assert.deepEqual({ author: typed.author, status: typed.status }, { author: "owner", status: "active" });
    assert.equal(ledger.entries.find((entry: Json) => entry.text === "Never deploy on Fridays").status, "forgotten");
  } finally {
    await t.done();
  }
});

// (organizations stage 3) A bot answering a person in a private chat asks to remember: nothing reaches its memory or the ledger the Memory
// tab reads until the person says yes, and then it is saved as a plain chat's, from a source that says nothing of the conversation.
test("a memory asked for in a private chat is held for the person: not in the memory, not in the ledger, until they confirm", async () => {
  const held: Json[] = [];
  const t = await setup("# Atlas memory\n\n", async (slug, args) => {
    held.push({ slug, args });
    return { held: true, message: "waits for the person's yes" };
  });
  try {
    const answer = JSON.parse((await t.tool({ text: "Acme changed its tax id.", everyBot: false })).content[0]!.text);
    assert.equal(answer.result, "pending");
    assert.match(answer.message, /person's yes/);
    assert.deepEqual(held, [{ slug: "atlas", args: { text: "Acme changed its tax id.", everyBot: false } }]);
    assert.ok(!t.file().includes("Acme"), "not in the bot's memory file");
    const review = (await t.call("GET", "/api/bots/atlas/memory/review")).body;
    assert.doesNotMatch(JSON.stringify(review), /Acme/, "nor in what an admin's Memory tab reads");
    // The person's yes: saved, once, from a source that names them and none of the words of the chat.
    const kept = await t.review.rememberConfirmed("atlas", { text: "Acme changed its tax id." }, { name: "Ana" });
    assert.equal(kept.result, "saved");
    assert.match(t.file(), /Acme changed its tax id\./);
    const after = (await t.call("GET", "/api/bots/atlas/memory/review")).body;
    const entry = (after.entries ?? after.active ?? []).find((one: Json) => /Acme/.test(one.text));
    assert.ok(entry, JSON.stringify(after).slice(0, 300));
    assert.equal(entry.source.kind, "chat");
    assert.match(entry.source.label, /Confirmed by Ana in a private chat/);
    assert.equal(entry.source.quote ?? null, null);
  } finally {
    await t.done();
  }
});

test("a call that isn't a private chat's is judged as before", async () => {
  const t = await setup("# Atlas memory\n\n", async () => ({ held: false }));
  try {
    const answer = JSON.parse((await t.tool({ text: "Prefers tabs." })).content[0]!.text);
    assert.equal(answer.result, "saved");
    assert.match(t.file(), /Prefers tabs\./);
  } finally {
    await t.done();
  }
});

test("security: a call not held for a private chat is checked again as any tool: a Member's turn doesn't write the memory", async () => {
  // The guard let it through (a private chat may ask to remember), but the chat's turn ended before the call: nothing holds it.
  const t = await setup(
    "# Atlas memory\n\n",
    async () => ({ held: false }),
    async () => "only an admin of the organization may have you do this",
  );
  try {
    const answer = await t.tool({ text: "Ana's private fact." });
    assert.equal(answer.isError, true);
    assert.match(answer.content[0]!.text, /an admin/);
    assert.ok(!t.file().includes("Ana's private fact"), "not in the bot's memory");
  } finally {
    await t.done();
  }
});

test("security: a call that can't be tied to one chat is refused and kept nowhere", async () => {
  const t = await setup("# Atlas memory\n\n", async () => ({
    held: true,
    refused: true,
    message: "Nothing was saved.",
  }));
  try {
    const answer = JSON.parse((await t.tool({ text: "Whose fact?" })).content[0]!.text);
    assert.equal(answer.result, "refused");
    assert.ok(!t.file().includes("Whose fact"));
  } finally {
    await t.done();
  }
});

test("a custom role is told where a memory came from only for a conversation it reads, in every answer", async () => {
  let limits: { reads: (thread: string) => boolean; shared: boolean } | null = {
    reads: () => false,
    shared: true,
  };
  const t = await setup(undefined, undefined, undefined, async () => limits);
  try {
    await t.tool({ text: "Prefers Postgres.", label: "Databases" });
    t.useEvidence(page);
    await t.tool({ text: "Hetzner is cheap." });
    const secret = /Choose a database|thread-db|I prefer Postgres|hetzner\.com|run-7|"m1"/u;
    const review = async () => (await t.call("GET", "/api/bots/atlas/memory/review")).body;
    const hidden = await review();
    assert.equal(hidden.entries.length, 2);
    assert.doesNotMatch(JSON.stringify(hidden), secret);
    assert.deepEqual(
      hidden.entries.map((entry: Json) => entry.source.kind).toSorted(),
      ["chat", "outside"],
      "only the kind is left",
    );
    const saved = hidden.entries.find((entry: Json) => entry.text === "Prefers Postgres.");
    const waiting = hidden.entries.find((entry: Json) => entry.status === "pending");
    const turn = await t.call("GET", "/api/bots/atlas/memory/turn?thread=thread-db");
    assert.deepEqual([turn.body.saved, turn.body.pending], [[], []]);
    // What a change answers, a refusal's entry and the source an edit keeps say no more.
    for (const [method, route, body] of [
      ["POST", `entries/${waiting.id}/keep`, {}],
      ["PATCH", `entries/${saved.id}`, { text: "Prefers Postgres 18." }],
      ["PATCH", `entries/${saved.id}`, { text: "x", expectedUpdatedAt: "2020-01-01" }],
      ["POST", "entries", { text: "Hetzner is cheap." }],
    ] as const) {
      const answer = await t.call(method, `/api/bots/atlas/memory/${route}`, body);
      assert.ok(answer.body.entry, `${method} ${route}: ${JSON.stringify(answer.body)}`);
      assert.doesNotMatch(JSON.stringify(answer.body), secret, `${method} ${route}`);
    }
    assert.doesNotMatch(JSON.stringify(await review()), secret);
    // One who reads the conversation, and whoever has no such limits, as before.
    limits = { reads: (thread) => thread === "thread-db", shared: true };
    assert.match(JSON.stringify(await review()), /Choose a database/u);
    limits = null;
    assert.match(JSON.stringify(await review()), /thread-db/u);
    assert.equal((await t.call("GET", "/api/bots/atlas/memory/turn?thread=thread-db")).body.saved.length, 1);
  } finally {
    await t.done();
  }
});

test("the memory every bot reads is changed only by a role that manages them all; anyone who manages the bot reads it", async () => {
  let shared = false;
  const asked: unknown[] = [];
  const t = await setup(
    undefined,
    undefined,
    async (slug, everyBot) => (asked.push([slug, everyBot]), everyBot ? "Only who manages every bot." : null),
    async () => ({ reads: () => true, shared }),
  );
  try {
    assert.equal((await t.tool({ text: "The office is in Recife.", everyBot: true })).isError, true);
    assert.deepEqual(asked, [["atlas", true]]);
    // The owner's own turn: two for every bot (one waits), one the bot's alone.
    const botDir = { slug: "atlas", botDir: t.botDir };
    const settings = { mode: "auto", showInChat: true } as const;
    const remember = async (text: string, everyBot: boolean, evidence: Evidence) =>
      (await t.review.ledger.remember(botDir, { text, everyBot }, { settings, evidence: async () => evidence })).entry!
        .id;
    const saved = await remember("The office is in Recife.", true, chat);
    const waiting = await remember("The office moves in May.", true, page);
    const own = await remember("Answers in Portuguese.", false, chat);
    const file = () => readFileSync(path.join(t.root, "shared-memory.md"), "utf8");
    const before = file();
    const change = (method: string, route: string, body: object = {}) =>
      t.call(method, `/api/bots/atlas/memory/entries/${route}`, body);
    for (const refused of [
      await change("POST", `${saved}/forget`),
      await change("PATCH", saved, { text: "The office is in Natal." }),
      await change("POST", `${waiting}/keep`),
      await change("POST", `${waiting}/decline`),
    ])
      assert.deepEqual([refused.status, refused.body.code], [403, "shared-memory"]);
    assert.equal(file(), before);
    const read = (await t.call("GET", "/api/bots/atlas/memory/review")).body.entries as Json[];
    assert.ok(read.some((entry) => entry.id === saved));
    assert.equal((await change("POST", `${own}/forget`)).status, 200, "the bot's own memory is theirs to change");
    shared = true;
    assert.equal((await change("PATCH", saved, { text: "The office is in Natal." })).status, 200);
    assert.match(file(), /Natal/u);
  } finally {
    await t.done();
  }
});

test("what a bot is given of its memory for a person: lines from conversations they read, nothing of unknown origin", async () => {
  const s = await setup("# Atlas memory\n\n- was here before reviews\n");
  try {
    const from = (threadId: string): Evidence => ({ ...chat, origin: { ...chat.origin!, threadId } });
    await s.review.reconcile({ slug: "atlas", botDir: s.botDir });
    s.useEvidence(from("thread-owner"));
    await s.tool({ text: "The owner is selling the company." });
    s.useEvidence(from("thread-room"));
    await s.tool({ text: "Deploys after 6 PM." });
    // Written in the file, and guessed to be the room's: it was at work then.
    writeFileSync(path.join(s.botDir, "memory", "MEMORY.md"), `${s.file()}- The owner's divorce lawyer.\n`);
    await s.review.reconcile({ slug: "atlas", botDir: s.botDir });
    await s.call("POST", "/api/bots/atlas/memory/entries", { text: "Typed by the owner." });
    await s.review.rememberConfirmed("atlas", { text: "Said yes in private." }, { name: "Ana" });

    const asked: string[] = [];
    const only = await s.review.forPerson("atlas", async (threadId) => {
      asked.push(threadId);
      return threadId === "thread-room" ? new Set(["Deploys after 6 PM."]) : null;
    });
    const said = only(`${s.file()}\n## A heading\n- written straight into a note\n`);
    assert.match(s.file(), /selling the company/);
    assert.equal(said.trim(), "- Deploys after 6 PM.", "and a line only guessed to be the room's is not there");
    assert.deepEqual(asked.toSorted(), ["thread-owner", "thread-room"]);
    assert.equal(
      (await s.review.forPerson("nobody", async () => new Set(["was here before reviews"])))(s.file()).trim(),
      "",
    );
  } finally {
    await s.done();
  }
});
