// The whole app run as somebody with a custom role, for the tests of the pages a role opens: what the session says of the role, the
// organization's routes the test answers, and nothing else. A request nobody gave an answer fails the test, as it would be a 404 in a
// real browser.
import assert from "node:assert/strict";
import { after, afterEach, beforeEach } from "node:test";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { MessageChannel } from "node:worker_threads";
import { Window } from "happy-dom";
import { noPermissions, type Permissions } from "../../shared/permissions.mts";
import { buildOnce, domWindow } from "./support.mts";

export const ORG = "org_aaaaaaaaaaaa";
export const O = `/api/organizations/${ORG}`;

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
class FakeEventSource {
  static all: FakeEventSource[] = [];
  listeners = new Map<string, Array<(frame: { data: string }) => void>>();
  onerror: (() => void) | null = null;
  constructor() {
    FakeEventSource.all.push(this);
  }
  addEventListener(type: string, fn: (frame: { data: string }) => void) {
    this.listeners.set(type, [...(this.listeners.get(type) ?? []), fn]);
  }
  close() {}
}
(globalThis as { EventSource?: unknown }).EventSource = FakeEventSource;

const directory = await mkdtemp(join(tmpdir(), "bot-role-app-"));
const src = fileURLToPath(new URL("../src/", import.meta.url));
const bundle = await buildOnce({
  configFile: false,
  logLevel: "silent",
  define: { "process.env.NODE_ENV": '"development"' },
  ssr: { noExternal: true },
  plugins: [
    {
      name: "role-app-test",
      resolveId: (id) => (id.endsWith("virtual:role-app") ? "\0role-app" : undefined),
      load: (id) =>
        id === "\0role-app"
          ? `export { createElement as h, act } from 'react'; export { createRoot } from 'react-dom/client';
             export { default as App } from ${JSON.stringify(`${src}App.tsx`)};
             export { useApp } from ${JSON.stringify(`${src}store.ts`)};
             export { setPersonMode } from ${JSON.stringify(`${src}lib/kinbot/people/mode.ts`)};
             export { refreshPerson } from ${JSON.stringify(`${src}store/personSlice.ts`)};`
          : undefined,
    },
  ],
  build: {
    ssr: "virtual:role-app",
    write: false,
    rollupOptions: { output: { entryFileNames: "entry.mjs", codeSplitting: false } },
  },
});
for (const output of bundle.output) {
  const file = join(directory, output.fileName);
  await mkdir(dirname(file), { recursive: true });
  await writeFile(file, output.type === "chunk" ? output.code : output.source);
}

export type Call = { method: string; path: string; body: any; headers: Headers };
/** What an organization's route answers; undefined: nobody asked for this one. */
export type Answer = (call: Call) => Response | undefined;
export const flush = () => new Promise((resolve) => setTimeout(resolve, 5));

/** What the test sets, and what the page asked. */
export const page = {
  permissions: null as Permissions | null,
  answer: (() => undefined) as Answer,
  calls: [] as Call[],
  app: null as any,
};
let root: any;
let host: HTMLElement;
let serial = 0;

/** A role's permissions, with these switches and scopes on. */
export function permits(
  org: ReadonlyArray<keyof Permissions["org"]>,
  { rooms = {}, bots = {} }: { rooms?: Partial<Permissions["rooms"]>; bots?: Partial<Permissions["bots"]> } = {},
): Permissions {
  const all = noPermissions();
  Object.assign(all.rooms, rooms);
  Object.assign(all.bots, bots);
  for (const key of org) all.org[key] = true;
  return all;
}

beforeEach(async () => {
  localStorage.clear();
  window.happyDOM.setURL("https://kinbot.example/");
  page.calls = [];
  page.answer = () => undefined;
  page.permissions = permits([]);
  page.app = await import(`${pathToFileURL(join(directory, "entry.mjs")).href}?test=${++serial}`);
  page.app.setPersonMode(false);
  globalThis.fetch = (async (input: string | URL | Request, init: RequestInit = {}) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const call: Call = {
      method: init.method ?? "GET",
      path: url,
      body: typeof init.body === "string" ? JSON.parse(init.body) : null,
      headers: new Headers(init.headers),
    };
    page.calls.push(call);
    const answered = page.answer(call);
    if (answered) return answered;
    if (url === "/api/session")
      return Response.json({
        authenticated: true,
        passwordRequired: true,
        accessLogin: false,
        person: {
          id: "p-ana",
          name: "Ana",
          email: "ana@empresa.test",
          color: "green",
          role: "person",
          memberships: [
            {
              orgId: ORG,
              name: "Empresa",
              color: "teal",
              logo: null,
              role: "visitor",
              roleId: "0c96cf5f-1e57-4c1f-9f32-8c4ca4e13c08",
              roleName: "Operações",
              roomIds: [],
              permissions: page.permissions,
              owner: { name: "Bruno" },
              invitedBy: null,
            },
          ],
        },
      });
    if (url === "/api/rooms") return Response.json({ rooms: [] });
    if (url === "/api/home") return Response.json({ needs: [], rooms: [] });
    if (url === "/api/dm") return Response.json({ organizations: [] });
    throw new Error(`A person's app asked for ${call.method} ${url}`);
  }) as typeof fetch;
  host = document.createElement("main");
  document.body.append(host);
  root = page.app.createRoot(host);
});
afterEach(async () => {
  await page.app.act(async () => root.unmount());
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

/** Opens the app at an address (`?page=routines`). */
export async function open(search = "") {
  window.happyDOM.setURL(`https://kinbot.example/${search}`);
  await page.app.act(async () => {
    root.render(page.app.h(page.app.App));
    for (let n = 0; n < 4; n++) await flush();
  });
}
/** The role changed meanwhile: the page is told as the gateway tells it, by ending its stream. */
export async function changeRole(permissions: Permissions) {
  page.permissions = permissions;
  await page.app.act(async () => {
    await page.app.refreshPerson();
    for (let n = 0; n < 3; n++) await flush();
  });
}
export const text = () => document.body.textContent ?? "";
export const main = () => document.querySelector("main main")?.textContent ?? "";
export const click = (el: Element | null | undefined) =>
  page.app.act(async () => {
    assert.ok(el, "the control exists");
    (el as HTMLElement).click();
    for (let n = 0; n < 3; n++) await flush();
  });
export const type = (el: Element | null | undefined, value: string) =>
  page.app.act(async () => {
    assert.ok(el, "the field exists");
    const proto = el.tagName === "TEXTAREA" ? window.HTMLTextAreaElement.prototype : window.HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, "value")!.set!.call(el, value);
    el.dispatchEvent(new window.Event("input", { bubbles: true }) as unknown as Event);
    await flush();
  });
export const button = (label: string | RegExp) =>
  [...document.querySelectorAll<HTMLButtonElement>("button")].find((one) => {
    const words = (one.getAttribute("aria-label") ?? one.textContent ?? "").trim();
    return typeof label === "string"
      ? words === label || one.textContent!.trim() === label
      : label.test(words) || label.test(one.textContent ?? "");
  });
/** What the page asked of the organization's routes, in short. */
export const asked = () =>
  page.calls
    .filter(({ path }) => path.startsWith(O))
    .map(({ method, path }) => `${method} ${path.slice(O.length).split("?")[0]}`);
