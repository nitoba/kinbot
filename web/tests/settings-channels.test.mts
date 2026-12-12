// Settings › Channels (#74): Telegram from its Connect button to the connected card against a fake gateway, a wrong token,
// the token never shown again, the states the card can be in; WhatsApp from the risk to the QR, connected, a link
// WhatsApp ended, and disconnect.
import assert from "node:assert/strict";
import { after, afterEach, beforeEach, test } from "node:test";
import { moduleEnv } from "./harness.mts";

const env = await moduleEnv("settings-channels", (path) =>
  [
    `export { ChannelsSection } from ${path("components/kinbot/SettingsChannels.tsx")};`,
    `export { telegramStage, queueOf, connectFailure } from ${path("lib/kinbot/channels.ts")};`,
    `export { useApp } from ${path("store.ts")};`,
  ].join("\n"),
);
const { h, mod, click, typeInto, buttonNamed, flush, act } = env;
const { ChannelsSection, telegramStage, queueOf, connectFailure, useApp } = mod as any;
after(() => env.close());

const TOKEN = "7124563321:AAF9x3kQ0wertyuiopasdfghjklzxcvbn12";
const off = {
  connected: false,
  bot: null,
  owner: null,
  pairing: null,
  needsYou: false,
  voice: true,
  answers: null,
  connectedAt: null,
  link: { state: "stopped", error: null, lastOkAt: null },
  waiting: 0,
  working: 0,
  toSend: 0,
  lastReceivedAt: null,
};
const bot = { id: "1", username: "AtlasCasaBot", name: "Atlas da Casa" };
const pairing = { ...off, connected: true, bot, pairing: { expiresAt: new Date(Date.now() + 600_000).toISOString() } };
const on = {
  ...pairing,
  pairing: null,
  owner: { name: "Ana", pairedAt: "2026-12-12T10:00:00.000Z" },
  link: { state: "ok", error: null, lastOkAt: "2026-12-12T10:00:00.000Z" },
};

const waOff = {
  stage: "off",
  session: false,
  owner: null,
  linkedAt: null,
  dropped: null,
  needsYou: false,
  voice: true,
  answers: null,
  qr: null,
  link: { state: "stopped", error: null, lastOkAt: null },
  waiting: 0,
  working: 0,
  toSend: 0,
  lastReceivedAt: null,
};
const waLinking = { ...waOff, stage: "linking", qr: "2@fake-qr,abc,def,ghi" };
const waOn = {
  ...waOff,
  stage: "on",
  session: true,
  owner: { name: "Ana", number: "+5511987654321", pairedAt: "2026-12-12T10:00:00.000Z" },
  linkedAt: "2026-12-12T10:00:00.000Z",
  link: { state: "ok", error: null, lastOkAt: "2026-12-12T10:00:00.000Z" },
};

let view: any;
let wa: any;
let requests: { method: string; url: string; body: any }[];
let answers: Record<string, (body: any) => { status: number; body: unknown }>;
const realFetch = globalThis.fetch;
beforeEach(() => {
  view = off;
  wa = waOff;
  requests = [];
  answers = {};
  globalThis.fetch = (async (url: string, init: RequestInit = {}) => {
    const method = init.method ?? "GET";
    const body = init.body ? JSON.parse(String(init.body)) : undefined;
    if (method !== "GET") requests.push({ method, url, body });
    const made = answers[`${method} ${url}`]?.(body) ?? { status: 200, body: { telegram: view, whatsapp: wa } };
    return { ok: made.status < 400, status: made.status, json: async () => made.body };
  }) as typeof fetch;
  useApp.setState({
    bots: {
      atlas: {
        slug: "atlas",
        name: "Atlas",
        color: "green",
        shape: "blob",
        primary: true,
        hidden: false,
        mainThreadId: "t1",
      },
      nina: {
        slug: "nina",
        name: "Nina",
        color: "purple",
        shape: "blob",
        primary: false,
        hidden: false,
        mainThreadId: "t2",
      },
    },
  });
});
afterEach(async () => {
  await env.unmount();
  globalThis.fetch = realFetch;
});

