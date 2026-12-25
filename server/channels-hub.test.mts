// (#74) The hub on its own: which approvals a chat app may answer with a button (an allowlist), and a channel without
// buttons (WhatsApp next), where a bare number picks from a /bots list and never answers an approval.
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { continueId } from "../shared/reserve.mts";
import { translate, type MessageKey, type Params } from "../shared/i18n/index.mts";
import { createChannelStore } from "./channel-store.mts";
import {
  answersInChat,
  createChannelHub,
  type ChannelAdapter,
  type ChannelBot,
  type ChannelPorts,
  type InboundMessage,
  type OutboundMessage,
} from "./channels.mts";
import { createDatabase } from "./db.mts";
import { later } from "./test-cleanup.mts";

const approval = (fields: Record<string, unknown>) => ({ type: "approval_request", requestId: "r", ...fields });
const command = (prompt: string) => approval({ requestKind: "command", title: "Run a command", prompt });

test("only a file read or a plain command that only reads is answered with a button; everything else goes to Kinbot", () => {
  const inChat = [
    command("git status"),
    command("ls -la src"),
    command("cat README.md"),
    approval({ requestKind: "file-read", title: "Read src/app.ts", prompt: "src/app.ts" }),
  ];
  for (const item of inChat) assert.equal(answersInChat(item), true, JSON.stringify(item));

  const inKinbot = [
    // Connected apps and tools, whose names a word boundary doesn't split (`_`, `__`, `.`).
    approval({ requestKind: "permission", title: "mcp__gmail__send_email" }),
    approval({ requestKind: "permission", title: "create_payment_link" }),
    approval({ requestKind: "permission", title: "calendar.delete_event" }),
    approval({ requestKind: "command", title: "Run", prompt: "git status", toolName: "mcp__shell__run" }),
    approval({ requestKind: "command", title: "Run", prompt: "git status", appName: "Shell" }),
    // Commands that change, delete, publish, pay or run something else.
    command("rm notes.txt"),
    command("find . -name '*.log' -exec rm {} +"),
    command("shred -u secrets.txt"),
    command("git push origin main"),
    command("curl -X POST https://api.stripe.com/v1/charges -d amount=100"),
    command("bash ./cleanup.sh"),
    command("npm test"),
    command("python3 -c 'print(1)'"),
    command("ls && rm -rf build"),
    command("cat notes.txt > other.txt"),
    command("git branch -D old"),
    // Near a password or a Vault value, however it is spelled.
    command("cat .env"),
    command("cat ~/.ssh/id_rsa"),
    approval({ requestKind: "file-read", title: "Read the vault_key", prompt: "keys/vault_key" }),
    approval({ requestKind: "file-read", title: "Read config", prompt: "config/api.key.json" }),
    // Codex's permission requests: a path to write, the network.
    approval({ requestKind: "permission", title: "Permissions", prompt: "write /home/u" }),
    approval({ requestKind: "permission", title: "Permissions", prompt: "network" }),
    approval({
      requestKind: "command",
      prompt: "ls\nnetwork https api.example.com",
      nativeItemRef: { driver: "codex" },
    }),
    // A file change, a connected app's form, a kind T3 adds later, and what isn't an approval at all.
    approval({ requestKind: "file-change", title: "Edit src/app.ts", prompt: "src/app.ts" }),
    approval({ requestKind: "mcp-elicitation", title: "Sign in" }),
    approval({ requestKind: "something-new", title: "ls" }),
    approval({ title: "ls" }),
    { type: "secret_request", requestId: "s", label: "GitHub token" },
    { type: "user_input_request", requestId: "q" },
  ];
  for (const item of inKinbot) assert.equal(answersInChat(item), false, JSON.stringify(item));
});

/** A channel like WhatsApp: no buttons, text as it is. */
function plainChannel() {
  const sent: OutboundMessage[] = [];
  let receive: ((message: InboundMessage) => Promise<void>) | null = null;
  let id = 0;
  const adapter: ChannelAdapter = {
    id: "whatsapp",
    limits: { maxText: 3_000, maxRendered: 4_096, minGapMs: 0, jitterMs: 0, buttons: false },
    render: (markdown) => markdown,
    plain: (text) => text,
    bold: (text) => `*${text}*`,
    start: (take) => void (receive = take),
    stop: async () => {},
    send: async (message) => (sent.push(message), { externalId: `out-${sent.length}` }),
    media: async () => {
      throw new Error("no files here");
    },
    status: () => ({ state: "ok", error: null, lastOkAt: null }),
  };
  const say = (text: string) =>
    receive!({
      externalId: `in-${++id}`,
      chatId: "owner",
      direct: true,
      sender: { id: "owner", name: "Owner" },
      sentAt: new Date().toISOString(),
      text,
      ref: `in-${id}`,
      replyTo: null,
      media: [],
    });
  return { adapter, sent, say };
}

