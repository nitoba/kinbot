// The whole app run as someone invited (organizations stage 2, boards "45 · Membro · …"): the page asks only what the
// gatekeeper opens to a person (the session, the rooms, the event stream and, in a room, its live channel; anything else makes this test fail, as a 404 would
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

// The room's own upload route, by XMLHttpRequest (fetch can't say how far a body has gone). A test says what each file gets.
type UploadAnswer = { status: number; body: object; held?: Promise<void>; progress?: number[] };
const uploads: { url: string; name: string; type: string; size: number }[] = [];
/** The uploads the page stopped (the X on a row on its way, or leaving the room). */
let aborted: string[] = [];
let uploadReply: (file: File) => UploadAnswer;
const uploaded = (over: object = {}) => ({
  id: "f1".padEnd(32, "0"),
  type: "file",
  name: "balanco.pdf",
  mimeType: "application/pdf",
  sizeBytes: 2048,
  url: `/api/rooms/${"r-fin"}/files/${"f1".padEnd(32, "0")}`,
  ...over,
});
class FakeUpload {
  listeners = new Map<string, Array<(event: object) => void>>();
  headers: Record<string, string> = {};
  upload = { addEventListener: (type: string, fn: (event: object) => void) => this.on(type, fn) };
  status = 0;
  responseText = "";
  url = "";
  on(type: string, fn: (event: object) => void) {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), fn]);
  }
  addEventListener(type: string, fn: (event: object) => void) {
    this.on(type, fn);
  }
  emit(type: string, event: object = {}) {
    for (const fn of this.listeners.get(type) ?? []) fn(event);
  }
  open(_method: string, url: string) {
    this.url = url;
  }
  setRequestHeader(name: string, value: string) {
    this.headers[name.toLowerCase()] = value;
  }
  abort() {
    aborted.push(decodeURIComponent(/name=([^&]+)/.exec(this.url)![1]!));
    this.emit("abort");
  }
  send(file: File) {
    uploads.push({
      url: this.url,
      name: decodeURIComponent(/name=([^&]+)/.exec(this.url)![1]!),
      type: this.headers["content-type"]!,
      size: file.size,
    });
    const reply = uploadReply(file);
    void (async () => {
      for (const loaded of reply.progress ?? [])
        this.emit("progress", { lengthComputable: true, loaded, total: file.size });
      await reply.held;
      this.status = reply.status;
      this.responseText = JSON.stringify(reply.body);
      this.emit("load");
    })();
  }
}
(globalThis as { XMLHttpRequest?: unknown }).XMLHttpRequest = FakeUpload;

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
let dmBody: { organizations: object[] };
let answerReply: (path: string, body: any) => Response;
/** What the room's message route answers (a 202 unless a test says a limit stopped it). */
let messageReply: (body: any) => Response;
const posted: { path: string; body: any }[] = [];
const answers = () => posted.filter((call) => call.path.includes("/requests/"));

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
  /** A frame of the stream: its `data` is the event as JSON (the live channel's events carry their own type). */
  emit(type: string, data: object = {}) {
    for (const fn of this.listeners.get(type) ?? []) fn({ data: JSON.stringify({ type, ...data }) });
  }
  close() {
    this.closed = true;
  }
}
/** The live channel (`/api/room-live`) the page opened, while it looks at a room. */
const liveStream = () => FakeEventSource.all.findLast((stream) => stream.url === "/api/room-live" && !stream.closed);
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
  dmBody = { organizations: [] };
  answerReply = () => Response.json({ ok: true, answered: null });
  messageReply = () => Response.json({ turn: { id: "t3" } }, { status: 202 });
  uploads.length = 0;
  uploadReply = () => ({ status: 201, body: { file: uploaded() } });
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
    if (/^\/api\/rooms\/[^/]+\/messages$/.test(path)) {
      const body = JSON.parse(String(init.body));
      posted.push({ path, body });
      return messageReply(body);
    }
    // Needs you: a dismissal the person's own file keeps (the same route the owner's page uses, answered for the one who asks).
    if (path === "/api/needs/dismissed" && init.method === "POST") {
      posted.push({ path, body: JSON.parse(String(init.body)) });
      return Response.json({ dismissed: {} });
    }
    // People in rooms (#366): the room's requests and answering one, Início / Needs you, and "seen".
    const requests = /^\/api\/rooms\/([^/]+)\/requests$/.exec(path);
    if (requests && !init.method) return Response.json({ requests: requestBodies[requests[1]!] ?? [] });
    if (/^\/api\/rooms\/[^/]+\/requests\/[^/]+\/(approve|deny|answer)$/.test(path) && init.method === "POST") {
      const body = JSON.parse(String(init.body));
      posted.push({ path, body });
      return answerReply(path, body);
    }
    if (path === "/api/home" && !init.method) return Response.json(homeBody);
    // Private chats (stage 3): the list of what a Member and above may talk to alone.
    if (path === "/api/dm" && !init.method) return Response.json(dmBody);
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
  assert.deepEqual([...new Set(calls)].toSorted(), [
    "GET /api/dm",
    "GET /api/home",
    "GET /api/rooms",
    "GET /api/session",
  ]);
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

