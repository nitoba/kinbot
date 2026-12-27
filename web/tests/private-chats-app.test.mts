// A person's private chats in the app (organizations stage 3, front 1; boards "46 · Membro · A sós", "46 · A sós · estados" and the approvals
// part of "46 · Aprovações, uso e ajustes · estados"): the "A sós" section of the sidebar and what it lists, the conversation with its banner, the
// first time, a memory the bot asks to keep, an approval it raises (for the person and for an admin), a closed chat, a reached limit,
// the long list, the states of loading and error, and the admin's switches. The page asks only what the gatekeeper opens to a person.
import { readFileSync } from "node:fs";
import assert from "node:assert/strict";
import { after, afterEach, beforeEach, test } from "node:test";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { MessageChannel } from "node:worker_threads";
import { Window } from "happy-dom";
import { buildOnce, domWindow } from "./support.mts";

const channels: MessageChannel[] = [];
globalThis.MessageChannel = class extends MessageChannel {
  constructor() {
    super();
    channels.push(this);
  }
};
const window = domWindow(new Window({ url: "https://kinbot.example/", width: 1280, height: 800 }));
for (const key of [
  "window",
  "document",
  "navigator",
  "HTMLElement",
  "HTMLInputElement",
  "HTMLTextAreaElement",
  "Element",
  "Node",
  "Event",
  "MouseEvent",
  "KeyboardEvent",
  "localStorage",
  "location",
  "history",
  "requestAnimationFrame",
  "cancelAnimationFrame",
  "IntersectionObserver",
  "ResizeObserver",
] as const)
  Object.defineProperty(globalThis, key, { configurable: true, value: window[key] });
globalThis.matchMedia = window.matchMedia.bind(window);
globalThis.getComputedStyle = window.getComputedStyle.bind(window);
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
window.HTMLElement.prototype.getClientRects = function () {
  return [{ width: 32, height: 32 }] as unknown as DOMRectList;
};

const directory = await mkdtemp(join(tmpdir(), "bot-private-app-"));
const src = fileURLToPath(new URL("../src/", import.meta.url));
const bundle = await buildOnce({
  configFile: false,
  logLevel: "silent",
  define: { "process.env.NODE_ENV": '"development"' },
  ssr: { noExternal: true },
  plugins: [
    {
      name: "private-app-test",
      resolveId: (id) => (id.endsWith("virtual:private-app") ? "\0private-app" : undefined),
      load: (id) =>
        id === "\0private-app"
          ? `export { createElement as h, act } from 'react'; export { createRoot } from 'react-dom/client';
             export { default as App } from ${JSON.stringify(`${src}App.tsx`)};
             export { boot, useApp } from ${JSON.stringify(`${src}store.ts`)};
             export { usePerson } from ${JSON.stringify(`${src}lib/kinbot/people/personStore.ts`)};
             export { useOrganizations } from ${JSON.stringify(`${src}lib/kinbot/organizations.ts`)};
             export { setPersonMode } from ${JSON.stringify(`${src}lib/kinbot/people/mode.ts`)};
             export { refreshPerson } from ${JSON.stringify(`${src}store/personSlice.ts`)};
             export { readBoot, writeBoot } from ${JSON.stringify(`${src}lib/threadCache.ts`)};
             export { whenSignedInAsOwner } from ${JSON.stringify(`${src}lib/kinbot/people/whenOwner.ts`)};`
          : undefined,
    },
  ],
  build: {
    ssr: "virtual:private-app",
    write: false,
    rollupOptions: { output: { entryFileNames: "entry.mjs", codeSplitting: false } },
  },
});
for (const output of bundle.output) {
  const file = join(directory, output.fileName);
  await mkdir(dirname(file), { recursive: true });
  await writeFile(file, output.type === "chunk" ? output.code : output.source);
}