const text = () => document.body.textContent ?? "";
const show = async () => {
  await env.mount(h(ChannelsSection, {}));
  await act(async () => {
    await flush();
    await flush();
  });
};

test("the card's stage follows what the gateway says, and the queue reads in one line", () => {
  assert.equal(telegramStage(off), "off");
  assert.equal(telegramStage(pairing), "pairing");
  assert.equal(telegramStage(on), "on");
  // The first long poll is still open: that's on, not a problem.
  assert.equal(telegramStage({ ...on, link: { ...on.link, state: "connecting" } }), "on");
  assert.equal(telegramStage({ ...on, link: { ...on.link, state: "offline" } }), "reconnecting");
  assert.equal(telegramStage({ ...on, link: { ...on.link, state: "refused" } }), "refused");
  assert.equal(telegramStage({ ...on, link: { ...on.link, state: "conflict" } }), "conflict");
  assert.equal(telegramStage({ ...pairing, connected: false, unreadable: true }), "unreadable");
  assert.equal(queueOf({ waiting: 0, working: 0, toSend: 0 }), null);
  assert.deepEqual(queueOf({ waiting: 4, working: 1, toSend: 2 }), { key: "chan.queue.waiting", count: 4 });
  assert.equal(connectFailure({ status: 400 }), "wrong");
  assert.equal(connectFailure({ status: 502 }), "unreachable");
});

