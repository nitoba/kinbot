// (#316) The notification rules of #289 reach the chat channels: in the quiet hours a Needs you notice waits (in the database)
// and goes out when they end, in one short summary; what expires before they end can still go out; a muted bot's notice never
// goes; and a reply to a message the owner just sent is no notification, so it always goes. Telegram and WhatsApp both.
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { translate, type MessageKey, type Params } from "../shared/i18n/index.mts";
import { DEFAULT_NOTIFY_RULES, type NotifyRules } from "../shared/notify-rules.mts";
import { createChannelStore } from "./channel-store.mts";
import {
  createChannelHub,
  type ChannelAdapter,
  type ChannelBot,
  type ChannelId,
  type ChannelPorts,
  type InboundMessage,
  type OutboundMessage,
} from "./channels.mts";
import { createDatabase } from "./db.mts";
import { later } from "./test-cleanup.mts";

const ZONE = "UTC";
const at = (iso: string) => Date.parse(`${iso}Z`);
const NIGHT = "2026-12-11T02:00:00";
const MORNING = "2026-12-11T07:01:00";

const night = (patch: Partial<NotifyRules["quiet"]> = {}): NotifyRules => ({
  ...DEFAULT_NOTIFY_RULES,
  quiet: { ...DEFAULT_NOTIFY_RULES.quiet, on: true, ...patch },
});

function fakeChannel(id: ChannelId) {
  const sent: OutboundMessage[] = [];
  let receive: ((message: InboundMessage) => Promise<void>) | null = null;
  let n = 0;
  const adapter: ChannelAdapter = {
    id,
    limits: { maxText: 3_000, maxRendered: 4_096, minGapMs: 0, jitterMs: 0, buttons: false },
    render: (markdown) => markdown,
    plain: (text) => text,
    bold: (text) => `*${text}*`,
    start: (take) => void (receive = take),
    stop: async () => {},
    send: async (message) => (sent.push(message), { externalId: `${id}-out-${sent.length}` }),
    media: async () => {
      throw new Error("no files here");
    },
    status: () => ({ state: "ok", error: null, lastOkAt: null }),
  };
  const say = (text: string, sentAt: string) =>
    receive!({
      externalId: `${id}-in-${++n}`,
      chatId: "owner",
      direct: true,
      sender: { id: "owner", name: "Owner" },
      sentAt,
      text,
      ref: `${id}-in-${n}`,
      replyTo: null,
      media: [],
    });
  return { adapter, sent, say };
}

const waiting = (bot: string, extra: Record<string, unknown> = {}) => ({
  title: bot === "atlas" ? "Atlas" : "Nova",
  body: "Wants to run a command",
  tag: `waiting:${bot}:thread-${bot}`,
  url: `/?bot=${bot}&thread=thread-${bot}`,
  bot,
  kind: "waiting",
  ...extra,
});