const ORG = "org_aaaaaaaaaaaa";
const CHAT = "dm_0123456789";
const member = (role: string, roomIds: string[] = ["r-fin"]) => ({
  orgId: ORG,
  name: "Empresa",
  color: "teal",
  logo: null,
  role,
  roomIds,
  owner: { name: "Bruno" },
  invitedBy: { name: "Carla" },
});
const person = (role: string) => ({
  id: "p-ana",
  name: "Ana Beatriz",
  email: "ana@empresa.test",
  color: "green",
  role: "person",
  memberships: [member(role)],
});
const face = (slug: string, name = slug) => ({
  slug,
  name,
  label: "",
  color: "teal",
  shape: "sphere",
  avatarImage: null,
  chats: [] as string[],
});
const summary = (id: string, slug: string, extra: object = {}) => ({
  id,
  orgId: ORG,
  slug,
  title: "Fornecedores de dezembro",
  createdAt: "2026-12-20T09:00:00.000Z",
  lastAt: new Date().toISOString(),
  running: false,
  closed: null,
  ...extra,
});
const chatView = (extra: object = {}) => ({
  id: CHAT,
  name: "Fornecedores de dezembro",
  description: "",
  createdAt: "2026-12-20T09:00:00.000Z",
  orgId: ORG,
  slug: "contas",
  closed: null,
  memory: [],
  members: [
    {
      slug: "contas",
      name: "Contas a pagar",
      label: "",
      color: "teal",
      shape: "sphere",
      avatarImage: null,
      status: "ready",
    },
  ],
  formerMembers: [],
  turns: [
    {
      id: "t1",
      at: "2026-12-20T10:42:00.000Z",
      text: "Quanto ainda falta pagar aos fornecedores este mês?",
      mentions: [],
      replyTo: null,
      status: "done",
      runs: [{ slug: "contas", status: "replied" }],
      author: { personId: "p-ana", name: "Ana Beatriz", serverOwner: false, role: "member" },
      attachments: [],
      replies: [
        {
          slug: "contas",
          name: "Contas a pagar",
          status: "done",
          text: "Faltam R$ 8.430,00 em 6 boletos.",
          startedAt: null,
          at: "2026-12-20T10:43:00.000Z",
          progress: null,
          files: [],
        },
      ],
    },
  ],
  ...extra,
});
const approval = (extra: object = {}) => ({
  state: "waiting",
  kind: "approval",
  roomId: CHAT,
  threadId: "thread-1",
  requestId: "q1",
  slug: "contas",
  botName: "Contas a pagar",
  what: "command",
  at: "2026-12-20T10:44:00.000Z",
  askedBy: { personId: "p-ana", name: "Ana Beatriz", serverOwner: false, role: "member" },
  forYou: false,
  mayAnswer: false,
  why: "admins-approve",
  answered: null,
  ...extra,
});

let serial = 0;
let app: any;
let root: any;
let host: HTMLElement;
let calls: string[];
let role = "member";
let dmBody: { organizations: object[] };
let chatBody: () => Response;
let requestsBody: object[];
let homeBody: { needs: object[]; rooms: object[] };
let sendReply: () => Response;
let rulesBody: object;
const posted: { method: string; path: string; body: any }[] = [];

class FakeEventSource {
  static all: FakeEventSource[] = [];
  listeners = new Map<string, Array<(frame: { data: string }) => void>>();
  onerror: (() => void) | null = null;
  url: string;
  closed = false;
  constructor(url: string) {
    this.url = url;
    FakeEventSource.all.push(this);
  }
  addEventListener(type: string, fn: (frame: { data: string }) => void) {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), fn]);
  }
  emit(type: string, data: object = {}) {
    for (const fn of this.listeners.get(type) ?? []) fn({ data: JSON.stringify({ type, ...data }) });
  }
  close() {
    this.closed = true;
  }
}
const dmLive = () => FakeEventSource.all.findLast((stream) => stream.url === "/api/dm-live" && !stream.closed);
(globalThis as { EventSource?: unknown }).EventSource = FakeEventSource;
const flush = () => new Promise((resolve) => setTimeout(resolve, 5));

