// The whole app run as someone invited (organizations stage 2, boards "45 · Membro · …"): the page asks only what the
// gatekeeper opens to a person (the session, the rooms and the event stream; anything else makes this test fail, as a 404 would
// show up as noise in a real browser), the sidebar is theirs, a Member and a Visitor see their own room, an address that isn't
// theirs is "Not found", and what happens when their access is taken away.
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

const directory = await mkdtemp(join(tmpdir(), "bot-people-app-"));
const src = fileURLToPath(new URL("../src/", import.meta.url));
const bundle = await buildOnce({
  configFile: false,
  logLevel: "silent",
  define: { "process.env.NODE_ENV": '"development"' },
  ssr: { noExternal: true },
  plugins: [
    {
      name: "people-app-test",
      resolveId: (id) => (id.endsWith("virtual:people-app") ? "\0people-app" : undefined),
      load: (id) =>
        id === "\0people-app"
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
    ssr: "virtual:people-app",
    write: false,
    rollupOptions: { output: { entryFileNames: "entry.mjs", codeSplitting: false } },
  },
});
for (const output of bundle.output) {
  const file = join(directory, output.fileName);
  await mkdir(dirname(file), { recursive: true });
  await writeFile(file, output.type === "chunk" ? output.code : output.source);
}

type Role = "visitor" | "member" | "admin";
const FIN = "r-fin";
const FECH = "r-fech";
const REL = "r-rel";
const names: Record<string, string> = { [FIN]: "Financeiro", [FECH]: "Fechamento mensal", [REL]: "Relatórios" };
const bot = (slug: string) => ({
  slug,
  name: slug,
  label: "",
  color: "teal",
  shape: "sphere",
  avatarImage: null,
  threadId: null,
});
const summary = (id: string, extra: object = {}) => ({
  id,
  name: names[id],
  description: "",
  section: null,
  pinned: false,
  mode: "panel",
  members: [bot("alpha"), bot("beta")],
  lastTurnAt: null,
  lastActivityAt: null,
  lastText: "",
  queued: 0,
  running: false,
  ...extra,
});
const roomView = (id: string, extra: object = {}) => ({
  id,
  name: names[id],
  description: "",
  guidance: "",
  section: null,
  pinned: false,
  createdAt: "2026-12-18T00:00:00.000Z",
  settings: { mode: "panel", defaultResponder: "lead", lead: "alpha" },
  members: [bot("alpha"), bot("beta")],
  formerMembers: [],
  turns: [
    {
      id: "t1",
      at: "2026-12-18T20:00:00.000Z",
      text: "@Alpha paga o boleto da AWS",
      mentions: ["alpha"],
      replyTo: null,
      status: "done",
      runs: [],
      author: { personId: "p-bruno", name: "Bruno", serverOwner: true, role: null },
    },
    {
      id: "t2",
      at: "2026-12-18T20:05:00.000Z",
      text: "Quando fechar me avisem",
      mentions: [],
      replyTo: null,
      status: "done",
      runs: [],
      author: { personId: "p-ana", name: "Ana Beatriz", serverOwner: false, role: "member" },
    },
  ],
  ...extra,
});
const member = (orgId: string, name: string, role: Role, roomIds: string[]) => ({
  orgId,
  name,
  color: "teal",
  logo: null,
  role,
  roomIds,
  owner: { name: "Bruno" },
  invitedBy: { name: "Carla" },
});
const person = (memberships: object[]) => ({
  id: "p-ana",
  name: "Ana Beatriz",
  email: "ana@empresa.test",
  color: "green",
  role: "person",
  memberships,
});

let serial = 0;
let app: any;
let root: any;
let host: HTMLElement;
let calls: string[];
let sessionBody: () => unknown;
let rooms: object[];
let roomBodies: Record<string, object>;
let requestBodies: Record<string, object[]>;
let homeBody: { needs: object[]; rooms: object[] };
let answerReply: (path: string, body: any) => Response;
const posted: { path: string; body: any }[] = [];
const answers = () => posted.filter((call) => call.path.includes("/requests/"));

class FakeEventSource {
  static all: FakeEventSource[] = [];
  listeners = new Map<string, Array<() => void>>();
  onerror: (() => void) | null = null;
  url: string;
  constructor(url: string) {
    this.url = url;
    FakeEventSource.all.push(this);
  }
  addEventListener(type: string, fn: () => void) {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), fn]);
  }
  emit(type: string) {
    for (const fn of this.listeners.get(type) ?? []) fn();
  }
  close() {}
}
(globalThis as { EventSource?: unknown }).EventSource = FakeEventSource;
const flush = () => new Promise((resolve) => setTimeout(resolve, 5));