async function setup(t: TestContext, start = NIGHT) {
  const root = await mkdtemp(path.join(tmpdir(), "kinbot-channel-quiet-"));
  later(t, () => rm(root, { recursive: true, force: true }));
  const db = createDatabase(path.join(root, "kinbot.db"));
  later(t, () => db.close());
  const store = createChannelStore(db.raw);
  const bots: ChannelBot[] = [
    { slug: "atlas", name: "Atlas", mainThreadId: "thread-atlas", primary: true },
    { slug: "nova", name: "Nova", mainThreadId: "thread-nova", primary: false },
  ];
  const state = { clock: at(start), rules: night(), muted: new Set<string>(), unreadable: false };
  const runs: Record<string, Record<string, unknown>[]> = { "thread-atlas": [], "thread-nova": [] };
  const items: Record<string, Record<string, unknown>[]> = { "thread-atlas": [], "thread-nova": [] };
  let n = 0;
  const ports: ChannelPorts = {
    bots: async () => bots,
    dispatch: async (bot, message) => {
      const thread = bot.mainThreadId!;
      const run = { id: `run-${++n}`, status: "completed", userMessageId: message.messageId };
      runs[thread]!.push(run);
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
    respond: async () => {},
    upload: async () => ({}),
    transcribe: async () => "",
    remoteBase: async () => "https://kinbot.example.ts.net",
    t: (key: MessageKey, params?: Params) => translate("en", key, params),
    mask: (text) => text,
    notifyPolicy: async (bot) => {
      if (state.unreadable) throw new Error("settings are unreadable");
      return { rules: state.rules, timeZone: ZONE, muted: !!bot && state.muted.has(bot) };
    },
  };
  const make = () => createChannelHub({ store, ports, now: () => new Date(state.clock), log: () => {}, watchMs: 0 });
  const hub = make();
  const telegram = fakeChannel("telegram");
  const whatsapp = fakeChannel("whatsapp");
  for (const channel of [telegram, whatsapp])
    hub.attach(channel.adapter, {
      owner: () => ({ id: "owner" }),
      pairingMatches: () => false,
      bindOwner: async () => {},
      needsYou: () => true,
    });
  later(t, () => hub.stop());
  const texts = (channel: ReturnType<typeof fakeChannel>) => channel.sent.map((message) => message.text);
  const until = async (done: () => boolean, what: string) => {
    const end = Date.now() + 5_000;
    while (!done()) {
      if (Date.now() > end) assert.fail(`timed out waiting for ${what}`);
      await hub.tick();
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
  };
  return { hub, store, state, telegram, whatsapp, texts, until, make, ports };
}

test("in the quiet hours a Needs you notice is held on Telegram and WhatsApp, and goes out when they end", async (t) => {
  const env = await setup(t);
  await env.hub.needsYou(waiting("atlas"));
  await env.hub.tick();
  assert.deepEqual(env.telegram.sent, [], "nothing rang on Telegram");
  assert.deepEqual(env.whatsapp.sent, [], "nothing rang on WhatsApp");
  assert.equal(env.store.held().length, 2, "one held notice per channel, in the database");

  env.state.clock = at("2026-12-11T06:59:00");
  await env.hub.tick();
  assert.deepEqual(env.telegram.sent, [], "still the quiet hours");

  env.state.clock = at(MORNING);
  await env.until(() => env.telegram.sent.length > 0 && env.whatsapp.sent.length > 0, "the summary");
  for (const channel of [env.telegram, env.whatsapp]) {
    assert.equal(channel.sent.length, 1, "one message, not one per notice");
    assert.match(channel.sent[0]!.text, /1 thing waited for you in the quiet hours/);
    assert.match(channel.sent[0]!.text, /Atlas: Wants to run a command/);
    assert.match(channel.sent[0]!.text, /\/go\//, "with a one-time link back to Kinbot");
  }
  assert.deepEqual(env.store.held(), [], "nothing is held any more");
  await env.hub.tick();
  assert.equal(env.telegram.sent.length, 1, "and it goes once");
});

test("several held notices are one short summary, the same request twice counts once", async (t) => {
  const env = await setup(t);
  await env.hub.needsYou(waiting("atlas"));
  await env.hub.needsYou(waiting("nova"));
  for (const index of [1, 2, 3, 4, 5, 6])
    await env.hub.needsYou(waiting("atlas", { tag: `waiting:atlas:more-${index}`, title: `Atlas ${index}` }));
  env.state.clock = at(MORNING);
  await env.until(() => env.telegram.sent.length > 0, "the summary");
  assert.equal(env.telegram.sent.length, 1);
  const text = env.telegram.sent[0]!.text;
  assert.match(text, /8 things waited for you in the quiet hours/);
  assert.equal(text.split("\n").filter((line) => line.startsWith("• ")).length, 5, "five listed, then how many more");
  assert.match(text, /…and 3 more/);
  assert.match(text, /\/go\//);
});

test("what expires before the quiet hours end goes through, when the owner lets those through", async (t) => {
  const env = await setup(t);
  await env.hub.needsYou(waiting("atlas", { expiresAt: at("2026-12-11T03:00:00") }));
  await env.until(() => env.telegram.sent.length > 0 && env.whatsapp.sent.length > 0, "the expiring request");
  assert.match(env.telegram.sent[0]!.text, /\*\*Atlas\*\*/, "the notice itself, not a summary");
  assert.deepEqual(env.store.held(), []);

  // One that expires after the window is held; so is one that expires before it when the owner doesn't let those through.
  await env.hub.needsYou(waiting("nova", { expiresAt: at("2026-12-11T09:00:00") }));
  env.state.rules = night({ letExpiring: false });
  await env.hub.needsYou(waiting("atlas", { tag: "waiting:atlas:other", expiresAt: at("2026-12-11T03:00:00") }));
  await env.hub.tick();
  assert.equal(env.telegram.sent.length, 1);
  assert.equal(env.store.held().filter((row) => row.channel === "telegram").length, 2);
});

test("a silenced bot's notice never goes, neither now nor when the quiet hours end", async (t) => {
  const env = await setup(t, "2026-12-11T12:00:00");
  env.state.muted.add("nova");
  // Outside the quiet hours: the muted bot's notice goes nowhere, the other's rings.
  env.state.rules = night({ on: false });
  await env.hub.needsYou(waiting("nova"));
  await env.hub.needsYou(waiting("atlas"));
  await env.until(() => env.telegram.sent.length > 0, "the other bot's notice");
  assert.equal(env.telegram.sent.length, 1);
  assert.match(env.telegram.sent[0]!.text, /Atlas/);
  assert.doesNotMatch(env.texts(env.telegram).join("\n"), /Nova/);
  assert.equal(env.store.held().length, 0, "a silenced notice is not held either");

  // Held at night, silenced before morning: left out of the summary.
  env.state.clock = at("2026-12-12T01:00:00");
  env.state.rules = night();
  env.state.muted.clear();
  await env.hub.needsYou(waiting("nova", { tag: "waiting:nova:late" }));
  await env.hub.needsYou(waiting("atlas", { tag: "waiting:atlas:late" }));
  assert.equal(env.store.held().length, 4);
  env.state.muted.add("nova");
  env.state.clock = at("2026-12-12T07:30:00");
  await env.until(() => env.whatsapp.sent.length > 1, "the summary");
  const summary = env.whatsapp.sent.at(-1)!.text;
  assert.match(summary, /1 thing waited for you/);
  assert.match(summary, /Atlas/);
  assert.doesNotMatch(summary, /Nova/);
});

test("a reply to the owner's own message goes out in the quiet hours, on both channels", async (t) => {
  const env = await setup(t);
  const sentAt = new Date(env.state.clock).toISOString();
  await env.telegram.say("hello", sentAt);
  await env.whatsapp.say("hello", sentAt);
  await env.until(
    () =>
      env.texts(env.telegram).some((text) => text.includes("Atlas heard: hello")) &&
      env.texts(env.whatsapp).some((text) => text.includes("Atlas heard: hello")),
    "the replies",
  );
  assert.equal(env.store.held().length, 0, "a reply is never held");
});

test("a held notice survives a restart, and a request answered meanwhile is not in the summary", async (t) => {
  const env = await setup(t);
  await env.hub.needsYou(waiting("atlas"));
  await env.hub.needsYou(waiting("nova"));
  await env.hub.needsYou({ ...waiting("nova"), kind: "resolved" });
  assert.equal(env.store.held().filter((row) => row.channel === "telegram").length, 1, "the answered one is gone");

  await env.hub.stop();
  const again = env.make();
  const channel = fakeChannel("telegram");
  again.attach(channel.adapter, {
    owner: () => ({ id: "owner" }),
    pairingMatches: () => false,
    bindOwner: async () => {},
    needsYou: () => true,
  });
  later(t, () => again.stop());
  await again.tick();
  assert.equal(channel.sent.length, 0, "still the quiet hours after the restart");
  env.state.clock = at(MORNING);
  await again.tick();
  await again.tick();
  assert.equal(channel.sent.length, 1);
  assert.match(channel.sent[0]!.text, /Atlas/);
  assert.doesNotMatch(channel.sent[0]!.text, /Nova/);
});

test("turning the quiet hours off releases what they held, and unreadable rules keep it held", async (t) => {
  const env = await setup(t);
  await env.hub.needsYou(waiting("atlas"));
  env.state.unreadable = true;
  env.state.clock = at(MORNING);
  await env.hub.tick();
  assert.deepEqual(env.telegram.sent, [], "rules that can't be read lose nothing");
  assert.equal(env.store.held().length, 2);
  env.state.unreadable = false;
  env.state.clock = at("2026-12-11T03:00:00");
  env.state.rules = night({ on: false });
  await env.until(() => env.telegram.sent.length > 0, "the release");
  assert.equal(env.telegram.sent.length, 1);
});

test("a channel where Needs you is off gets nothing held or summarised", async (t) => {
  const env = await setup(t);
  const quiet = fakeChannel("whatsapp");
  await env.hub.detach("whatsapp");
  env.hub.attach(quiet.adapter, {
    owner: () => ({ id: "owner" }),
    pairingMatches: () => false,
    bindOwner: async () => {},
    needsYou: () => false,
  });
  await env.hub.needsYou(waiting("atlas"));
  assert.deepEqual(
    env.store.held().map((row) => row.channel),
    ["telegram"],
  );
});