beforeEach(async () => {
  localStorage.clear();
  window.happyDOM.setURL("https://kinbot.example/");
  calls = [];
  FakeEventSource.all = [];
  app = await import(`${pathToFileURL(join(directory, "entry.mjs")).href}?test=${++serial}`);
  app.setPersonMode(false);
  role = "member";
  dmBody = { organizations: [{ orgId: ORG, bots: [face("contas", "Contas a pagar")], chats: [] }] };
  chatBody = () => Response.json({ chat: chatView() });
  requestsBody = [];
  homeBody = { needs: [], rooms: [] };
  sendReply = () =>
    Response.json(
      {
        turn: {
          id: "t2",
          at: "2026-12-20T11:00:00.000Z",
          text: "oi",
          status: "queued",
          runs: [],
          mentions: [],
          replyTo: null,
          attachments: [],
        },
      },
      { status: 202 },
    );
  rulesBody = {
    rules: { bots: {}, rooms: {}, membersApprove: [] },
    bots: [{ slug: "contas", name: "Contas a pagar" }],
    rooms: [{ id: "r-fin", name: "Financeiro" }],
  };
  posted.length = 0;
  // ONLY what the gatekeeper opens to a person. Anything else is a request a real browser would have answered with a 404.
  globalThis.fetch = (async (input: string | URL | Request, init: RequestInit = {}) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const path = url.split("?")[0]!;
    const method = init.method ?? "GET";
    calls.push(`${method} ${path}`);
    if (path === "/api/session")
      return Response.json({ authenticated: true, passwordRequired: true, accessLogin: false, person: person(role) });
    if (path === "/api/rooms")
      return Response.json({
        rooms: [
          {
            id: "r-fin",
            name: "Financeiro",
            description: "",
            section: null,
            pinned: false,
            mode: "panel",
            members: [face("contas", "Contas a pagar")],
            lastTurnAt: null,
            lastActivityAt: null,
            lastText: "",
            queued: 0,
            running: false,
          },
        ],
      });
    if (path === "/api/home" && method === "GET") return Response.json(homeBody);
    if (path === "/api/dm" && method === "GET") return Response.json(dmBody);
    if (path === "/api/dm" && method === "POST") {
      posted.push({ method, path: url, body: JSON.parse(String(init.body)) });
      return Response.json({ chat: summary(CHAT, JSON.parse(String(init.body)).slug) }, { status: 201 });
    }
    if (path === `/api/dm/${CHAT}` && method === "GET") return chatBody();
    if (path === `/api/dm/${CHAT}/requests` && method === "GET") return Response.json({ requests: requestsBody });
    if (path === `/api/dm/${CHAT}/messages` && method === "POST") {
      posted.push({ method, path, body: JSON.parse(String(init.body)) });
      return sendReply();
    }
    if (/^\/api\/dm\/[^/]+\/memory\/[^/]+\/(keep|decline)$/.test(path) && method === "POST") {
      posted.push({ method, path, body: JSON.parse(String(init.body)) });
      return Response.json({ ok: true });
    }
    if (/^\/api\/dm\/[^/]+\/requests\/[^/]+\/(approve|deny)$/.test(path) && method === "POST") {
      posted.push({ method, path, body: JSON.parse(String(init.body)) });
      return Response.json({ ok: true, answered: null });
    }
    if (/^\/api\/dm-requests\/[^/]+\/[^/]+\/(approve|deny)$/.test(path) && method === "POST") {
      posted.push({ method, path, body: JSON.parse(String(init.body)) });
      return Response.json({ ok: true, answered: null });
    }
    if (/^\/api\/organizations\/[^/]+\/private-chats$/.test(path)) {
      if (method === "PUT") {
        const change = JSON.parse(String(init.body));
        posted.push({ method, path, body: change });
        const rules = (rulesBody as any).rules;
        for (const [slug, closed] of Object.entries(change.bots ?? {}))
          if (closed) rules.bots[slug] = { scope: "bot", by: "Bruno", at: "x" };
          else delete rules.bots[slug];
        for (const [id, on] of Object.entries(change.membersApprove ?? {}))
          rules.membersApprove = on
            ? [...rules.membersApprove, id]
            : rules.membersApprove.filter((one: string) => one !== id);
      }
      return Response.json(rulesBody);
    }
    throw new Error(`A person's app asked for ${method} ${url}`);
  }) as typeof fetch;
  host = document.createElement("main");
  document.body.append(host);
  root = app.createRoot(host);
});
afterEach(async () => {
  await app.act(async () => root.unmount());
  host.remove();
});
after(async () => {
  for (const channel of channels) {
    channel.port1.close();
    channel.port2.close();
  }
  await window.happyDOM.close();
  await rm(directory, { recursive: true });
});