beforeEach(async () => {
  localStorage.clear();
  window.happyDOM.setURL("https://kinbot.example/");
  calls = [];
  FakeEventSource.all = [];
  app = await import(`${pathToFileURL(join(directory, "entry.mjs")).href}?test=${++serial}`);
  app.setPersonMode(false);
  rooms = [];
  roomBodies = {};
  requestBodies = {};
  homeBody = { needs: [], rooms: [] };
  answerReply = () => Response.json({ ok: true, answered: null });
  posted.length = 0;
  sessionBody = () => ({ authenticated: true, passwordRequired: true, accessLogin: false, person: person([]) });
  // ONLY what the gatekeeper opens to a person. Anything else is a request a real browser would have answered with a 404.
  globalThis.fetch = (async (input: string | URL | Request, init: RequestInit = {}) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const path = url.split("?")[0]!;
    calls.push(`${init.method ?? "GET"} ${path}`);
    if (path === "/api/session") return Response.json(sessionBody());
    if (path === "/api/rooms") return Response.json({ rooms });
    const one = /^\/api\/rooms\/([^/]+)$/.exec(path);
    if (one)
      return roomBodies[one[1]!]
        ? Response.json({ room: roomBodies[one[1]!] })
        : Response.json({ error: "not found" }, { status: 404 });
    if (/^\/api\/rooms\/[^/]+\/messages$/.test(path)) return Response.json({ turn: { id: "t3" } }, { status: 202 });
    // People in rooms (#366): the room's requests and answering one, Início / Needs you, and "seen".
    const requests = /^\/api\/rooms\/([^/]+)\/requests$/.exec(path);
    if (requests && !init.method) return Response.json({ requests: requestBodies[requests[1]!] ?? [] });
    if (/^\/api\/rooms\/[^/]+\/requests\/[^/]+\/(approve|deny|answer)$/.test(path) && init.method === "POST") {
      const body = JSON.parse(String(init.body));
      posted.push({ path, body });
      return answerReply(path, body);
    }
    if (path === "/api/home" && !init.method) return Response.json(homeBody);
    if (path === "/api/home/seen" && init.method === "POST") {
      posted.push({ path, body: JSON.parse(String(init.body)) });
      return Response.json({ ok: true });
    }
    throw new Error(`A person's app asked for ${init.method ?? "GET"} ${url}`);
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
  });
const buttons = () => [...document.querySelectorAll<HTMLButtonElement>("button")];
const named = (label: string | RegExp) =>
  buttons().find((b) => {
    const words = (b.getAttribute("aria-label") ?? b.textContent ?? "").trim();
    return typeof label === "string" ? words === label || b.textContent!.trim() === label : label.test(words);
  });
const over = () => document.querySelector(".acc-over")?.textContent ?? "";
const sidebar = () => document.querySelector("[data-person-sidebar]")!.textContent ?? "";

function asMember(role: Role, roomIds: string[] = [FIN, FECH], org = "org_aaaaaaaaaaaa", orgName = "Empresa") {
  sessionBody = () => ({
    authenticated: true,
    passwordRequired: true,
    accessLogin: false,
    person: person([member(org, orgName, role, roomIds)]),
  });
  rooms = roomIds.map((id) => summary(id));
  roomBodies = Object.fromEntries(roomIds.map((id) => [id, roomView(id)]));
}

test("a member's app asks only for the session, the rooms, Início and the event stream, and shows Início, Needs you and their rooms", async () => {
  asMember("member");
  await render();
  assert.deepEqual([...new Set(calls)].toSorted(), ["GET /api/home", "GET /api/rooms", "GET /api/session"]);
  assert.equal(FakeEventSource.all.length, 1, "the event stream is open");
  assert.equal(FakeEventSource.all[0]!.url, "/api/events");
  const nav = sidebar();
  for (const present of ["Home", "Needs you", "Financeiro", "Fechamento mensal", "Ana Beatriz", "Member · Empresa"])
    assert.ok(nav.includes(present), present);
  for (const absent of ["Bots", "All chats", "Routines", "Work", "Bot map", "New bot", "Relatórios"])
    assert.ok(!nav.includes(absent), `no ${absent}`);
  assert.ok(!document.querySelector("[aria-label='Search']"), "no search of the owner's chats");
});

test("the first access says who invited them and which rooms; opening a room ends the welcome, and a person with none is told whom to ask", async () => {
  asMember("member");
  await render();
  assert.match(text(), /Welcome to Empresa, Ana Beatriz/);
  // Whoever invited them gave the rooms, not the server owner.
  assert.match(text(), /Carla gave you 2 rooms: Fechamento mensal and Financeiro/);
  await click(named("Open Fechamento mensal"));
  await click(named("Home"));
  assert.doesNotMatch(text(), /Welcome to Empresa/, "only the first time");
  assert.match(text(), /Good (morning|afternoon|evening), Ana Beatriz/);
});

test("a person with no room is told whom to ask", async () => {
  asMember("member", []);
  await render();
  assert.match(text(), /No room given yet/);
  assert.match(text(), /Ask Bruno to give you a room/);
});

test("a room names the author of every message, and a member who may write has the composer", async () => {
  asMember("member");
  await render();
  await click(named(/Open room Financeiro/));
  const flow = document.querySelector(".people-room-flow")!;
  assert.match(flow.textContent!, /Bruno/);
  assert.match(flow.textContent!, /Server owner/, "the owner is marked");
  assert.match(flow.textContent!, /You/, "their own message is theirs");
  assert.ok(document.querySelector(".people-composer textarea"), "a member writes");
  assert.ok(!document.querySelector("[data-testid=read-only]"));
  assert.ok(calls.includes("GET /api/rooms/r-fin"));
  assert.ok(
    calls.every((call) => !call.includes("/t3")),
    "never T3",
  );
});

const request = (extra: object = {}) => ({
  state: "waiting",
  kind: "approval",
  roomId: FIN,
  threadId: "th-contas",
  requestId: "rq1",
  slug: "contas",
  botName: "Contas a pagar",
  what: "command",
  at: "2026-12-18T20:10:00.000Z",
  askedBy: { personId: "p-ana", name: "Ana Beatriz", serverOwner: false, role: "member" },
  forYou: false,
  mayAnswer: false,
  answered: null,
  ...extra,
});
const cards = () => [...document.querySelectorAll("[data-testid=approval-card]")];
const byBruno = { by: { personId: "p-bruno", name: "Bruno", serverOwner: true }, at: "2026-12-18T20:12:00.000Z" };

test("a member sees that only the admins approve and who was told; there is no button to approve", async () => {
  asMember("member");
  requestBodies[FIN] = [request({ why: "admins-approve" })];
  await render();
  await click(named(/Open room Financeiro/));
  assert.ok(calls.includes("GET /api/rooms/r-fin/requests"));
  const card = document.querySelector("[data-testid=approval-card]")!;
  assert.match(card.textContent!, /Only the admins approve/);
  assert.match(card.textContent!, /Contas a pagar wants to run a command/);
  assert.match(card.textContent!, /Bruno was told/);
  assert.equal(card.querySelectorAll("button").length, 0);
});

test("a visitor reads: no composer, the sentence instead, an open approval is hidden and an answered one is a receipt", async () => {
  asMember("visitor", [REL]);
  requestBodies[REL] = [
    request({ roomId: REL, why: "visitors-read" }),
    request({ roomId: REL, requestId: "rq2", state: "answered", answered: { ...byBruno, decision: "accept" } }),
  ];
  await render();
  assert.match(text(), /Carla gave you 1 room to read: Relatórios/);
  await click(named(/Open room Relatórios/));
  assert.ok(!document.querySelector(".people-composer"), "no composer");
  assert.match(document.querySelector("[data-testid=read-only]")!.textContent!, /You can only read this room/);
  assert.ok(!document.querySelector("[data-testid=approval-card]"), "an open approval isn't theirs to know");
  assert.match(text(), /Bruno approved at/);
});

test("an admin approves with the request's thread, and a request someone else answered first says who", async () => {
  asMember("admin");
  requestBodies[FIN] = [request({ mayAnswer: true, forYou: true }), request({ requestId: "rq2", threadId: "th-2" })];
  requestBodies[FIN][1] = { ...requestBodies[FIN][1]!, mayAnswer: true };
  answerReply = (path) =>
    path.includes("/rq2/")
      ? Response.json(
          { error: "Already answered.", code: "already-answered", answered: { ...byBruno, decision: "decline" } },
          { status: 409 },
        )
      : Response.json({
          ok: true,
          answered: {
            ...byBruno,
            by: { personId: "p-ana", name: "Ana Beatriz", serverOwner: false },
            decision: "accept",
          },
        });
  await render();
  await click(named(/Open room Financeiro/));
  assert.equal(cards().length, 2);
  await click([...cards()[0]!.querySelectorAll("button")].find((b) => b.textContent === "Approve"));
  assert.deepEqual(answers()[0], { path: "/api/rooms/r-fin/requests/rq1/approve", body: { threadId: "th-contas" } });
  await click([...cards().at(-1)!.querySelectorAll("button")].find((b) => b.textContent === "Deny"));
  assert.deepEqual(answers()[1], { path: "/api/rooms/r-fin/requests/rq2/deny", body: { threadId: "th-2" } });
  assert.match(text(), /Ana Beatriz approved at/);
  assert.match(text(), /Bruno declined at/, "the 409 names who was first");
});

test("a question for them can be dismissed, with its thread", async () => {
  asMember("member");
  requestBodies[FIN] = [request({ kind: "question", what: "user_input", mayAnswer: true, forYou: true })];
  await render();
  await click(named(/Open room Financeiro/));
  assert.match(text(), /A question for you/);
  assert.match(text(), /Contas a pagar has a question/);
  await click(named("Dismiss"));
  assert.deepEqual(answers()[0], {
    path: "/api/rooms/r-fin/requests/rq1/answer",
    body: { threadId: "th-contas", dismiss: true },
  });
});

test("a bot that doesn't answer guests says so under the message, and a message with no author is the server owner's", async () => {
  asMember("member");
  roomBodies[FIN] = roomView(FIN, {
    turns: [
      {
        id: "t0",
        at: "2026-12-18T19:00:00.000Z",
        text: "Antes das contas",
        mentions: [],
        replyTo: null,
        status: "done",
        runs: [],
      },
      {
        id: "t1",
        at: "2026-12-18T20:00:00.000Z",
        text: "@alpha oi",
        mentions: ["alpha"],
        replyTo: null,
        status: "done",
        runs: [],
        author: { personId: "p-ana", name: "Ana Beatriz", serverOwner: false, role: "member" },
        skipped: [{ slug: "alpha", reasons: ["codex"] }],
      },
    ],
  });
  await render();
  await click(named(/Open room Financeiro/));
  assert.match(
    document.querySelector("[data-testid=skipped]")!.textContent!,
    /alpha doesn't answer guests: it runs on Codex/,
  );
  assert.doesNotMatch(document.querySelector(".people-room-flow")!.textContent!, /Someone/);
  assert.match(document.querySelector(".people-room-flow")!.textContent!, /Bruno/);
});

test("Needs you and Início's unread come from the gateway, and opening a room tells it the room was seen", async () => {
  asMember("member");
  homeBody = {
    needs: [
      {
        id: "th-contas:rq1",
        kind: "question",
        roomId: FIN,
        roomName: "Financeiro",
        slug: "contas",
        botName: "Contas a pagar",
        at: "2026-12-18T20:10:00.000Z",
        mayAnswer: true,
      },
      {
        id: "failed:r-fech:t9",
        kind: "failed",
        roomId: FECH,
        roomName: "Fechamento mensal",
        slug: null,
        botName: null,
        at: null,
        mayAnswer: false,
      },
    ],
    rooms: [
      { roomId: FIN, name: "Financeiro", unread: true, count: 2, lastNewsAt: null, seenAt: null },
      { roomId: FECH, name: "Fechamento mensal", unread: false, count: 0, lastNewsAt: null, seenAt: null },
    ],
  };
  await render();
  assert.match(sidebar(), /Needs you2/, "two things wait, as the gateway counts them");
  await click(named("Needs you"));
  const needs = document.querySelector("[data-testid=needs]")!.textContent!;
  assert.match(needs, /Contas a pagar has a question for you/);
  assert.match(needs, /Nobody could answer your message in #Fechamento mensal/);
  await click(named(/Open room Financeiro/));
  assert.deepEqual(
    posted.find((call) => call.path === "/api/home/seen"),
    { path: "/api/home/seen", body: { roomId: FIN } },
  );
});

test("a message sent from the composer goes to the room's route and nowhere else", async () => {
  asMember("member");
  await render();
  await click(named(/Open room Financeiro/));
  const field = document.querySelector<HTMLTextAreaElement>(".people-composer textarea")!;
  await app.act(async () => {
    Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, "value")!.set!.call(
      field,
      "Posso fechar amanhã?",
    );
    field.dispatchEvent(new window.Event("input", { bubbles: true }));
    await flush();
  });
  await click(document.querySelector(".people-send"));
  assert.ok(calls.includes("POST /api/rooms/r-fin/messages"));
});

test("an address that isn't theirs is Not found: a bot, a thread, the vault; a room they weren't given; a section they don't have", async () => {
  asMember("member");
  for (const [url, why] of [
    ["https://kinbot.example/?bot=alpha", "a bot"],
    ["https://kinbot.example/?page=work", "a page of the owner's"],
    ["https://kinbot.example/?page=settings&section=vault", "the vault"],
    ["https://kinbot.example/?page=settings&section=people", "People, for a member"],
    ["https://kinbot.example/?room=r-secret", "a room they weren't given"],
  ] as const) {
    await app.act(async () => root.unmount());
    app.useApp.setState({ page: null, selectedRoom: null, roomGone: false, settingsSection: null });
    root = app.createRoot(host);
    window.happyDOM.setURL(url);
    await render();
    assert.ok(document.querySelector("[data-testid=not-found]"), why);
    assert.match(text(), /Not found/);
    assert.doesNotMatch(text(), /Bot map/);
  }
});

test("Settings has their account and how it looks, and People only for an admin", async () => {
  asMember("member");
  window.happyDOM.setURL("https://kinbot.example/?page=settings");
  await render();
  const nav = document.querySelector("nav[aria-label='Settings sections']")!;
  assert.deepEqual(
    [...nav.querySelectorAll("button")].map((b) => b.textContent),
    ["Your account", "Appearance"],
  );
});

test("an admin's Settings also has People", async () => {
  asMember("admin");
  window.happyDOM.setURL("https://kinbot.example/?page=settings");
  await render();
  const adminNav = document.querySelector("nav[aria-label='Settings sections']")!;
  assert.deepEqual(
    [...adminNav.querySelectorAll("button")].map((b) => b.textContent),
    ["Your account", "Appearance", "People"],
  );
});

test("the switcher lists only the organizations they are in and has no way to make one", async () => {
  sessionBody = () => ({
    authenticated: true,
    passwordRequired: true,
    accessLogin: false,
    person: person([
      member("org_aaaaaaaaaaaa", "Empresa", "member", [FIN]),
      member("org_bbbbbbbbbbbb", "Instituto", "visitor", [REL]),
    ]),
  });
  rooms = [summary(FIN), summary(REL)];
  roomBodies = { [FIN]: roomView(FIN), [REL]: roomView(REL) };
  await render();
  assert.ok(sidebar().includes("Financeiro") && !sidebar().includes("Relatórios"), "the one in view");
  await click(document.querySelector(".org-trigger"));
  const items = [...document.querySelectorAll("[role=menuitemradio]")].map((item) => item.textContent);
  assert.equal(items.length, 2);
  assert.ok(items[0]!.includes("Empresa") && items[1]!.includes("Instituto"));
  assert.ok(!named("New organization") && !named("Set up this organization"));
  await click(document.querySelectorAll("[role=menuitemradio]")[1]);
  await flush();
  assert.ok(sidebar().includes("Relatórios") && !sidebar().includes("Financeiro"));
  assert.ok(!calls.some((call) => call.startsWith("PUT")), "switching changes nothing on the gateway");
});

test("when an organization is taken away the screen says so and offers the other; when the session ends it says that", async () => {
  sessionBody = () => ({
    authenticated: true,
    passwordRequired: true,
    accessLogin: false,
    person: person([
      member("org_aaaaaaaaaaaa", "Empresa", "member", [FIN]),
      member("org_bbbbbbbbbbbb", "Pessoal de Ana", "admin", []),
    ]),
  });
  rooms = [summary(FIN)];
  roomBodies = { [FIN]: roomView(FIN) };
  await render();
  // Bruno takes Ana out of Empresa while she looks at it.
  sessionBody = () => ({
    authenticated: true,
    passwordRequired: true,
    accessLogin: false,
    person: person([member("org_bbbbbbbbbbbb", "Pessoal de Ana", "admin", [])]),
  });
  await app.act(async () => {
    FakeEventSource.all[0]!.emit("rooms");
    await flush();
    await flush();
  });
  // The server doesn't say who removed them, so no name is guessed.
  assert.match(over(), /Your access to Empresa was taken away/);
  assert.doesNotMatch(over(), /Bruno/);
  assert.match(over(), /You are still in Pessoal de Ana/);
  assert.ok(named("Open Pessoal de Ana") && named(/sign out/i));
  await click(named("Open Pessoal de Ana"));
  assert.equal(document.querySelector(".acc-over"), null);
  assert.equal(app.useOrganizations.getState().current, "org_bbbbbbbbbbbb");
  // Their last organization: every session of theirs ends.
  sessionBody = () => ({ authenticated: false, passwordRequired: true, accessLogin: false });
  await app.act(async () => {
    FakeEventSource.all[0]!.emit("rooms");
    await flush();
    await flush();
  });
  assert.match(over(), /Your session ended/);
  assert.match(over(), /took your access to Pessoal de Ana\. What you were writing wasn't kept/);
  assert.ok(named("Got it"));
});

test("a room taken away while they look at it says so and leads to another", async () => {
  asMember("member", [FIN, FECH]);
  await render();
  await click(named(/Open room Financeiro/));
  assert.ok(document.querySelector(".people-room"));
  asMember("member", [FECH]);
  delete roomBodies[FIN];
  await app.act(async () => {
    FakeEventSource.all[0]!.emit("rooms");
    await flush();
    await flush();
    await flush();
  });
  const notice = document.querySelector("[data-testid=room-removed]")!;
  assert.match(notice.textContent!, /Your access to Financeiro was taken away/);
  assert.match(notice.textContent!, /The other rooms are still open/);
  await click(notice.querySelector("button"));
  assert.ok(document.querySelector(".people-room"), "on the room they still have");
  assert.equal(app.useApp.getState().selectedRoom, FECH);
});

test("the person's mark is kept, so a device that was theirs never opens the owner's copy", async () => {
  asMember("member");
  await render();
  assert.equal(localStorage.getItem("kinbot.person"), "1");
});

test("the first access with nobody known to have invited them says it without a name", async () => {
  asMember("member");
  const body = sessionBody() as { person: { memberships: { invitedBy: unknown }[] } };
  body.person.memberships[0]!.invitedBy = null;
  sessionBody = () => body;
  await render();
  assert.match(text(), /You were given access to 2 rooms: Fechamento mensal and Financeiro/);
});

// ---------- a browser that was the server owner's ----------

const ownerCopy = () =>
  app.writeBoot({
    botsRoot: "/bots",
    executorUrl: null,
    settings: {
      userName: "Bruno's copy",
      timezone: "UTC",
      autoReview: true,
      theme: "dark",
      sections: [],
      rules: { alwaysAsk: [], allowWithoutAsking: [] },
    },
    bots: [
      {
        slug: "contas",
        name: "Contas a pagar",
        label: "",
        primary: true,
        hidden: false,
        pinned: false,
        mainThreadId: "m-contas",
        projectId: "p-contas",
        workspaceRoot: "/bots/contas",
        createdAt: "2026-01-01T00:00:00Z",
      },
    ],
    historical: [],
    personId: "p-bruno",
  });

class SpySocket {
  static CONNECTING = 0;
  static OPEN = 1;
  static CLOSING = 2;
  static CLOSED = 3;
  static opened: string[] = [];
  readyState = 0;
  constructor(url: string) {
    SpySocket.opened.push(url);
  }
  addEventListener() {}
  close() {}
}

test("a person signing in on the owner's browser never sees the owner's copy: it goes, and nothing of the owner's starts", async () => {
  asMember("member");
  await ownerCopy();
  const ownerJobs: string[] = [];
  app.whenSignedInAsOwner(() => ownerJobs.push("push"));
  SpySocket.opened = [];
  const real = globalThis.WebSocket;
  (globalThis as { WebSocket?: unknown }).WebSocket = SpySocket;
  try {
    await render();
    await app.act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 400));
      await flush();
    });
  } finally {
    (globalThis as { WebSocket?: unknown }).WebSocket = real;
  }
  // The real boot asked only what a person may, and drew the person's app, not the copy.
  assert.deepEqual([...new Set(calls)].toSorted(), ["GET /api/home", "GET /api/rooms", "GET /api/session"]);
  assert.ok(sidebar().includes("Ana Beatriz"));
  assert.ok(!text().includes("Contas a pagar"), "no bot of the owner's copy is drawn");
  assert.equal(await app.readBoot(), null, "the owner's copy is gone from the device");
  assert.deepEqual(SpySocket.opened, [], "T3 is never opened");
  assert.deepEqual(ownerJobs, [], "push and presence never start");
  assert.equal(app.useApp.getState().ownerConfirmed, false);
});