test("connect: a wrong token says so and sends nothing; the right one leads to the pairing link and is gone", async () => {
  await show();
  assert.match(text(), /Not connected/);
  await click(buttonNamed("Connect"));
  assert.match(text(), /Step 1 of 3/);
  const field = document.querySelector<HTMLInputElement>(".kin-ch-token input");
  await typeInto(field, "not a token");
  await click(buttonNamed(/Continue/));
  assert.match(text(), /That token didn't work/);
  assert.equal(requests.length, 0, "a token of the wrong shape never leaves the page");

  // Telegram refuses it: the same words, from the gateway's 400.
  answers["POST /api/channels/telegram"] = () => ({ status: 400, body: { error: "Telegram refused that token." } });
  await typeInto(document.querySelector(".kin-ch-token input"), TOKEN);
  await click(buttonNamed(/Continue/));
  await act(flush);
  assert.match(text(), /That token didn't work/);

  // The whole message from BotFather, pasted: the token alone goes.
  answers["POST /api/channels/telegram"] = () => ({
    status: 200,
    body: { link: "https://t.me/AtlasCasaBot?start=abc123defg", code: "abc123defg", telegram: pairing },
  });
  await typeInto(
    document.querySelector(".kin-ch-token input"),
    `Use this token to access the HTTP API: ${TOKEN} Keep it secure`,
  );
  await click(buttonNamed(/Continue/));
  await act(flush);
  assert.deepEqual(requests.at(-1), { method: "POST", url: "/api/channels/telegram", body: { token: TOKEN } });
  view = pairing;
  assert.match(text(), /Step 2 of 3/);
  assert.match(text(), /t\.me\/AtlasCasaBot\?start=abc123defg/);
  assert.match(text(), /Waiting for you to send \/start/);
  assert.ok(!document.body.innerHTML.includes(TOKEN.split(":")[1]!), "the token is never on the page once accepted");
  assert.equal(document.querySelector(".kin-ch-token"), null);
});

test("pairing opened again makes a fresh link; /start moves it to done, and Done shows the connected card", async () => {
  view = pairing;
  answers["POST /api/channels/telegram/pair"] = () => ({
    status: 200,
    body: { link: "https://t.me/AtlasCasaBot?start=fresh12345", code: "fresh12345", telegram: pairing },
  });
  await show();
  await act(flush);
  assert.ok(requests.some((request) => request.url === "/api/channels/telegram/pair"));
  assert.match(text(), /start=fresh12345/);
  // The owner sent /start: the card's next read (it polls while it waits) has them.
  view = on;
  await act(() => new Promise((resolve) => setTimeout(resolve, 2_800)));
  await act(flush);
  assert.match(text(), /Paired with you on Telegram/);
  assert.match(text(), /Say hi to @AtlasCasaBot\. Atlas answers/);
  await click(buttonNamed("Done"));
  assert.match(text(), /Connected/);
  assert.match(text(), /Talking with @AtlasCasaBot/);
});

test("connected: who answers, the two switches, the queue, a test, and disconnect behind a confirmation", async () => {
  view = { ...on, waiting: 0 };
  answers["POST /api/channels/telegram/test"] = () => ({ status: 200, body: { telegram: view } });
  answers["PATCH /api/channels/telegram"] = (body) => ({ status: 200, body: { telegram: { ...view, ...body } } });
  answers["DELETE /api/channels/telegram"] = () => ({ status: 200, body: { telegram: off } });
  await show();
  assert.match(text(), /Who answers/);
  assert.match(text(), /Atlas · Main Bot/);
  assert.match(text(), /Nothing waiting in line/);
  const voice = document.querySelector('[data-setting="channels.voice"] [role="switch"]')!;
  await click(voice);
  await act(flush);
  assert.deepEqual(requests.at(-1), { method: "PATCH", url: "/api/channels/telegram", body: { voice: false } });
  await click(buttonNamed(/Send a test/));
  await act(flush);
  assert.equal(requests.at(-1)!.url, "/api/channels/telegram/test");

  await click(buttonNamed(/Disconnect/));
  assert.match(text(), /Remove Telegram\?/);
  assert.ok(!requests.some((request) => request.method === "DELETE"), "nothing is removed before the confirmation");
  await click(buttonNamed("Cancel"));
  assert.match(text(), /Who answers/);
  await click(buttonNamed(/Disconnect/));
  await click(buttonNamed("Remove"));
  await act(flush);
  assert.equal(requests.at(-1)!.method, "DELETE");
  assert.match(text(), /Not connected/);
});

test("reconnecting with a queue, a refused token, and WhatsApp's risk said before it connects", async () => {
  view = { ...on, link: { ...on.link, state: "offline" }, waiting: 4 };
  await show();
  assert.match(text(), /Reconnecting/);
  assert.match(text(), /4 messages came while Kinbot was away/);
  assert.match(text(), /Your number could be blocked/);
  assert.match(text(), /You scan a QR with your phone, once/);
  assert.ok(buttonNamed(/Connect with QR/));
  assert.match(text(), /Passwords, the Vault and approvals with money never go through a messaging app/);
  await env.unmount();

  view = { ...on, link: { ...on.link, state: "refused" } };
  await show();
  assert.match(text(), /Token refused/);
  await click(buttonNamed(/Paste a new token/));
  assert.match(text(), /Step 1 of 3/);
});

test("WhatsApp: Connect with QR says the risk was read, then shows the QR with its three steps", async () => {
  answers["POST /api/channels/whatsapp"] = () => ({ status: 200, body: { whatsapp: (wa = waLinking) } });
  await show();
  await click(buttonNamed(/Connect with QR/));
  assert.deepEqual(requests.at(-1), { method: "POST", url: "/api/channels/whatsapp", body: { risk: true } });
  assert.match(text(), /Connect WhatsApp/);
  assert.match(text(), /Open WhatsApp on your phone/);
  assert.match(text(), /Linked devices › Link a device/);
  assert.match(text(), /Point it at this code/);
  assert.ok(document.querySelector('[data-channel="whatsapp"] svg'), "the QR is drawn");
  assert.match(text(), /Only what you send to yourself/);
});

const card = () => document.querySelector('[data-channel="whatsapp"]')!;

test("WhatsApp connected: who answers, the switches, a test, and disconnect behind a confirmation", async () => {
  wa = waOn;
  answers["PATCH /api/channels/whatsapp"] = (body) => ({ status: 200, body: { whatsapp: (wa = { ...wa, ...body }) } });
  answers["POST /api/channels/whatsapp/test"] = () => ({ status: 200, body: { whatsapp: wa } });
  answers["DELETE /api/channels/whatsapp"] = () => ({ status: 200, body: { whatsapp: (wa = waOff) } });
  await show();
  assert.match(card().textContent ?? "", /Connected/);
  assert.match(card().textContent ?? "", /Messages to yourself become requests for Atlas/);
  assert.match(card().textContent ?? "", /\+5511987654321/);
  assert.ok(card().querySelector('[data-setting="channels.wa.answers"]'));
  assert.ok(card().querySelector('[data-setting="channels.wa.needsYou"]'));
  assert.ok(card().querySelector('[data-setting="channels.wa.voice"]'));
  const switches = card().querySelectorAll('[role="switch"]');
  await click(switches[0] as HTMLElement);
  assert.deepEqual(requests.at(-1), { method: "PATCH", url: "/api/channels/whatsapp", body: { needsYou: true } });
  const inCard = (name: RegExp) =>
    [...card().querySelectorAll("button")].find((button) => name.test(button.textContent ?? "")) as HTMLElement;
  await click(inCard(/Send a test/));
  assert.equal(requests.at(-1)!.url, "/api/channels/whatsapp/test");
  await click(inCard(/Disconnect/));
  assert.match(text(), /Remove WhatsApp\?/);
  await click(buttonNamed(/^Remove$/));
  assert.equal(requests.at(-1)!.method, "DELETE");
  assert.match(card().textContent ?? "", /Not connected/);
});

test("WhatsApp: a link WhatsApp ended says why and offers to connect again; a QR that ran out offers a new one", async () => {
  wa = { ...waOff, dropped: { reason: "logged-out", at: "2026-12-12T10:00:00.000Z" }, stage: "dropped" };
  answers["POST /api/channels/whatsapp"] = () => ({ status: 200, body: { whatsapp: (wa = waLinking) } });
  await show();
  assert.match(text(), /Disconnected/);
  assert.match(text(), /phone was offline for 14 days/);
  await click(buttonNamed(/Connect again/));
  assert.match(text(), /Point it at this code/);
  await env.unmount();

  wa = { ...waOff, dropped: { reason: "expired", at: "2026-12-12T10:00:00.000Z" }, stage: "dropped" };
  await show();
  assert.match(text(), /The QR ran out/);
  assert.ok(buttonNamed(/New code/));
});

test("WhatsApp let go without reaching the phone: the card says to remove Kinbot in Linked devices", async () => {
  wa = {
    ...waOff,
    dropped: { reason: "bad-session", at: "2026-12-12T10:00:00.000Z" },
    stage: "dropped",
    unlinkOnPhone: true,
  };
  answers["POST /api/channels/whatsapp"] = () => ({
    status: 200,
    body: { whatsapp: (wa = { ...waLinking, unlinkOnPhone: true }) },
  });
  await show();
  assert.match(text(), /saved session any more/);
  assert.ok(document.querySelector('[data-channel="whatsapp"] [data-unlink-on-phone]'));
  assert.match(text(), /Linked devices and remove Kinbot there/);
  await click(buttonNamed(/Connect again/));
  assert.match(text(), /Point it at this code/);
  assert.ok(document.querySelector('[data-channel="whatsapp"] [data-unlink-on-phone]'), "said while the new QR waits");
  await env.unmount();

  wa = { ...waOff, unlinkOnPhone: true };
  await show();
  assert.ok(
    document.querySelector('[data-channel="whatsapp"] [data-unlink-on-phone]'),
    "and on the card that was let go",
  );
  await env.unmount();

  wa = waOff;
  await show();
  assert.ok(!document.querySelector("[data-unlink-on-phone]"), "not when the phone was reached");
});

test("a gateway that can't be read says so, with Try again", async () => {
  answers["GET /api/channels"] = () => ({ status: 500, body: { error: "boom" } });
  await show();
  assert.match(text(), /Couldn't read the channels/);
  delete answers["GET /api/channels"];
  view = on;
  await click(buttonNamed("Try again"));
  await act(flush);
  assert.match(text(), /Connected/);
});