const render = () =>
  app.act(async () => {
    root.render(app.h(app.App));
    await flush();
    await flush();
  });
const text = () => document.body.textContent ?? "";
const click = (el: Element | null | undefined) =>
  app.act(async () => {
    assert.ok(el, "the control exists");
    (el as HTMLElement).click();
    await flush();
    await flush();
  });
const buttons = () => [...document.querySelectorAll<HTMLButtonElement>("button")];
const named = (label: string | RegExp) =>
  buttons().find((b) => {
    const words = (b.getAttribute("aria-label") ?? b.textContent ?? "").trim();
    return typeof label === "string" ? words === label || b.textContent!.trim() === label : label.test(words);
  });
const section = () => document.querySelector("[data-testid=private-section]");
const emitLive = (type: string, data: object) =>
  app.act(async () => {
    dmLive()!.emit(type, data);
    await flush();
  });
const openChat = async () => {
  dmBody = {
    organizations: [
      { orgId: ORG, bots: [{ ...face("contas", "Contas a pagar"), chats: [CHAT] }], chats: [summary(CHAT, "contas")] },
    ],
  };
  await render();
  await click(named(/Talk privately with Contas a pagar/));
};

test("the Private section is under the rooms, with a lock where the rooms' mark is, a row for each bot they may talk to; a visitor has none and asks for none", async () => {
  await render();
  assert.ok(section(), "a Member has the section");
  const header = section()!.querySelector(".bot-section-title")!;
  // The lock is in the header's own slot, the same one the rooms' header gives its mark: nothing is nudged by hand.
  assert.ok(header.querySelector("svg"), "a lock");
  assert.ok(header.className === document.querySelector(".room-list .bot-section-title")!.className);
  assert.match(header.textContent!, /Private/);
  assert.ok(
    section()!.querySelector("[data-private-bot=contas] .private-lock svg"),
    "the row has the lock in its tile",
  );
  assert.ok(
    section()!.compareDocumentPosition(document.querySelector("[data-person-sidebar] .room-list")!) &
      Node.DOCUMENT_POSITION_PRECEDING,
    "after the rooms",
  );
  assert.deepEqual(
    calls.filter((call) => call.includes("/api/dm")),
    ["GET /api/dm"],
  );
});

test("a visitor has no section and the page never asks for the chats", async () => {
  role = "visitor";
  await render();
  assert.ok(!section(), "no section for a visitor");
  assert.ok(!calls.some((call) => call.includes("/api/dm")), "no request for a role that has none");
});

test("a bot the gateway doesn't list isn't drawn, and an address of a first time with it is Not found", async () => {
  dmBody = { organizations: [{ orgId: ORG, bots: [face("contas", "Contas a pagar")], chats: [] }] };
  window.happyDOM.setURL("https://kinbot.example/?room=dm_new-pesquisador");
  await render();
  assert.ok(!text().includes("Pesquisador"));
  assert.ok(document.querySelector("[data-testid=not-found]"), "no word of a bot that isn't there");
});