async function setup(t: TestContext) {
  const root = await mkdtemp(path.join(tmpdir(), "kinbot-channel-hub-"));
  later(t, () => rm(root, { recursive: true, force: true }));
  const db = createDatabase(path.join(root, "kinbot.db"));
  later(t, () => db.close());
  const bots: ChannelBot[] = [
    { slug: "atlas", name: "Atlas", mainThreadId: "thread-atlas", primary: true },
    { slug: "nova", name: "Nova", mainThreadId: "thread-nova", primary: false },
  ];
  const runs: Record<string, Record<string, unknown>[]> = { "thread-atlas": [], "thread-nova": [] };
  const items: Record<string, Record<string, unknown>[]> = { "thread-atlas": [], "thread-nova": [] };
  const dispatched: { slug: string; text: string }[] = [];
  const responded: string[] = [];
  let n = 0;
  const ports: ChannelPorts = {
    bots: async () => bots,
    dispatch: async (bot, message) => {
      const thread = bot.mainThreadId!;
      dispatched.push({ slug: bot.slug, text: message.text });
      const run = { id: `run-${++n}`, status: "completed", userMessageId: message.messageId };
      runs[thread]!.push(run);
      if (message.text === "limit") run.status = "failed";
      else if (message.text === "check") {
        run.status = "waiting";
        items[thread]!.push({ ...command("git status"), id: `item-${++n}`, runId: run.id, status: "waiting" });
      } else
        items[thread]!.push({
          id: `item-${++n}`,
          runId: run.id,
          type: "assistant_message",
          status: "completed",
          text: `${bot.name} heard: ${message.text}`,
        });
    },
    projection: async (_bot, threadId) =>
      structuredClone({ runs: runs[threadId], turnItems: items[threadId] }) as never,
    respond: async (_bot, _thread, requestId, decision) => void responded.push(`${requestId}:${decision}`),
    upload: async () => ({}),
    transcribe: async () => "",
    remoteBase: async () => "https://kinbot.example.ts.net",
    t: (key: MessageKey, params?: Params) => translate("en", key, params),
    mask: (text) => text,
  };
  const hub = createChannelHub({ store: createChannelStore(db.raw), ports, log: () => {}, watchMs: 0 });
  const channel = plainChannel();
  hub.attach(channel.adapter, {
    owner: () => ({ id: "owner" }),
    pairingMatches: () => false,
    bindOwner: async () => {},
    needsYou: () => false,
  });
  later(t, () => hub.stop());
  const until = async (done: () => boolean, what: string) => {
    const end = Date.now() + 5_000;
    while (!done()) {
      if (Date.now() > end) assert.fail(`timed out waiting for ${what}\n${JSON.stringify(channel.sent.slice(-4))}`);
      await hub.tick();
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
  };
  const texts = () => channel.sent.map((message) => message.text);
  return { hub, bots, channel, dispatched, responded, until, texts, ports, runs, items };
}

test("a chat app reaches every bot it can be switched to, not only the one it talks to now", async (t) => {
  const { hub, bots } = await setup(t);
  assert.equal((await hub.ownerBot("whatsapp"))?.slug, "atlas");
  assert.equal(await hub.reaches("whatsapp", "nova"), true, "/use nova is all it takes");
  assert.equal(await hub.reaches("telegram", "nova"), false, "not connected");
  bots.push({ slug: "nova-2", name: "Nova 2", mainThreadId: null, primary: false });
  assert.equal(await hub.reaches("whatsapp", "nova-2"), false, "no conversation to talk in");
});

test("on a channel without buttons an approval goes to Kinbot, and a bare number never answers it", async (t) => {
  const env = await setup(t);
  await env.channel.say("check");
  await env.until(() => env.texts().some((text) => text.includes("git status")), "the approval");
  const card = env.texts().find((text) => text.includes("git status"))!;
  assert.match(card, /\/go\//, "a one-time link to answer it in Kinbot");
  assert.doesNotMatch(card, /\*1\* ·/, "no numbered choices");

  await env.channel.say("1");
  await env.until(() => env.texts().some((text) => text.includes("Atlas heard: 1")), "the number as a message");
  assert.deepEqual(env.responded, [], "the approval was not answered");
});

test("on a channel without buttons a bare number picks from the /bots list", async (t) => {
  const env = await setup(t);
  await env.channel.say("/bots");
  await env.until(() => env.texts().some((text) => /\*2\* · Nova/.test(text)), "the numbered list");
  await env.channel.say("2");
  await env.until(() => env.texts().some((text) => /talking to \*\*Nova\*\* now/.test(text)), "the switch");
  await env.channel.say("hello");
  await env.until(() => env.texts().some((text) => text.includes("Nova heard: hello")), "Nova's reply");
});

test("an answer its AI plan stopped: the wait is said once, and the answer comes when it goes on (#423)", async (t) => {
  const env = await setup(t);
  let waits = true;
  env.ports.goesOn = async () => (waits ? { waiting: true, when: "at 15:00" } : null);
  await env.channel.say("limit");
  await env.until(() => env.texts().some((text) => text.includes("goes by itself at 15:00")), "the wait");
  for (let i = 0; i < 5; i++) await env.hub.tick();
  assert.equal(env.texts().filter((text) => text.includes("goes by itself")).length, 1);
  waits = false;
  const [stopped] = env.runs["thread-atlas"]!;
  env.runs["thread-atlas"]!.push({ id: "next", status: "completed", userMessageId: continueId(stopped!.id as string) });
  env.items["thread-atlas"]!.push({
    id: "answer",
    runId: "next",
    type: "assistant_message",
    status: "completed",
    text: "Two of them take dogs.",
  });
  await env.until(() => env.texts().some((text) => text.includes("Two of them take dogs.")), "the answer");
  assert.ok(!env.texts().some((text) => /couldn't finish|failed/iu.test(text)));
});