test("an owner's copy waiting for a slow gateway opens neither T3 nor push until the gateway says it is the owner", async () => {
  await ownerCopy();
  const ownerJobs: string[] = [];
  app.whenSignedInAsOwner(() => ownerJobs.push("push"));
  SpySocket.opened = [];
  const real = globalThis.fetch;
  const realSocket = globalThis.WebSocket;
  (globalThis as { WebSocket?: unknown }).WebSocket = SpySocket;
  // The session never answers; anything else answers empty.
  globalThis.fetch = (async (input: string | URL | Request) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (url.startsWith("/api/session")) return new Promise(() => {});
    return Response.json({});
  }) as typeof fetch;
  try {
    await render();
    await app.act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 400));
      await flush();
    });
    assert.equal(app.useApp.getState().auth, "ready", "the copy paints");
    assert.deepEqual(SpySocket.opened, [], "but T3 waits for the gateway");
    assert.deepEqual(ownerJobs, [], "and so do push and presence");
  } finally {
    globalThis.fetch = real;
    (globalThis as { WebSocket?: unknown }).WebSocket = realSocket;
  }
});

test("a room's draft is the person's own: kept under their id, never read by the next person at this browser", async () => {
  // What someone else left in this room on this browser is not shown to Ana.
  localStorage.setItem("kinbot.room.draft.p-bruno.r-fin", JSON.stringify({ text: "Bruno's draft", attachments: [] }));
  localStorage.setItem("kinbot.room.draft.r-fin", JSON.stringify({ text: "an old shared draft", attachments: [] }));
  asMember("member");
  await render();
  await click(named(/Open room Financeiro/));
  const field = document.querySelector<HTMLTextAreaElement>(".people-composer textarea")!;
  assert.equal(field.value, "", "nobody else's draft");
  await app.act(async () => {
    Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, "value")!.set!.call(field, "meu rascunho");
    field.dispatchEvent(new window.Event("input", { bubbles: true }));
    await flush();
  });
  assert.match(localStorage.getItem("kinbot.room.draft.p-ana.r-fin") ?? "", /meu rascunho/);
  assert.match(localStorage.getItem("kinbot.room.draft.p-bruno.r-fin") ?? "", /Bruno's draft/, "Bruno's stays his");
});