test("with many bots the section keeps six and offers See all and a search; a long name is cut, not wrapped", async () => {
  const names = [
    "Contas a pagar",
    "Notas",
    "Fechamento Mensal e Conciliação Bancária",
    "Pesquisa",
    "Saúde",
    "Finanças",
    "Relatórios",
    "Agenda",
    "Compras",
  ];
  dmBody = { organizations: [{ orgId: ORG, bots: names.map((name, index) => face(`bot-${index}`, name)), chats: [] }] };
  await render();
  assert.match(section()!.querySelector(".bot-section-title")!.textContent!, /Private · 9/);
  assert.equal(section()!.querySelectorAll(".private-row").length, 6);
  await click(named("See all (9)"));
  assert.equal(section()!.querySelectorAll(".private-row").length, 9);
  const search = section()!.querySelector<HTMLInputElement>("input[type=search]")!;
  await app.act(async () => {
    const set = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")!.set!;
    set.call(search, "saude"); // accents and capitals don't matter
    search.dispatchEvent(new window.Event("input", { bubbles: true }));
    await flush();
  });
  assert.deepEqual(
    [...section()!.querySelectorAll(".private-row .bot-row-name")].map((one) => one.textContent),
    ["Saúde"],
  );
  assert.ok(section()!.querySelector(".private-row .truncate"), "names are cut with an ellipsis");
});

test("a bot with no conversation opens the first time: what it says, and Start makes the conversation", async () => {
  await render();
  await click(named(/Talk privately with Contas a pagar/));
  assert.ok(document.querySelector("[data-testid=private-first]"));
  assert.match(text(), /Talk privately with Contas a pagar/);
  assert.match(text(), /Nobody else sees this conversation in the app, not even the admins/);
  assert.ok(!calls.some((call) => call.startsWith("GET /api/rooms/dm_")), "never the rooms' routes");
  await click(named("Start"));
  assert.deepEqual(
    posted.map((call) => [call.method, call.path.includes(`org=${ORG}`), call.body]),
    [["POST", true, { slug: "contas", title: "" }]],
  );
  assert.ok(calls.includes(`GET /api/dm/${CHAT}`), "then the new conversation opens");
});

test("the conversation: the banner is inside its column, the messages and the bot's words, the live channel is the private one, and leaving lets go", async () => {
  await openChat();
  const col = document.querySelector(".private-col")!;
  assert.ok(col.querySelector("[data-testid=private-banner]"), "the banner is in the conversation's column");
  assert.match(col.textContent!, /Private conversation\. Not even the admins of Empresa see what you say here\./);
  assert.match(text(), /Quanto ainda falta pagar aos fornecedores este mês\?/);
  assert.match(text(), /Faltam R\$ 8\.430,00 em 6 boletos\./);
  assert.ok(document.querySelector(".private-pane"), "the pane of conversations is beside it");
  assert.ok(dmLive(), "the private channel is open");
  assert.equal(
    FakeEventSource.all.some((stream) => stream.url === "/api/room-live"),
    false,
    "never the rooms'",
  );
  assert.ok(!calls.some((call) => call.startsWith("GET /api/rooms/dm_")));
  const live = dmLive()!;
  await click(named("Home"));
  assert.equal(live.closed, true);
});

test("a message goes to the chat's own route; the live channel brings the words, and a reply as it is written", async () => {
  await openChat();
  await emitLive("hello", { rooms: [CHAT] });
  const box = document.querySelector<HTMLTextAreaElement>("textarea")!;
  assert.match(box.placeholder, /Message only to Contas a pagar/);
  await app.act(async () => {
    const set = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, "value")!.set!;
    set.call(box, "E o boleto da AWS?");
    box.dispatchEvent(new window.Event("input", { bubbles: true }));
    await flush();
  });
  await click(named("Send"));
  assert.deepEqual(
    posted.map((call) => [call.path, call.body]),
    [[`/api/dm/${CHAT}/messages`, { text: "E o boleto da AWS?" }]],
  );
  // The gateway holds the new words when the channel says them (a finished reply makes the page read the chat once, for its cards).
  const was = chatView();
  was.turns[0]!.replies[0]!.text = "Faltam R$ 7.190,00 agora.";
  chatBody = () => Response.json({ chat: was });
  await emitLive("reply", {
    roomId: CHAT,
    turnId: "t1",
    index: 0,
    reply: {
      slug: "contas",
      name: "Contas a pagar",
      status: "done",
      text: "Faltam R$ 7.190,00 agora.",
      startedAt: null,
      at: "2026-12-20T10:50:00.000Z",
      progress: null,
      files: [],
    },
  });
  assert.match(text(), /Faltam R\$ 7\.190,00 agora\./);
});