test("an admin's Settings also has Bots, Connectors, Vault, Organization, People, Team usage and the Log", async () => {
  asMember("admin");
  window.happyDOM.setURL("https://kinbot.example/?page=settings");
  await render();
  const adminNav = document.querySelector("nav[aria-label='Settings sections']")!;
  assert.deepEqual(
    [...adminNav.querySelectorAll("button")].map((b) => b.textContent),
    [
      "Your account",
      "Appearance",
      "Organization",
      "People",
      "Roles",
      "Team usage",
      "Log",
      "Bots",
      "Connectors",
      "Vault",
    ],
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
  assert.deepEqual([...new Set(calls)].toSorted(), [
    "GET /api/dm",
    "GET /api/home",
    "GET /api/rooms",
    "GET /api/session",
  ]);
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
  window.dispatchEvent(new window.Event("pagehide")); // leaving writes what still waits
  assert.match(localStorage.getItem("kinbot.room.draft.p-ana.r-fin") ?? "", /meu rascunho/);
  assert.match(localStorage.getItem("kinbot.room.draft.p-bruno.r-fin") ?? "", /Bruno's draft/, "Bruno's stays his");
});

const BOT_REPLY = (extra: object = {}) => ({
  slug: "alpha",
  name: "alpha",
  status: "done",
  text: "",
  startedAt: null,
  at: null,
  progress: null,
  files: [],
  ...extra,
});
const emitLive = (type: string, data: object) =>
  app.act(async () => {
    liveStream()!.emit(type, data);
    await flush();
  });
const flow = () => document.querySelector(".people-room-flow")!.textContent!;
const readsOf = (route: string) => calls.filter((call) => call === `GET ${route}`).length;

test("in a room the live channel keeps the room and its requests: a `rooms` event doesn't read them again, and leaving lets go of it", async () => {
  asMember("member");
  await render();
  assert.equal(liveStream(), undefined, "not at Início: only the event stream is open");
  await click(named(/Open room Financeiro/));
  const live = liveStream();
  assert.ok(live, "a room opens the live channel");
  assert.deepEqual(
    FakeEventSource.all.map((stream) => stream.url),
    ["/api/events", "/api/room-live"],
  );
  await emitLive("hello", { rooms: [FIN] }); // the channel says it is open: the page stops asking
  const before = [readsOf("/api/rooms/r-fin"), readsOf("/api/rooms/r-fin/requests")];
  await app.act(async () => {
    FakeEventSource.all[0]!.emit("rooms");
    await flush();
    await flush();
  });
  assert.deepEqual([readsOf("/api/rooms/r-fin"), readsOf("/api/rooms/r-fin/requests")], before, "nothing asked again");
  // Without the channel (it broke, or hasn't said hello) the old way: a `rooms` event reads the room.
  live!.onerror?.();
  await app.act(async () => {
    FakeEventSource.all[0]!.emit("rooms");
    await flush();
    await flush();
  });
  assert.equal(readsOf("/api/rooms/r-fin"), before[0]! + 1, "no channel: the room is read again");
  await click(named("Home"));
  assert.equal(live!.closed, true, "leaving the room lets go of the channel");
  assert.equal(liveStream(), undefined);
});

test("a message, a bot at work, its words as they come and its files arrive by the live channel; the bots' own rows are not 'answering'", async () => {
  asMember("member");
  await render();
  await click(named(/Open room Financeiro/));
  const turnEvent = {
    roomId: FIN,
    turn: {
      id: "t3",
      at: "2026-12-18T21:00:00.000Z",
      text: "Quanto deu o fechamento?",
      mentions: ["alpha"],
      replyTo: null,
      status: "running",
      attachments: [],
      runs: [{ slug: "alpha" }],
      replies: [],
      author: { personId: "p-ana", name: "Ana Beatriz", serverOwner: false, role: "member" },
    },
  };
  await emitLive("turn", turnEvent);
  assert.match(flow(), /Quanto deu o fechamento\?/);
  await emitLive("reply", {
    roomId: FIN,
    turnId: "t3",
    index: 0,
    reply: BOT_REPLY({
      status: "working",
      startedAt: "2026-12-18T21:00:02.000Z",
      progress: { steps: [{ kind: "read", count: 3 }], tools: [], now: "read", waitingOn: null },
    }),
  });
  assert.match(flow(), /Read 3 files · Reading files…/);
  assert.doesNotMatch(flow(), /is answering/);
  await emitLive("reply", {
    roomId: FIN,
    turnId: "t3",
    index: 0,
    reply: BOT_REPLY({ status: "working", text: "Deu R$ 12", partial: true }),
  });
  await emitLive("reply", {
    roomId: FIN,
    turnId: "t3",
    index: 0,
    reply: { ...BOT_REPLY({ status: "working", partial: true }), text: undefined, textFrom: 9, textAppend: ".400" },
  });
  assert.match(flow(), /Deu R\$ 12\.400/);
  assert.equal(document.querySelector("[data-partial=true]") !== null, true, "the words so far are marked");
  await emitLive("reply", {
    roomId: FIN,
    turnId: "t3",
    index: 0,
    reply: BOT_REPLY({
      text: "Deu R$ 12.400 no mês.",
      at: "2026-12-18T21:00:20.000Z",
      files: [
        {
          id: "k1",
          type: "file",
          name: "fechamento.pdf",
          mimeType: "application/pdf",
          sizeBytes: 9,
          url: `/api/rooms/${FIN}/files/k1`,
        },
      ],
      progress: { steps: [{ kind: "read", count: 3 }], tools: [], now: null, waitingOn: null },
    }),
  });
  assert.match(flow(), /Deu R\$ 12\.400 no mês\./);
  const file = document.querySelector<HTMLAnchorElement>("[data-testid=reply-files] a")!;
  assert.deepEqual([file.textContent, file.getAttribute("href")], ["fechamento.pdf", `/api/rooms/${FIN}/files/k1`]);
  assert.equal(document.querySelector("[data-partial=true]"), null);
  assert.match(flow(), /Read 3 files/, "what it did stays when it is done");
  assert.doesNotMatch(flow(), /Reading files/);
  // A bot that failed, and one the person's message could not reach (told by the message, not by a row of its own).
  await emitLive("reply", {
    roomId: FIN,
    turnId: "t3",
    index: 1,
    reply: BOT_REPLY({ slug: "beta", name: "beta", status: "failed" }),
  });
  assert.match(flow(), /beta couldn't answer\./);
  await emitLive("reply", {
    roomId: FIN,
    turnId: "t3",
    index: 2,
    reply: BOT_REPLY({ slug: "gamma", status: "skipped", reasons: ["codex"] }),
  });
  assert.doesNotMatch(flow(), /gamma/);
  assert.ok(
    calls.every((call) => !call.includes("/t3") && !call.includes("/files")),
    "the page asks for no file itself",
  );
});

test("a reply's images are drawn only when they are the room's own files; any other is a link the person may open", async () => {
  asMember("member");
  await render();
  await click(named(/Open room Financeiro/));
  const key = "a".repeat(32);
  await emitLive("turn", {
    roomId: FIN,
    turn: {
      id: "t9",
      at: "2026-12-18T21:00:00.000Z",
      text: "Mostra o gráfico",
      mentions: ["alpha"],
      replyTo: null,
      status: "done",
      attachments: [],
      runs: [{ slug: "alpha" }],
      replies: [
        BOT_REPLY({
          text: [
            "![pixel](https://tracker.example/p.gif?who=ana)",
            "![other host](//tracker.example/q.png)",
            "![api](/api/settings)",
            `![chart](/api/rooms/${FIN}/files/${key})`,
            "[bad](javascript:alert(1))",
          ].join("\n\n"),
          at: "2026-12-18T21:00:05.000Z",
        }),
      ],
      author: { personId: "p-ana", name: "Ana Beatriz", serverOwner: false, role: "member" },
    },
  });
  const images = [...document.querySelectorAll<HTMLImageElement>(".kin-room-msg img")].map((img) =>
    img.getAttribute("src"),
  );
  assert.deepEqual(images, [`/api/rooms/${FIN}/files/${key}`], "only the room's own file is fetched");
  const links = [...document.querySelectorAll<HTMLAnchorElement>(".kin-room-msg [data-remote-image]")].map((a) => [
    a.textContent,
    a.getAttribute("href"),
  ]);
  assert.deepEqual(links, [
    ["pixel", "https://tracker.example/p.gif?who=ana"],
    ["other host", "//tracker.example/q.png"],
    ["api", "/api/settings"],
  ]);
  assert.equal(document.querySelector('.kin-room-msg a[href^="javascript"]'), null);
});

test("a tail that doesn't follow, and a `resync`, read the room once", async () => {
  asMember("member");
  await render();
  await click(named(/Open room Financeiro/));
  const before = readsOf("/api/rooms/r-fin");
  await emitLive("reply", { roomId: FIN, turnId: "nope", index: 0, reply: BOT_REPLY() });
  await app.act(async () => {
    await flush();
    await flush();
  });
  assert.equal(readsOf("/api/rooms/r-fin"), before + 1, "a reply to a message the page doesn't have: read the room");
  await emitLive("resync", { roomId: FIN });
  await app.act(async () => {
    await flush();
  });
  assert.equal(readsOf("/api/rooms/r-fin"), before + 2);
  await emitLive("room", { roomId: FIN, access: "changed" });
  await app.act(async () => {
    await flush();
  });
  assert.equal(readsOf("/api/rooms/r-fin"), before + 3, "a changed room is read once");
});

test("what the bots wait on is told by the live channel: an approval appears and an answered one becomes a receipt, with no new reading", async () => {
  asMember("member");
  await render();
  await click(named(/Open room Financeiro/));
  assert.equal(cards().length, 0);
  const reads = readsOf("/api/rooms/r-fin/requests");
  await emitLive("requests", { roomId: FIN, requests: [request({ why: "admins-approve" })] });
  assert.match(cards()[0]!.textContent!, /Only the admins approve/);
  await emitLive("requests", {
    roomId: FIN,
    requests: [request({ state: "answered", answered: { ...byBruno, decision: "accept" } })],
  });
  assert.equal(cards().length, 0);
  assert.match(text(), /Bruno approved at/);
  assert.equal(readsOf("/api/rooms/r-fin/requests"), reads, "no new reading");
  await emitLive("requests", { roomId: "another", requests: [request()] });
  assert.equal(cards().length, 0, "another room's requests are not this room's");
});

test("a question is answered where it is asked: its words as text, a choice and a typed answer, sent by the question's ids", async () => {
  asMember("member");
  requestBodies[FIN] = [
    request({
      kind: "question",
      what: "user_input",
      mayAnswer: true,
      forYou: true,
      questions: [
        {
          id: "when",
          header: "Domain",
          question: "When should I switch the domain?",
          options: [
            { label: "As soon as the test passes", value: "now" },
            { label: "Tonight", description: "At 2:00" },
          ],
          multiSelect: false,
          allowCustomAnswer: false,
        },
        {
          id: "copy",
          question: "What should I copy?\n<b>not markup</b>",
          options: [
            { label: "Files", value: "files" },
            { label: "Database", value: "db" },
          ],
          multiSelect: true,
          allowCustomAnswer: true,
        },
      ],
    }),
  ];
  await render();
  await click(named(/Open room Financeiro/));
  const form = document.querySelector("[data-testid=question-form]")!;
  assert.match(form.textContent!, /When should I switch the domain\?/);
  assert.match(form.textContent!, /<b>not markup<\/b>/, "a bot's words are text, never markup");
  assert.equal(form.querySelector("b"), null);
  const send = () => named("Send answer") as HTMLButtonElement;
  assert.equal(send().disabled, true, "every question needs an answer");
  const options = [...form.querySelectorAll<HTMLButtonElement>("button.question-option")];
  const option = (words: string) => options.find((row) => row.textContent!.includes(words));
  await click(option("Tonight"));
  assert.equal(option("Tonight")!.getAttribute("aria-pressed"), "true");
  assert.equal(send().disabled, true);
  await click(option("Files"));
  await click(option("Database"));
  const typed = form.querySelector<HTMLInputElement>("input[type=text]")!;
  await app.act(async () => {
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")!.set!;
    setter.call(typed, "and the mail");
    typed.dispatchEvent(new window.Event("input", { bubbles: true }));
    await flush();
  });
  assert.equal(send().disabled, false);
  answerReply = () =>
    Response.json({
      ok: true,
      answered: { ...byBruno, by: { personId: "p-ana", name: "Ana Beatriz", serverOwner: false } },
    });
  await click(send());
  assert.deepEqual(answers()[0], {
    path: "/api/rooms/r-fin/requests/rq1/answer",
    body: { threadId: "th-contas", answers: { when: "Tonight", copy: ["files", "db", "and the mail"] } },
  });
  assert.match(text(), /Ana Beatriz answered at/, "the card becomes a receipt");
});

test("an answer the gateway refuses says so and keeps the form; a question it can't read can only be dismissed", async () => {
  asMember("member");
  requestBodies[FIN] = [
    request({
      kind: "question",
      what: "user_input",
      mayAnswer: true,
      forYou: true,
      questions: [
        { id: "q", question: "Sure?", options: [{ label: "Yes" }], multiSelect: false, allowCustomAnswer: false },
      ],
    }),
    request({ kind: "question", what: "user_input", requestId: "rq2", mayAnswer: true, forYou: true }),
  ];
  answerReply = () => Response.json({ error: "no", code: "bad-answer" }, { status: 400 });
  await render();
  await click(named(/Open room Financeiro/));
  const forms = document.querySelectorAll("[data-testid=question-form]");
  assert.equal(forms.length, 1, "only the question that came with its words has a form");
  await click(forms[0]!.querySelector("button.question-option"));
  await click(named("Send answer"));
  assert.match(text(), /Couldn't answer\. Try again\./);
  assert.ok(document.querySelector("[data-testid=question-form]"), "the form stays");
  assert.equal(named("Dismiss") !== undefined, true);
});

// ---------- (stage 3) a limit that stops a message, files in a room, and a failure that is dismissed ----------

const fieldOf = () => document.querySelector<HTMLTextAreaElement>(".people-composer textarea")!;
const typeIn = (value: string) =>
  app.act(async () => {
    Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, "value")!.set!.call(fieldOf(), value);
    fieldOf().dispatchEvent(new window.Event("input", { bubbles: true }));
    await flush();
  });
const file = (name: string, type: string, size = 2048) => {
  const one = new window.File(["x"], name, { type });
  Object.defineProperty(one, "size", { value: size });
  return one as unknown as File;
};
const attach = (...files: File[]) =>
  app.act(async () => {
    const input = document.querySelector<HTMLInputElement>("[data-testid=attach-input]")!;
    Object.defineProperty(input, "files", { configurable: true, value: files });
    input.dispatchEvent(new window.Event("change", { bubbles: true }));
    await flush();
    await flush();
  });
const limitReply = (reason: string) => () =>
  Response.json({ error: "stop", code: "spend-limit", reason, resetsAt: "2027-01-01T00:00:00.000Z" }, { status: 429 });

for (const [reason, title, words] of [
  [
    "person-limit",
    /You reached your limit for this month/,
    /Your messages are answered again on .*, or when an admin raises your limit/,
  ],
  [
    "room-limit",
    /This room reached its limit for this month/,
    /Its bots answer again on .*, or when an admin raises the room's limit/,
  ],
  [
    "org-limit",
    /The organization reached its limit for this month/,
    /The bots answer again on .*, or when an admin raises the limit/,
  ],
] as const)
  test(`a message the ${reason} stops stays in the composer, and the room says whose limit it is`, async () => {
    asMember("member");
    messageReply = limitReply(reason);
    await render();
    await click(named(/Open room Financeiro/));
    await typeIn("Posso fechar amanhã?");
    await click(document.querySelector(".people-send"));
    const notice = document.querySelector("[data-testid=limit-hit]")!;
    assert.ok(notice, "the room says so");
    assert.match(notice.textContent!, title);
    assert.match(notice.textContent!, words);
    assert.match(notice.textContent!, /What you wrote is kept/);
    assert.equal(fieldOf().value, "Posso fechar amanhã?", "what they wrote is still there");
    assert.ok(
      document.querySelector<HTMLButtonElement>(".people-send")!.disabled,
      "nothing more is sent while it holds",
    );
    assert.ok(!document.querySelector(".people-composer-error"), "it is not told as an error");
    // After an admin raises it, Try again opens the composer, and the same words go.
    messageReply = () => Response.json({ turn: { id: "t4" } }, { status: 202 });
    await click(named("Try again"));
    assert.ok(!document.querySelector("[data-testid=limit-hit]"));
    await click(document.querySelector(".people-send"));
    assert.equal(posted.filter((call) => call.path.endsWith("/messages")).length, 2);
    assert.equal(fieldOf().value, "", "sent");
  });

test("a bot a limit held back is said in the room as the limit, not as a bot that can't be shared", async () => {
  asMember("member");
  roomBodies[FIN] = roomView(FIN, {
    turns: [
      {
        id: "t1",
        at: "2026-12-18T20:00:00.000Z",
        text: "@Alpha e @Beta",
        mentions: [],
        replyTo: null,
        status: "done",
        runs: [],
        author: { personId: "p-ana", name: "Ana Beatriz", serverOwner: false, role: "member" },
        skipped: [
          { slug: "alpha", reasons: ["person-limit"] },
          { slug: "beta", reasons: ["codex"] },
        ],
      },
    ],
  });
  await render();
  await click(named(/Open room Financeiro/));
  const lines = [...document.querySelectorAll("[data-testid=skipped] li")].map((li) => li.textContent);
  assert.deepEqual(lines, [
    "alpha didn't answer: your limit for this month was reached",
    "beta doesn't answer guests: it runs on Codex",
  ]);
});

test("a member attaches files with the paperclip: each shows how far it went, and the message names them", async () => {
  asMember("member");
  let finish!: () => void;
  uploadReply = (one) => ({
    status: 201,
    body: { file: uploaded({ id: `f-${one.name}`.padEnd(32, "0"), name: one.name }) },
    progress: [512, 1024],
    held: new Promise<void>((resolve) => (finish = resolve)),
  });
  await render();
  await click(named(/Open room Financeiro/));
  assert.ok(named("Attach a file"), "a member has the paperclip");
  await attach(file("balanco.pdf", "application/pdf"));
  const list = document.querySelector("[data-testid=attach-list]")!;
  assert.match(list.textContent!, /Sending balanco\.pdf…/);
  assert.match(list.textContent!, /50%/, "half way");
  assert.equal(list.querySelector("[role=meter]")!.getAttribute("aria-valuenow"), "50");
  assert.deepEqual(uploads, [
    { url: "/api/rooms/r-fin/files?name=balanco.pdf", name: "balanco.pdf", type: "application/pdf", size: 2048 },
  ]);
  assert.ok(document.querySelector<HTMLButtonElement>(".people-send")!.disabled, "it waits for the file");
  await app.act(async () => {
    finish();
    await flush();
  });
  assert.doesNotMatch(list.textContent!, /Sending/);
  assert.match(list.textContent!, /balanco\.pdf/);
  // A file alone is a message.
  await click(document.querySelector(".people-send"));
  const message = posted.find((call) => call.path === "/api/rooms/r-fin/messages")!.body;
  assert.equal(message.text, "");
  assert.deepEqual(
    message.attachments.map((one: { name: string }) => one.name),
    ["balanco.pdf"],
  );
  assert.ok(!("url" in message.attachments[0]), "the page's own address for a file isn't sent");
  assert.ok(!document.querySelector("[data-testid=attach-list]"), "cleared once sent");
});

test("a file taken back out is not sent; a file refused says why for that file, and the others still go", async () => {
  asMember("member");
  uploadReply = (one) =>
    one.name === "virus.exe"
      ? { status: 415, body: { error: "x", code: "type-not-allowed" } }
      : { status: 201, body: { file: uploaded({ id: `f-${one.name}`.padEnd(32, "0"), name: one.name }) } };
  await render();
  await click(named(/Open room Financeiro/));
  await attach(
    file("virus.exe", "application/octet-stream"),
    file("nota.png", "image/png"),
    file("outra.txt", "text/plain"),
  );
  const problems = document.querySelector("[data-testid=attach-problems]")!;
  assert.match(problems.textContent!, /virus\.exe: this kind of file can't be sent/);
  assert.match(document.querySelector("[data-testid=attach-list]")!.textContent!, /nota\.png/);
  await click(named("Remove nota.png"));
  await click(document.querySelector(".people-send"));
  assert.deepEqual(
    posted
      .find((call) => call.path === "/api/rooms/r-fin/messages")!
      .body.attachments.map((one: { name: string }) => one.name),
    ["outra.txt"],
  );
});

for (const [name, size, answer, words] of [
  ["enorme.zip", 21 * 1024 * 1024, null, /enorme\.zip is larger than 20 MB/],
  ["vazio.txt", 0, null, /vazio\.txt is empty/],
  ["hoje.pdf", 2048, { status: 507, body: { code: "room-full" } }, /This room can't take more files today/],
  [
    "agora.pdf",
    2048,
    { status: 429, body: { code: "busy" } },
    /Files are still going up\. Wait a moment and try agora\.pdf again/,
  ],
  ["muitos.pdf", 2048, { status: 429, body: { code: "too-many" } }, /Too many files at once/],
  ["falhou.pdf", 2048, { status: 502, body: { code: "t3-failed" } }, /Couldn't send falhou\.pdf\. Try again/],
  [
    "torta.pdf",
    2048,
    { status: 415, body: { code: "not-what-it-says" } },
    /torta\.pdf isn't the kind of file its name says/,
  ],
] as const)
  test(`a file's refusal is told for that file: ${name}`, async () => {
    asMember("member");
    if (answer) uploadReply = () => answer as unknown as UploadAnswer;
    await render();
    await click(named(/Open room Financeiro/));
    await attach(file(name, "application/octet-stream", size));
    assert.match(document.querySelector("[data-testid=attach-problems]")!.textContent!, words);
    assert.ok(!document.querySelector("[data-testid=attach-list]"), "nothing waits to be sent");
    assert.equal(uploads.length, answer ? 1 : 0, answer ? "the gateway judged it" : "too big or empty: never sent");
  });

test("review: the X on a file still on its way stops its upload, and says nothing went wrong", async () => {
  asMember("member");
  aborted = [];
  uploadReply = () => ({ status: 201, body: { file: uploaded() }, held: new Promise<void>(() => {}) });
  await render();
  await click(named(/Open room Financeiro/));
  await attach(file("balanco.pdf", "application/pdf"));
  await click(named("Remove balanco.pdf"));
  assert.deepEqual(aborted, ["balanco.pdf"]);
  assert.ok(!document.querySelector("[data-testid=attach-list]"));
  assert.ok(!document.querySelector("[data-testid=attach-problems]"), "stopped by the person: no error");
});

test("review: no more than 10 files wait for a message, also when they are picked at once", async () => {
  asMember("member");
  uploadReply = (one) => ({
    status: 201,
    body: { file: uploaded({ id: `f-${one.name}`.padEnd(32, "0"), name: one.name }) },
  });
  await render();
  await click(named(/Open room Financeiro/));
  await attach(...Array.from({ length: 11 }, (_, at) => file(`f${at}.txt`, "text/plain")));
  assert.equal(document.querySelectorAll("[data-testid=attach-list] li").length, 10);
  assert.match(document.querySelector("[data-testid=attach-problems]")!.textContent!, /Too many files at once/);
});

test("a visitor has no paperclip: the room is read only", async () => {
  asMember("visitor");
  await render();
  await click(named(/Open room Financeiro/));
  assert.ok(!named("Attach a file"));
  assert.ok(!document.querySelector("[data-testid=attach-input]"));
});

const failedNeed = (roomId = FECH) => ({
  id: `failed:${roomId}:t9`,
  kind: "failed",
  roomId,
  roomName: names[roomId],
  slug: null,
  botName: null,
  at: "2026-12-18T20:30:00.000Z",
  mayAnswer: false,
});

test("dismissing a failure takes it off the list at once, with Undo; Undo sends nothing and brings it back", async () => {
  asMember("member");
  homeBody = { needs: [failedNeed()], rooms: [] };
  await render();
  await click(named("Needs you"));
  assert.match(
    document.querySelector("[data-testid=needs]")!.textContent!,
    /Nobody could answer your message in #Fechamento mensal/,
  );
  await click(named("Dismiss the failure in Fechamento mensal"));
  const strip = document.querySelector("[data-testid=need-dismissed]")!;
  assert.match(strip.textContent!, /Failure dismissed/);
  assert.doesNotMatch(document.querySelector("[data-testid=needs]")!.textContent!, /Nobody could answer/);
  await click(named("Undo"));
  assert.match(document.querySelector("[data-testid=needs]")!.textContent!, /Nobody could answer your message/);
  assert.ok(!document.querySelector("[data-testid=need-dismissed]"));
  assert.deepEqual(
    posted.filter((call) => call.path === "/api/needs/dismissed"),
    [],
    "Undo sent nothing",
  );
});

test("a dismissal is sent for that run when the page is left, and what they dismissed does not come back", async () => {
  asMember("member");
  homeBody = { needs: [failedNeed()], rooms: [] };
  await render();
  await click(named("Needs you"));
  await click(named("Dismiss the failure in Fechamento mensal"));
  homeBody = { needs: [], rooms: [] }; // the gateway no longer lists it once it has the dismissal
  await app.act(async () => {
    window.dispatchEvent(new window.Event("pagehide"));
    await flush();
    await flush();
  });
  assert.deepEqual(
    posted.filter((call) => call.path === "/api/needs/dismissed"),
    [{ path: "/api/needs/dismissed", body: { id: "failed:r-fech:t9", at: "2026-12-18T20:30:00.000Z" } }],
  );
  assert.doesNotMatch(document.querySelector("[data-testid=needs]")?.textContent ?? "", /Nobody could answer/);
});

test("only a failure can be dismissed here: an approval or a question has no Dismiss on the list", async () => {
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
    ],
    rooms: [],
  };
  await render();
  await click(named("Needs you"));
  assert.ok(!named(/Dismiss the failure/));
});