test("what the bot asks to keep is a card with the person's yes and no, and nothing is kept until they say", async () => {
  chatBody = () =>
    Response.json({
      chat: chatView({
        memory: [
          {
            id: "0123456789ab",
            text: "O fornecedor Acme mudou o CNPJ.",
            everyBot: true,
            at: "2026-12-20T10:45:00.000Z",
          },
        ],
      }),
    });
  await openChat();
  const card = document.querySelector("[data-testid=memory-card]")!;
  assert.match(card.textContent!, /Keep this for Empresa\?/);
  assert.match(card.textContent!, /O fornecedor Acme mudou o CNPJ\./);
  assert.match(card.textContent!, /If you don't decide, nothing is kept/);
  assert.deepEqual(posted, []);
  chatBody = () => Response.json({ chat: chatView() });
  await click(named("Keep"));
  assert.deepEqual(
    posted.map((call) => call.path),
    [`/api/dm/${CHAT}/memory/0123456789ab/keep`],
  );
  assert.ok(!document.querySelector("[data-testid=memory-card]"), "decided: the card goes");
});

test("declining a memory sends the no", async () => {
  chatBody = () =>
    Response.json({ chat: chatView({ memory: [{ id: "0123456789ab", text: "Fato.", everyBot: false, at: "x" }] }) });
  await openChat();
  await click(named("Don't keep"));
  assert.deepEqual(
    posted.map((call) => call.path),
    [`/api/dm/${CHAT}/memory/0123456789ab/decline`],
  );
});

test("an approval from the chat: the person is told only the admins approve and that they see only this request; the card follows the live channel", async () => {
  requestsBody = [approval()];
  await openChat();
  const card = document.querySelector("[data-testid=approval-card]")!;
  assert.match(card.textContent!, /Only the admins approve/);
  assert.match(card.textContent!, /The admins were told and see only this request, not the conversation\./);
  assert.ok(!named("Approve"), "a Member has no button to approve");
  assert.ok(calls.includes(`GET /api/dm/${CHAT}/requests`), "the chat's own requests, never a room's");
  // The live channel tells it was answered (by an admin): it becomes a receipt, with no new reading.
  await emitLive("hello", { rooms: [CHAT] });
  await emitLive("requests", {
    roomId: CHAT,
    requests: [
      approval({
        state: "answered",
        answered: {
          by: { personId: "p-bruno", name: "Bruno", serverOwner: false },
          at: "2026-12-20T10:50:00.000Z",
          decision: "accept",
        },
      }),
    ],
  });
  assert.ok(document.querySelector("[data-testid=request-receipt]"));
  assert.match(text(), /Bruno approved at/);
});

test("an admin sees an approval of somebody's private chat in Needs you: who asked and what for, never the conversation, and answers it there", async () => {
  role = "admin";
  homeBody = {
    needs: [
      {
        id: "thread-1:q1",
        kind: "approval",
        roomId: CHAT,
        roomName: "",
        slug: "contas",
        botName: "Contas a pagar",
        at: "2026-12-20T10:44:00.000Z",
        threadId: "thread-1",
        requestId: "q1",
        what: "command",
        askedBy: { personId: "p-ana", name: "Ana Beatriz", serverOwner: false, role: "member" },
        mayAnswer: true,
        private: true,
      },
    ],
    rooms: [],
  };
  window.happyDOM.setURL("https://kinbot.example/?page=needs");
  await render();
  const need = document.querySelector("[data-testid=private-need]")!;
  assert.match(need.textContent!, /Contas a pagar asks for an approval/);
  assert.match(need.textContent!, /Private conversation · Ana Beatriz/);
  assert.match(need.textContent!, /You see who asked and what for, never the conversation\./);
  assert.ok(!calls.some((call) => call.startsWith("GET /api/dm/dm_")), "the chat is never read");
  await click(named("Approve"));
  assert.deepEqual(
    posted.map((call) => [call.path, call.body]),
    [[`/api/dm-requests/${CHAT}/q1/approve`, { threadId: "thread-1" }]],
  );
  assert.match(text(), /You approved it\./);
});

test("a chat an admin turned off is read-only: who turned it off, the old messages, and the way to the room", async () => {
  chatBody = () =>
    Response.json({
      chat: chatView({ closed: { why: "off", off: { scope: "bot", by: "Bruno", at: "2026-12-20T09:00:00.000Z" } } }),
    });
  await openChat();
  const card = document.querySelector("[data-testid=private-closed]")!;
  assert.match(card.textContent!, /Bruno turned off the private conversation with this bot/);
  assert.match(
    card.textContent!,
    /The old messages stay read-only\. To talk to Contas a pagar, use the room Financeiro\./,
  );
  assert.ok(!document.querySelector("textarea"), "no composer");
  assert.match(text(), /Faltam R\$ 8\.430,00/, "the old messages are there");
  assert.ok(named("Open Financeiro"));
});

/** Writes in the composer and sends, answered by `answer` (a 429 of the gateway). */
async function sendRefused(answer: Record<string, unknown>) {
  sendReply = () => Response.json(answer, { status: 429 });
  await openChat();
  const box = document.querySelector<HTMLTextAreaElement>("textarea")!;
  await app.act(async () => {
    const set = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, "value")!.set!;
    set.call(box, "mais um");
    box.dispatchEvent(new window.Event("input", { bubbles: true }));
    await flush();
  });
  await click(named("Send"));
}

test("a limit that was reached is said where the composer was, with the month and the day the bots answer again", async () => {
  await sendRefused({
    error: "You've reached your limit for this month.",
    code: "spend-limit",
    reason: "person-limit",
    resetsAt: "2027-01-01T00:00:00.000Z",
    zone: "UTC",
  });
  const card = document.querySelector("[data-testid=private-limit]")!;
  assert.match(card.textContent!, /You reached your limit for December/);
  assert.match(card.textContent!, /The bots answer again on January 1, or when an admin raises the limit\./);
  assert.ok(named("See my usage"));
  assert.ok(!document.querySelector("textarea"), "no composer");
});

test("the day the bots answer again is the install's, in the zone the 429 names", async () => {
  // Kiritimati is 14 hours ahead of UTC: its January starts on December 31 in UTC.
  await sendRefused({
    error: "The organization has reached its limit for this month.",
    code: "spend-limit",
    reason: "org-limit",
    resetsAt: "2026-12-31T10:00:00.000Z",
    zone: "Pacific/Kiritimati",
  });
  const card = document.querySelector("[data-testid=private-limit]")!;
  assert.match(card.textContent!, /reached its limit for December/);
  assert.match(card.textContent!, /answer again on January 1,/);
});

test("a limit that couldn't be checked says nothing was sent and lets them try again", async () => {
  await sendRefused({
    error: "Kinbot couldn't check the spend limits just now, so this didn't run. Try again in a few minutes.",
    code: "spend-limit",
    reason: "not-checked",
    resetsAt: "",
  });
  const card = document.querySelector("[data-testid=private-limit]")!;
  assert.match(card.textContent!, /Kinbot couldn't check the spending limits just now/);
  assert.match(card.textContent!, /Nothing was sent\. Try again in a few minutes\./);
  assert.doesNotMatch(card.textContent!, /reached/);
  assert.ok(!document.querySelector("textarea"));
  await click(named("Try again"));
  assert.ok(document.querySelector("textarea"), "the composer is back");
  assert.ok(!document.querySelector("[data-testid=private-limit]"));
});

test("a conversation that can't be read says so and offers Try again; one that isn't theirs is Not found", async () => {
  chatBody = () => new Response("nope", { status: 500 });
  await openChat();
  assert.match(text(), /Couldn't load the conversation/);
  chatBody = () => Response.json({ chat: chatView() });
  await click(named("Try again"));
  assert.match(text(), /Quanto ainda falta pagar/);
  chatBody = () => Response.json({ error: "not found" }, { status: 404 });
  await click(named("Home"));
  await click(named(/Talk privately with Contas a pagar/));
  assert.ok(document.querySelector("[data-testid=not-found]"));
});

test("an admin's Settings › Organization has the switches: private chats per bot and per room, and Members approve in a room; the gateway keeps them", async () => {
  role = "admin";
  window.happyDOM.setURL("https://kinbot.example/?page=settings&section=organization");
  const original = globalThis.fetch;
  globalThis.fetch = (async (input: string | URL | Request, init: RequestInit = {}) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (/\/api\/organizations\/[^/]+\/people$/.test(url.split("?")[0]!))
      return Response.json({ people: [], invites: [] });
    if (/\/api\/organizations\/[^/]+\/invites$/.test(url.split("?")[0]!)) return Response.json({ invites: [] });
    return original(input, init);
  }) as typeof fetch;
  await render();
  const rules = document.querySelector("[data-testid=private-rules]")!;
  assert.match(rules.textContent!, /Members of this room approve the bots' requests/);
  assert.match(rules.textContent!, /Off: only admins approve\./);
  assert.match(rules.textContent!, /What a bot remembers can show up for whoever talks to it\./);
  const toggle = (label: RegExp) =>
    [...rules.querySelectorAll<HTMLButtonElement>("[role=switch]")].find((one) =>
      label.test(one.getAttribute("aria-label") ?? ""),
    )!;
  await click(toggle(/Financeiro: Members of this room approve/));
  assert.deepEqual(
    posted.map((call) => call.body),
    [{ membersApprove: { "r-fin": true } }],
  );
  assert.match(
    rules.textContent!,
    /On: Members approve in this room\. Full access and “approve everything” never leave the server owner\./,
  );
  await click(toggle(/Private conversations with Contas a pagar/));
  assert.deepEqual(posted.at(-1)!.body, { bots: { contas: true } });
  assert.match(rules.textContent!, /Off by Bruno/);
  await click(toggle(/Financeiro: Private conversations with this room's bots/));
  assert.deepEqual(posted.at(-1)!.body, { rooms: { "r-fin": true } });
});

test("a card open when the rule moves follows it with no reload: the buttons go and the card says only the admins approve", async () => {
  requestsBody = [approval({ mayAnswer: true, why: undefined, forYou: true })];
  await openChat();
  await emitLive("hello", { rooms: [CHAT] });
  assert.ok(named("Approve"), "while it may answer, the buttons are there");
  const reads = calls.filter((call) => call === `GET /api/dm/${CHAT}/requests`).length;
  await emitLive("requests", { roomId: CHAT, requests: [approval()] });
  assert.ok(!named("Approve"), "the rule changed: no button");
  assert.match(document.querySelector("[data-testid=approval-card]")!.textContent!, /Only the admins approve/);
  assert.equal(
    calls.filter((call) => call === `GET /api/dm/${CHAT}/requests`).length,
    reads,
    "told by the channel, not read again",
  );
});

test("on a computer the list is beside the conversation, and what stands alone is in the middle", async () => {
  const css = readFileSync(new URL("../src/people.css", import.meta.url), "utf8");
  const rule = /^\.private-chat \{([^}]*)\}/mu.exec(css)![1]!;
  assert.match(rule, /display: flex/);
  assert.match(rule, /flex-direction: row/);
  assert.match(rule, /flex: 1/, "as wide as the page");
  const of = (selector: string) => css.slice(css.indexOf(`\n${selector} {`)).split("}")[0]!;
  assert.match(of(".people-room-flow"), /minmax\(0, 1fr\)/, "a long link stays inside");
  assert.match(of(".people-room-flow"), /overflow-wrap: break-word/, "and goes on in the next line");
  assert.match(of(".people-composer"), /minmax\(\s*0,\s*1fr\s*\)/);
  assert.match(of(".private-pane"), /width: clamp\(/, "the list gives way");
  assert.match(css, /@container private-col \(max-width: 480px\)[\s\S]*?h1 \{\s*flex-direction: column/, "two lines");
});
