import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL, fileURLToPath } from "node:url";
import { after, afterEach, beforeEach, test } from "node:test";
import { MessageChannel } from "node:worker_threads";
import { Window } from "happy-dom";
import { createHash } from "node:crypto";
import { T3Client as ServerT3Client } from "../../server/t3rpc.mts";
import { startFakeT3 } from "../../scripts/fixture-t3.mts";
import postcss, { type Declaration, type Rule, type AtRule } from "postcss";
import { buildOnce, domWindow, entryChunk } from "./support.mts";
import { classifyShareFiles, filesToSend, isReadableShareFile } from "../src/lib/shareFiles.ts";
import { botVision, modelVision } from "../src/lib/vision.ts";
import {
  MAX_SHARE_FILE_BYTES,
  SHARE_CACHE,
  safeShareLink,
  shareBase,
  shareFileIssue,
  shareIdFromSearch,
  shareKey,
  shareMessage,
  withoutShareParam,
  type SharePayload,
} from "../src/lib/shareTarget.ts";
import {
  SHARE_RECENT_KEY,
  readShareRecipients,
  recentShareBots,
  rememberShareRecipient,
} from "../src/lib/shareRecent.ts";

const NODE_FETCH = globalThis.fetch,
  NODE_EVENT = globalThis.Event; // before the page's globals replace them: the fake T3 is reached with Node's own

// The real ShareDialog, store, composer draft owner and React DOM; only the RPC, upload HTTP and
// Cache API boundaries are replaced. happy-dom has no layout, so CSS is checked by declaration.
const channels = [];
globalThis.MessageChannel = class extends MessageChannel {
  constructor() {
    super();
    channels.push(this);
  }
};
const window = domWindow(
  new Window({
    url: "http://share.test/",
    width: 390,
    height: 844,
    settings: { device: { prefersReducedMotion: "reduce" } },
  }),
);
for (const key of [
  "window",
  "document",
  "navigator",
  "HTMLElement",
  "Element",
  "Node",
  "Event",
  "MouseEvent",
  "KeyboardEvent",
  "localStorage",
  "location",
  "requestAnimationFrame",
  "cancelAnimationFrame",
  "ResizeObserver",
  "IntersectionObserver",
  "File",
]) {
  Object.defineProperty(globalThis, key, { configurable: true, value: window[key] });
}
globalThis.getComputedStyle = window.getComputedStyle.bind(window);
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
window.HTMLElement.prototype.getClientRects = function (this: HTMLElement) {
  return (this.hidden ? [] : [{ width: 32, height: 32 }]) as unknown as DOMRectList;
};
const originalCreate = URL.createObjectURL,
  originalRevoke = URL.revokeObjectURL;
URL.createObjectURL = () => "blob:share-test";
URL.revokeObjectURL = () => {};

type Stored = { body: ArrayBuffer; status: number; headers: Headers };
function memoryCacheStorage() {
  const stores = new Map<string, Map<string, Stored>>();
  const keyOf = (request) =>
    typeof request === "string" ? request : request instanceof URL ? request.href : request.url;
  return {
    stores,
    async open(name: string) {
      if (!stores.has(name)) stores.set(name, new Map());
      const data = stores.get(name)!;
      return {
        async put(request, response: Response) {
          data.set(keyOf(request), {
            body: await response.arrayBuffer(),
            status: response.status,
            headers: new Headers(response.headers),
          });
        },
        async match(request) {
          const stored = data.get(keyOf(request));
          // A happy-dom response so the blob and the File the sheet builds share its DOM classes.
          return stored
            ? new window.Response(stored.body.slice(0), { status: stored.status, headers: stored.headers })
            : undefined;
        },
        async delete(request) {
          return data.delete(keyOf(request));
        },
        async keys() {
          return [...data.keys()].map((url) => new Request(url));
        },
      };
    },
    async delete(name: string) {
      return stores.delete(name);
    },
    async keys() {
      return [...stores.keys()];
    },
  };
}
const storage = memoryCacheStorage();
Object.defineProperty(globalThis, "caches", { configurable: true, value: storage });
const base = shareBase(window.location.href);

const src = fileURLToPath(new URL("../src/", import.meta.url));
const bundle = await buildOnce({
  configFile: false,
  logLevel: "silent",
  define: { "process.env.NODE_ENV": '"development"' },
  plugins: [
    {
      name: "share-dialog-test",
      resolveId: (id) => (id.endsWith("virtual:share-dialog") ? "\0share-dialog" : undefined),
      load: (id) =>
        id === "\0share-dialog"
          ? `
      import { createElement } from "react";
      import { useApp } from ${JSON.stringify(`${src}store.ts`)};
      import { ShareDialog } from ${JSON.stringify(`${src}components/ShareDialog.tsx`)};
      export { createElement as h, act } from "react";
      export { createRoot } from "react-dom/client";
      export { ShareDialog };
      export { useApp } from ${JSON.stringify(`${src}store.ts`)};
      export { chatDraft } from ${JSON.stringify(`${src}lib/chatDrafts.ts`)};
      export { t3 } from ${JSON.stringify(`${src}lib/t3.ts`)};
      export { flushQueuedShares, readShareQueue } from ${JSON.stringify(`${src}lib/shareQueue.ts`)};
      export function ShareHost() {
        const dialog = useApp((state) => state.dialog);
        return dialog && typeof dialog === "object" && dialog.kind === "share"
          ? createElement(ShareDialog, { shareId: dialog.id })
          : null;
      }`
          : undefined,
    },
  ],
  ssr: { noExternal: true },
  build: { ssr: "virtual:share-dialog", write: false },
});
const entry = entryChunk(bundle);
assert.ok(entry);
const directory = await mkdtemp(join(tmpdir(), "bot-share-dialog-"));
const filename = join(directory, "entry.mjs");
await writeFile(filename, entry.code);
const { h, act, createRoot, ShareHost, useApp, chatDraft, t3, flushQueuedShares, readShareQueue } = await import(
  pathToFileURL(filename).href
);

const SHARE_ID = "6f1d4e2a-3b5c-4d7e-8f90-1a2b3c4d5e6f";
const MISSING_ID = "11111111-1111-4111-8111-111111111111";
const bot = (slug, name, day) => ({
  slug,
  workspaceRoot: `/bots/${slug}`,
  name,
  label: `${name} Bot`,
  shape: "sphere",
  color: "teal",
  section: null,
  pinned: false,
  hidden: false,
  primary: false,
  creator: false,
  notifications: true,
  projectId: `project-${slug}`,
  mainThreadId: `thread-${slug}`,
  createdAt: `2026-01-0${day}T00:00:00Z`,
  updatedAt: `2026-01-0${day}T00:00:00Z`,
});
const alpha = bot("alpha", "Alpha", 1),
  beta = bot("beta", "Beta", 2),
  gamma = bot("gamma", "Gamma", 3),
  delta = bot("delta", "Delta", 4);
const bots = () => ({ alpha, beta, gamma, delta });
// More than the sheet lists flat: the recent shortcuts, the rest below and a search.
const crowd = () => ({
  ...bots(),
  epsilon: bot("epsilon", "Epsilon", 5),
  zeta: bot("zeta", "Zeta", 6),
  eta: bot("eta", "Eta", 7),
});
const payload = (over: Partial<SharePayload> = {}): SharePayload => ({
  v: 1,
  id: SHARE_ID,
  receivedAt: new Date().toISOString(),
  title: "A page",
  text: "Worth reading",
  url: "https://example.com/page",
  files: [],
  ...over,
});
const deferred = () => Promise.withResolvers<unknown>();
const settle = async () => {
  await act(async () => {
    await new Promise((resolve) => setImmediate(resolve));
  });
};
let root, host, commands, fetchCalls;

async function seed(value: SharePayload, files: (ArrayBuffer | null)[] = []) {
  const cache = await storage.open(SHARE_CACHE);
  await cache.put(
    shareKey(base, value.id),
    new Response(JSON.stringify(value), { headers: { "content-type": "application/json" } }),
  );
  for (const [index, bytes] of files.entries())
    if (bytes)
      await cache.put(
        shareKey(base, value.id, index),
        new Response(bytes, { headers: { "content-type": "application/octet-stream" } }),
      );
}
const click = async (element) => {
  assert.ok(element, "control exists");
  await act(async () => element.click());
};
const button = (text: string, scope: ParentNode = document) =>
  [...scope.querySelectorAll("button")].find((element) => element.textContent.trim() === text);
const labeled = <T extends Element = HTMLElement>(label: string, scope: ParentNode = document) =>
  scope.querySelector<T>(`[aria-label="${label}"]`);
const rows = () => [...document.querySelectorAll<HTMLButtonElement>("button[aria-pressed]")];
const row = (name: string) => rows().find((element) => element.textContent.trim().startsWith(name));
const nameOf = (element: Element) =>
  element.querySelector(".min-w-0 > span")?.textContent ?? element.textContent.trim();
const selected = () => [
  ...new Set(
    rows()
      .filter((element) => element.getAttribute("aria-pressed") === "true")
      .map(nameOf),
  ),
];
const typeInto = async (element: HTMLInputElement | HTMLTextAreaElement, value: string) =>
  act(async () => {
    const prototype =
      element.tagName === "TEXTAREA" ? window.HTMLTextAreaElement.prototype : window.HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(prototype, "value")!.set!.call(element, value);
    element.dispatchEvent(new window.Event("input", { bubbles: true }));
  });
const key = async (element: Element, value: string) =>
  act(async () =>
    element.dispatchEvent(new window.KeyboardEvent("keydown", { key: value, bubbles: true, cancelable: true })),
  );
const open = async (id = SHARE_ID) => {
  await act(async () => {
    useApp.setState({ dialog: { kind: "share", id } });
  });
  await settle();
};

beforeEach(async () => {
  localStorage.clear();
  storage.stores.clear();
  commands = [];
  fetchCalls = [];
  useApp.setState({
    bots: bots(),
    historicalBots: {},
    threads: {},
    selected: null,
    selectedThreadId: null,
    dialog: null,
    toast: null,
    offline: false,
    connection: "open",
    projects: {},
    providers: [],
  });
  t3.dispatch = async (command) => {
    commands.push(command);
    return { sequence: commands.length };
  };
  t3.call = async () => {
    throw new Error("Unexpected RPC");
  };
  globalThis.fetch = async (url) => {
    fetchCalls.push(url);
    throw new Error("Unexpected fetch");
  };
  host = document.createElement("main");
  document.body.append(host);
  root = createRoot(host);
  await act(async () => root.render(h(ShareHost)));
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});
after(async () => {
  URL.createObjectURL = originalCreate;
  URL.revokeObjectURL = originalRevoke;
  for (const channel of channels) {
    channel.port1.close();
    channel.port2.close();
  }
  await window.happyDOM.close();
  await rm(directory, { recursive: true });
});

test("share route parsing accepts only a worker id and drops it from the query", () => {
  assert.equal(shareIdFromSearch(`?share=${SHARE_ID}`), SHARE_ID);
  assert.equal(shareIdFromSearch("?share=not-an-id"), null);
  assert.equal(shareIdFromSearch("?bot=alpha"), null);
  assert.equal(withoutShareParam(`bot=alpha&share=${SHARE_ID}`), "bot=alpha");
  assert.equal(withoutShareParam(""), "");
  // Nothing is said twice: a title that starts the text is not repeated, nor is a link in the text.
  assert.equal(shareMessage({ title: "Example", text: "Example", url: "" }), "Example");
  assert.equal(shareMessage({ title: "Example", text: "Example — read this", url: "" }), "Example — read this");
  assert.equal(
    shareMessage({ title: "Example", text: "Example — read this https://x.test", url: "https://x.test" }),
    "Example — read this https://x.test",
  );
  assert.equal(shareMessage({ title: "", text: "", url: "" }, "  A note  "), "A note");
  assert.equal(safeShareLink("https://example.com/page"), "https://example.com/page");
  assert.equal(safeShareLink("javascript:alert(1)"), null);
});

test("recent Bots are the last shared-to first, then the roster's recency, never hidden", () => {
  const roster = { ...bots(), hidden: { ...beta, slug: "hidden", hidden: true } };
  const threads = { "thread-alpha": { lastVisitedAt: "2026-01-09T00:00:00Z" } };
  const recent = recentShareBots({ bots: roster, threads, recipients: ["gamma", "alpha"] });
  assert.deepEqual(
    recent.map((item) => item.slug),
    ["gamma", "alpha", "delta"],
  );
  assert.ok(!recentShareBots({ bots: roster, threads, recipients: [] }).some((item) => item.slug === "hidden"));
  assert.equal(recentShareBots({ bots: roster, threads, recipients: ["missing"] }).length, 3);
  let written = "";
  const storage: { getItem: () => string | null; setItem: (key: string, value: string) => void } = {
    getItem: () => JSON.stringify(["alpha", "beta"]),
    setItem: (_key, value) => {
      written = value;
    },
  };
  assert.deepEqual(rememberShareRecipient("gamma", storage), ["gamma", "alpha", "beta"]);
  assert.deepEqual(JSON.parse(written), ["gamma", "alpha", "beta"]);
  assert.deepEqual(rememberShareRecipient("beta", storage), ["beta", "alpha"]);
  assert.deepEqual(readShareRecipients({ getItem: () => JSON.stringify(["a", "a", 7, "b", "c", "d"]) }), [
    "a",
    "b",
    "c",
  ]);
});

test("the sheet previews a share in order and preselects the most recent Bot without hiding the rest", async () => {
  useApp.setState({ bots: crowd() });
  localStorage.setItem(SHARE_RECENT_KEY, JSON.stringify(["gamma"]));
  await seed(payload());
  await open();
  const text = document.body.textContent ?? "";
  assert.ok(text.includes("Send to a bot"));
  assert.ok(text.indexOf("A page") < text.indexOf("Who gets it"), "the preview comes before the Bots");
  assert.ok(
    text.indexOf("Who gets it") < text.indexOf("More Bots"),
    "the shortcuts come before the rest of the roster",
  );
  assert.ok(text.indexOf("More Bots") < text.indexOf("Send to Gamma"), "the action is last");
  assert.deepEqual(selected(), ["Gamma"], "the most recently shared-to Bot is preselected");
  assert.equal(row("Alpha")?.getAttribute("aria-pressed"), "false");
  assert.ok(labeled("Search Bots"), "the roster has an accessible search field");
  assert.ok(labeled("Add a note"));
});

test("Send reaches a non-recent Bot directly and leaves that Bot's composer draft untouched", async () => {
  localStorage.setItem(SHARE_RECENT_KEY, JSON.stringify(["gamma", "delta", "beta"]));
  await seed(payload());
  await open();
  const draft = chatDraft(alpha, alpha.mainThreadId);
  draft.setText("Half-written thought");
  draft.flush();
  await click(row("Alpha"));
  assert.deepEqual(selected(), ["Alpha"]);
  await typeInto(labeled<HTMLTextAreaElement>("Add a note"), "Look at this");
  await click(button("Send to Alpha"));
  await settle();
  await settle();
  assert.equal(commands.length, 1);
  const command = commands[0];
  assert.equal(command.type, "message.dispatch");
  assert.equal(command.threadId, "thread-alpha");
  assert.equal(command.commandId, SHARE_ID, "the payload id is the send nonce");
  assert.match(command.text, /^Look at this\n\n/);
  assert.match(command.text, /Worth reading/);
  assert.match(command.text, /https:\/\/example\.com\/page/);
  assert.equal(draft.getSnapshot().text, "Half-written thought");
  assert.equal(localStorage.getItem("bot.draft.alpha"), "Half-written thought");
  assert.equal(useApp.getState().dialog, null, "the sheet closes after Send");
  assert.deepEqual(JSON.parse(localStorage.getItem(SHARE_RECENT_KEY)!), ["alpha", "gamma", "delta"]);
  assert.deepEqual(await (await storage.open(SHARE_CACHE)).keys(), [], "the handoff is cleared once sent");
});

test("search shows every Bot, says when none match, and a non-recent pick is still selectable", async () => {
  useApp.setState({ bots: crowd() });
  await seed(payload());
  await open();
  const search = labeled<HTMLInputElement>("Search Bots");
  assert.equal(rows().length, 7, "the roster is listed once: the three Recent shortcuts and the Bots left over");
  await typeInto(search, "del");
  assert.equal(rows().length, 1);
  assert.equal(
    row("Delta")?.getAttribute("aria-pressed"),
    "false",
    "the newest Bot (Eta) is the one preselected, and it is filtered out of view",
  );
  await typeInto(search, "nothing like this");
  assert.match(document.body.textContent ?? "", /No Bots match/);
  assert.equal(rows().length, 0);
  await typeInto(search, "");
  assert.equal(rows().length, 7);
  await click(row("Alpha"));
  assert.deepEqual(selected(), ["Alpha"]);
});

test("a failed send keeps the share and its nonce, and Send cannot run twice while in flight", async () => {
  localStorage.setItem(SHARE_RECENT_KEY, JSON.stringify(["alpha"]));
  await seed(payload());
  const attempts = [];
  t3.dispatch = (command) => {
    commands.push(command);
    const next = deferred();
    attempts.push(next);
    return next.promise;
  };
  await open();
  await click(button("Send to Alpha"));
  const send = button("Send to Alpha") as HTMLButtonElement;
  assert.equal(send.disabled, true, "Send is disabled while sending");
  await act(async () => send.click());
  assert.equal(commands.length, 1, "a second click while in flight is ignored");
  await act(async () => attempts[0].reject(new Error("Offline")));
  await settle();
  assert.match(document.body.textContent ?? "", /Offline/, "the reason is shown");
  assert.ok(document.body.textContent?.includes("A page"), "the share is still there to retry");
  assert.deepEqual(
    JSON.parse(localStorage.getItem(SHARE_RECENT_KEY)!),
    ["alpha"],
    "a failure does not become a recent",
  );
  assert.equal((button("Send to Alpha") as HTMLButtonElement).disabled, false);
  await click(button("Send to Alpha"));
  assert.equal(commands.length, 2);
  assert.equal(commands[1].commandId, commands[0].commandId, "a retry is the same message");
  await act(async () => attempts[1].resolve({ sequence: 2 }));
  await settle();
  await settle();
  assert.equal(useApp.getState().dialog, null);
  assert.deepEqual(JSON.parse(localStorage.getItem(SHARE_RECENT_KEY)!), ["alpha"]);
});

test("an unsupported or unreadable file is flagged, and only the readable file is uploaded and sent", async () => {
  await seed(
    payload({
      files: [
        { name: "photo.png", mimeType: "image/png", size: 3, stored: true },
        {
          name: "huge.bin",
          mimeType: "application/octet-stream",
          size: MAX_SHARE_FILE_BYTES + 1,
          stored: false,
          reason: "too-large",
        },
        { name: "gone.txt", mimeType: "text/plain", size: 10, stored: true },
      ],
    }),
    [new Uint8Array([1, 2, 3]).buffer, null, null],
  );
  await open();
  assert.match(
    document.body.textContent ?? "",
    /huge\.bin is just over 100 MB\. The limit is 100 MB, so it won't be sent\./,
  );
  assert.match(document.body.textContent ?? "", /gone\.txt: couldn't read this file/);
  t3.call = async (method, params) => {
    assert.equal(method, "attachments.createUploadUrl");
    return { attachmentId: `upload-${params.name}`, relativeUrl: `/upload/${params.name}` };
  };
  globalThis.fetch = async (url) => {
    fetchCalls.push(url);
    return Response.json({});
  };
  await click(row("Alpha"));
  await click(button("Send 1 photo to Alpha"));
  await settle();
  await settle();
  assert.equal(fetchCalls.length, 1, "only the readable file is uploaded");
  assert.deepEqual(commands[0].attachments, [
    { type: "image", id: "upload-photo.png", name: "photo.png", mimeType: "image/png", sizeBytes: 3 },
  ]);
  assert.equal(
    shareFileIssue({
      name: "huge.bin",
      mimeType: "application/octet-stream",
      size: 1,
      stored: false,
      reason: "too-many",
    }),
    "Only 10 files at a time",
  );
});

test("a missing share says so, and a cache failure offers a working retry", async () => {
  await open(MISSING_ID);
  assert.match(document.body.textContent ?? "", /This share is no longer available\./);

  const realOpen = storage.open;
  let fail = true;
  await seed(payload({ title: "Recovered" }));
  storage.open = async (name) => {
    if (fail) {
      fail = false;
      throw new Error("storage unavailable");
    }
    return realOpen(name);
  };
  await open();
  assert.match(document.body.textContent ?? "", /Couldn't open this share\./);
  await click(button("Try again"));
  await settle();
  assert.match(document.body.textContent ?? "", /Recovered/);
  storage.open = realOpen;
});

test("Escape closes the sheet and focus returns to where it was", async () => {
  await seed(payload());
  const outside = document.createElement("button");
  outside.textContent = "Outside";
  document.body.append(outside);
  outside.focus();
  assert.equal(document.activeElement, outside);
  await open();
  assert.notEqual(document.activeElement, outside, "the sheet takes focus");
  await key(labeled("Close"), "Escape");
  await settle();
  assert.equal(useApp.getState().dialog, null);
  assert.equal(document.activeElement, outside, "focus is restored to the opener");
  outside.remove();
});

test("with no Bots the sheet offers to make one, and hidden Bots are never choices", async () => {
  await seed(payload());
  await act(async () => {
    useApp.setState({ bots: { ...bots(), delta: { ...delta, hidden: true } } });
  });
  await open();
  assert.equal(
    rows().some((element) => element.textContent.includes("Delta")),
    false,
  );

  await act(async () => {
    useApp.setState({ bots: {} });
  });
  await settle();
  assert.match(document.body.textContent ?? "", /No Bots yet\./);
  assert.ok(!labeled("Search Bots"), "there is nothing to search");
  await click(button("Create a Bot"));
  assert.equal(useApp.getState().dialog, "new-bot");
});

test("the checked-in manifest declares the POST share target for title, text, url and files", async () => {
  const manifest = JSON.parse(await readFile(new URL("../public/manifest.webmanifest", import.meta.url), "utf8"));
  assert.equal(manifest.share_target.action, "/share-target");
  assert.equal(manifest.share_target.method, "POST");
  assert.equal(manifest.share_target.enctype, "multipart/form-data");
  assert.deepEqual(manifest.share_target.params.title, "title");
  assert.deepEqual(manifest.share_target.params.text, "text");
  assert.deepEqual(manifest.share_target.params.url, "url");
  assert.equal(manifest.share_target.params.files[0].name, "files");
  assert.ok(manifest.share_target.params.files[0].accept.includes("image/*"));
});

test("the sheet's CSS keeps 44px targets, a sticky safe-area footer and reduced motion", async () => {
  const text = await readFile(new URL("../src/components/share-sheet.css", import.meta.url), "utf8");
  assert.doesNotMatch(text, /#[0-9a-f]{3,8}\b/i, "colours come from theme tokens");
  const sheet = postcss.parse(text);
  const rule = (selector: string) =>
    sheet.nodes.find((node): node is Rule => node.type === "rule" && node.selector === selector);
  const decl = (selector: string, property: string) =>
    rule(selector)?.nodes.find((node): node is Declaration => node.type === "decl" && node.prop === property)?.value;
  assert.equal(decl(".share-sheet .bot-modal-dismiss", "width"), "44px");
  assert.equal(decl(".share-sheet .bot-modal-dismiss", "height"), "44px");
  assert.equal(decl(".share-sheet .share-send", "height"), "44px");
  assert.equal(decl(".share-sheet .share-body", "overflow-y"), "auto", "the body scrolls inside the bounded sheet");
  assert.match(decl(".share-sheet .share-footer", "padding") ?? "", /env\(safe-area-inset-bottom\)/);
  const media = (params: string) =>
    sheet.nodes.find(
      (node): node is AtRule => node.type === "atrule" && node.name === "media" && node.params === params,
    );
  const mobile = media("(max-width: 760px), (pointer: coarse) and (max-width: 1024px)");
  assert.ok(mobile, "the phone sheet is bounded and its action grows");
  assert.ok(
    mobile.nodes.some(
      (node): node is Rule =>
        node.type === "rule" &&
        node.selector === ".share-sheet .share-send" &&
        node.nodes.some((child) => child.type === "decl" && child.prop === "height" && child.value === "48px"),
    ),
  );
  assert.ok(
    sheet.nodes.some(
      (node): node is AtRule =>
        node.type === "atrule" && node.name === "media" && node.params === "(prefers-reduced-motion: reduce)",
    ),
  );
});

test("the sheet's foreground tokens keep 4.5:1 on Light, Dark and Graphite surfaces", async () => {
  const text = await readFile(new URL("../src/index.css", import.meta.url), "utf8");
  const sheet = postcss.parse(text);
  const custom = new Map<string, Map<string, string>>();
  for (const node of sheet.nodes) {
    if (node.type !== "rule") continue;
    for (const selector of node.selectors) {
      if (selector !== ":root" && selector !== ".dark" && selector !== '.dark[data-palette="graphite"]') continue;
      const values = custom.get(selector) ?? new Map<string, string>();
      node.walkDecls((declaration) => {
        if (declaration.prop.startsWith("--")) values.set(declaration.prop, declaration.value.trim());
      });
      custom.set(selector, values);
    }
  }
  const root = custom.get(":root");
  const dark = custom.get(".dark");
  const graphite = custom.get('.dark[data-palette="graphite"]');
  assert.ok(root && dark && graphite);
  const parse = (value: string) => {
    const match = /^#([0-9a-f]{6})([0-9a-f]{2})?$/i.exec(value);
    assert.ok(match, `${value} is a hex colour`);
    const [r, g, b] = [0, 2, 4].map((index) => parseInt(match![1].slice(index, index + 2), 16) / 255);
    return [r, g, b, match![2] ? parseInt(match![2], 16) / 255 : 1] as const;
  };
  const composite = (foreground: readonly number[], background: readonly number[]) =>
    foreground.slice(0, 3).map((value, index) => value * foreground[3] + background[index] * (1 - foreground[3]));
  const luminance = (colour: readonly number[]) => {
    const linear = colour.map((value) => (value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4));
    return 0.2126 * linear[0] + 0.7152 * linear[1] + 0.0722 * linear[2];
  };
  const ratio = (a: readonly number[], b: readonly number[]) => {
    const [light, dark] = [luminance(a), luminance(b)].sort((x, y) => y - x);
    return (light + 0.05) / (dark + 0.05);
  };
  for (const [name, merged] of [
    ["Light", root],
    ["Dark", new Map([...root, ...dark])],
    ["Graphite", new Map([...root, ...dark, ...graphite])],
  ] as const) {
    const surface = parse(merged.get("--bg-elevated")!);
    const card = composite(parse(merged.get("--bg-card")!), surface);
    for (const token of ["--fg", "--fg-muted"]) {
      const foreground = composite(parse(merged.get(token)!), surface);
      assert.ok(
        ratio(foreground, surface) >= 4.5,
        `${name} ${token} on the sheet: ${ratio(foreground, surface).toFixed(2)}`,
      );
      assert.ok(
        ratio(foreground, card) >= 4.5,
        `${name} ${token} on the preview: ${ratio(foreground, card).toFixed(2)}`,
      );
    }
  }
  // The message the preview showed is still what Send posts.
  assert.equal(shareMessage(payload()), "A page\n\nWorth reading\n\nhttps://example.com/page");
});

test("each Bot is listed once: a recent Bot isn't offered again below, and a match is listed once while searching", async () => {
  useApp.setState({ bots: crowd() });
  localStorage.setItem(SHARE_RECENT_KEY, JSON.stringify(["gamma", "alpha"]));
  await seed(payload());
  await open();
  const names = () => rows().map(nameOf);
  assert.equal(new Set(names()).size, names().length, "no Bot appears twice");
  assert.deepEqual(names().length, 7);
  assert.deepEqual(
    [...document.querySelectorAll("h2")]
      .map((heading) => heading.textContent)
      .filter((text) => /Who gets it|Bots/.test(text ?? "")),
    ["Who gets it"],
  );
  assert.deepEqual(
    [...document.querySelectorAll("h3")].map((heading) => heading.textContent),
    ["More Bots"],
  );
  assert.equal(selected().length, 1, "the one preselected Bot is checked once");
  const recent = labeled("Recent Bots")!;
  const more = labeled("More Bots")!;
  assert.equal(rows().filter((element) => recent.contains(element) && more.contains(element)).length, 0);
  assert.equal(
    [...recent.querySelectorAll("button[aria-pressed]")].length +
      [...more.querySelectorAll("button[aria-pressed]")].length,
    7,
  );
  await typeInto(labeled<HTMLInputElement>("Search Bots")!, "a");
  assert.equal(new Set(names()).size, names().length, "searching lists each match once");
  assert.ok(labeled("Recent Bots") === null, "the shortcuts step aside while searching");
  assert.ok(labeled("All Bots"), "and the list is the whole roster again");
});

test("with no more Bots than the shortcuts, the sheet doesn't list them a second time or ask for a search", async () => {
  useApp.setState({ bots: Object.fromEntries(Object.entries(bots()).slice(0, 2)) });
  localStorage.setItem(SHARE_RECENT_KEY, JSON.stringify(["alpha"]));
  await seed(payload());
  await open();
  assert.equal(rows().length, 2, "each of the two Bots once");
  assert.ok(labeled("Search Bots") === null, "nothing left to search");
  assert.ok(document.querySelector("[aria-label='More Bots']") === null);
  assert.deepEqual(
    [...document.querySelectorAll("h2")]
      .map((heading) => heading.textContent)
      .filter((text) => /Who gets it|Bots/.test(text ?? "")),
    ["Who gets it"],
  );
  assert.ok(button("Send to Alpha"), "the action still works");
});

// ---------- #73: the states of the boards `21 · Share · State sheet` ----------

const png = (seed = 1) =>
  new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, seed, seed, seed, seed]).buffer;
const photoMeta = (name: string, size = 12) => ({ name, mimeType: "image/png", size, stored: true });
const uploads = () => {
  t3.call = async (method, params) => {
    assert.equal(method, "attachments.createUploadUrl");
    return { attachmentId: `upload-${params.name}`, relativeUrl: `/upload/${params.name}` };
  };
};
const providers = () => [
  {
    instanceId: "fixture",
    driver: "fixture",
    displayName: "Fixture",
    enabled: true,
    status: "ready",
    models: [
      { slug: "sees", name: "Sonnet 5.5", isDefault: true },
      { slug: "sonnet", name: "Sonnet 5" },
      { slug: "haiku", name: "Haiku 3", capabilities: { inputModalities: ["text"] } },
    ],
  },
];

test("the file classifier: pictures and readable files go, a contact card or a video asks, a failed file never goes", () => {
  assert.equal(isReadableShareFile("a.png", "image/png"), true);
  assert.equal(
    isReadableShareFile("a.heic", "image/heic"),
    false,
    "only the four image types reach a model as pictures",
  );
  assert.equal(isReadableShareFile("Nota fiscal 1182.pdf", "application/pdf"), true);
  assert.equal(isReadableShareFile("Contacts.vcf", "text/vcard"), false);
  assert.equal(isReadableShareFile("clip.mp4", "video/mp4"), false);
  assert.equal(isReadableShareFile("notes.md", "application/octet-stream"), true, "no type: the name decides");
  assert.equal(isReadableShareFile("blob.bin", ""), false);
  const files = [new File(["x"], "a.png", { type: "image/png" }), new File(["x"], "c.vcf", { type: "text/vcard" })];
  const states = classifyShareFiles(
    {
      files: [
        photoMeta("a.png"),
        { name: "c.vcf", mimeType: "text/vcard", size: 1, stored: true },
        { name: "big.mp4", mimeType: "video/mp4", size: 1, stored: false, reason: "too-large" },
      ],
    },
    [...files, null],
  );
  assert.deepEqual(
    states.map((state) => state.problem),
    [null, "unsupported", "too-large"],
  );
  assert.deepEqual(
    filesToSend(states, new Set()).map((file) => file.name),
    ["a.png"],
  );
  assert.deepEqual(
    filesToSend(states, new Set([1])).map((file) => file.name),
    ["a.png", "c.vcf"],
    "Send anyway adds the unsupported file only",
  );
  assert.deepEqual(
    filesToSend(states, new Set([2])).map((file) => file.name),
    ["a.png"],
    "a file that failed can't be forced",
  );
});

test("vision: a model sees images unless it says it doesn't, and a model that does is offered", () => {
  assert.equal(modelVision({ slug: "x", name: "X" }), "sees");
  assert.equal(modelVision({ slug: "x", name: "X", capabilities: { inputModalities: ["text"] } as never }), "blind");
  assert.equal(
    modelVision({ slug: "x", name: "X", capabilities: { inputModalities: ["text", "image"] } as never }),
    "sees",
  );
  assert.equal(modelVision({ slug: "gpt-3.5-turbo", name: "GPT-3.5" }), "blind", "a known text-only model");
  assert.equal(modelVision({ slug: "gpt-5", name: "GPT-5" }), "sees", "a model we can't judge is never warned about");
  const result = botVision({ instanceId: "fixture", model: "haiku" }, providers() as never);
  assert.equal(result.sees, false);
  assert.equal(result.modelName, "Haiku 3");
  assert.equal(result.offer?.selection.model, "sees", "the provider's default that sees images");
  assert.equal(botVision({ instanceId: "fixture", model: "sonnet" }, providers() as never).offer, null);
});

test("many items: three thumbnails and the count left, with the total said once", async () => {
  const names = Array.from({ length: 12 }, (_, index) => `IMG_${index}.png`);
  await seed(
    payload({ title: "", text: "", url: "", files: names.map((name) => photoMeta(name, 12)) }),
    names.map(() => png()),
  );
  await open();
  const tiles = [...document.querySelectorAll(".share-tile")];
  assert.equal(tiles.length, 4, "three pictures and the +9 tile");
  assert.equal(tiles[3].textContent?.replace(/\s+/g, " ").trim(), "+9 more files");
  assert.match(document.body.textContent ?? "", /12 photos · 144 B/);
  assert.ok(button("Send 12 photos to Delta"), "the button says what it sends and to whom");
  assert.deepEqual(
    tiles.map((tile) => (tile as HTMLElement).style.animationDelay),
    ["0ms", "40ms", "80ms", "120ms"],
    "they fan in 40 ms apart",
  );
});

test("one file too big (red) and one the bots can't read (amber): Send anyway sends the second as a plain file, the first never goes", async () => {
  await seed(
    payload({
      title: "",
      text: "",
      url: "",
      files: [
        photoMeta("IMG_1.png"),
        { name: "Video_0412.mp4", mimeType: "video/mp4", size: 380 * 1024 * 1024, stored: false, reason: "too-large" },
        { name: "Contacts.vcf", mimeType: "text/vcard", size: 2_000, stored: true },
      ],
    }),
    [png(), null, new TextEncoder().encode("BEGIN:VCARD").buffer],
  );
  await open();
  const text = document.body.textContent ?? "";
  assert.match(text, /Video_0412\.mp4 is 380 MB\. The limit is 100 MB, so it won't be sent\./);
  assert.match(text, /Contacts\.vcf isn't a file Delta can read\. Send it anyway as a plain file\?/);
  assert.equal(document.querySelectorAll(".share-tile.is-error").length, 1);
  assert.equal(document.querySelectorAll(".share-tile.is-warn").length, 1);
  uploads();
  globalThis.fetch = async (url) => {
    fetchCalls.push(url);
    return Response.json({});
  };
  assert.ok(button("Send 1 photo to Delta"), "the unsupported file waits for a yes");
  await click(button("Send anyway"));
  assert.match(document.body.textContent ?? "", /Contacts\.vcf will be sent as a plain file\./);
  assert.equal(document.querySelectorAll(".share-tile.is-warn").length, 0);
  await click(button("Send 2 files to Delta"));
  await settle();
  await settle();
  assert.deepEqual(
    commands[0].attachments.map((item) => [item.type, item.name]),
    [
      ["image", "IMG_1.png"],
      ["file", "Contacts.vcf"],
    ],
  );
  assert.equal(fetchCalls.length, 2, "the video was never uploaded");
});

test("an image a provider can't take as a picture goes as the plain file the person agreed to", async () => {
  await seed(
    payload({
      title: "",
      text: "",
      url: "",
      files: [{ name: "IMG_1.heic", mimeType: "image/heic", size: 5, stored: true }],
    }),
    [png()],
  );
  const asked = [];
  t3.call = async (method, params) => {
    asked.push(params);
    return { attachmentId: `upload-${params.name}`, relativeUrl: `/upload/${params.name}` };
  };
  globalThis.fetch = async (url) => {
    fetchCalls.push(url);
    return Response.json({});
  };
  await open();
  assert.match(document.body.textContent ?? "", /IMG_1\.heic isn't a file Delta can read/);
  await click(button("Send anyway"));
  await click(button("Send 1 file to Delta"));
  await settle();
  await settle();
  assert.deepEqual(
    asked.map((item) => [item.type, item.mimeType]),
    [["file", "application/octet-stream"]],
  );
  assert.equal(commands[0].attachments[0].type, "file");
});

test("a link from the browser shows its title and where it lives, and nothing is fetched", async () => {
  await seed(
    payload({
      title: "Hetzner Cloud: dedicated vCPU pricing and limits for 2027",
      text: "",
      url: "https://www.hetzner.com/cloud",
    }),
  );
  await open();
  const card = document.querySelector(".share-link-card")!;
  assert.match(card.textContent ?? "", /Hetzner Cloud: dedicated vCPU pricing and limits for 2027/);
  assert.equal(card.querySelector("a")?.textContent, "hetzner.com");
  assert.equal(card.querySelector("a")?.getAttribute("href"), "https://www.hetzner.com/cloud");
  assert.equal(fetchCalls.length, 0);
  assert.match(document.querySelector(".share-kind")?.textContent ?? "", /a link/);
});

test("the model can't see images: the sheet says so before sending, offers a model that does, and the send says anyway", async () => {
  const pesquisa = { ...bot("pesquisa", "Pesquisa", 5), label: "" };
  useApp.setState({
    bots: { ...bots(), pesquisa },
    providers: providers(),
    threads: { "thread-pesquisa": { modelSelection: { instanceId: "fixture", model: "haiku" } } },
  });
  localStorage.setItem(SHARE_RECENT_KEY, JSON.stringify(["pesquisa", "alpha"]));
  await seed(payload({ title: "", text: "", url: "", files: [photoMeta("Foto.png")] }), [png()]);
  await open();
  assert.deepEqual(selected(), ["Pesquisa"]);
  assert.match(row("Pesquisa")?.textContent ?? "", /Can't see images · Haiku 3/, "the card says it too");
  assert.match(
    document.body.textContent ?? "",
    /Pesquisa's model \(Haiku 3\) can't see images\. It would only get the file names\./,
  );
  assert.ok(button("Send 1 photo to Pesquisa anyway"), "no silent send");
  await click(button("Use Sonnet 5.5 for this chat"));
  assert.deepEqual(commands.at(-1), {
    type: "thread.model-selection.set",
    threadId: "thread-pesquisa",
    modelSelection: { instanceId: "fixture", model: "sees" },
  });
  // T3 reports the new model; the warning goes with it.
  await act(async () =>
    useApp.setState({ threads: { "thread-pesquisa": { modelSelection: { instanceId: "fixture", model: "sees" } } } }),
  );
  assert.ok(!(document.body.textContent ?? "").includes("can't see images. It would"));
  assert.ok(button("Send 1 photo to Pesquisa"));
});

test("a share sent offline waits for the connection: the files stay, Cancel takes it back, and the first pass online sends it once", async () => {
  await seed(payload({ title: "", text: "", url: "", files: [photoMeta("a.png"), photoMeta("b.png")] }), [
    png(1),
    png(2),
  ]);
  useApp.setState({ offline: true });
  await open();
  assert.match(document.body.textContent ?? "", /You're offline\. The 2 photos will send to Delta when you're back\./);
  await typeInto(labeled<HTMLTextAreaElement>("Add a note"), "Lança essas notas");
  await click(button("Send 2 photos to Delta"));
  assert.equal(commands.length, 0, "nothing is uploaded or sent while offline");
  assert.match(document.body.textContent ?? "", /Queued for Delta/);
  assert.deepEqual(
    readShareQueue().map((entry) => [entry.id, entry.slug, entry.note]),
    [[SHARE_ID, "delta", "Lança essas notas"]],
  );
  await click(button("Cancel"));
  assert.deepEqual(readShareQueue(), []);
  assert.ok(button("Send 2 photos to Delta"), "back to a sheet that can send");
  await click(button("Send 2 photos to Delta"));
  // The connection is back: the pass sends it, with the share's id as the message id, once.
  useApp.setState({ offline: false });
  uploads();
  globalThis.fetch = async (url) => {
    fetchCalls.push(url);
    return Response.json({});
  };
  assert.equal(await flushQueuedShares(), 1);
  assert.equal(commands.length, 1);
  assert.equal(commands[0].commandId, SHARE_ID);
  assert.equal(commands[0].attachments.length, 2);
  assert.match(commands[0].text, /Lança essas notas/);
  assert.deepEqual(readShareQueue(), []);
  assert.equal(await flushQueuedShares(), 0, "nothing is sent twice");
  assert.match(useApp.getState().toast ?? "", /Sent 2 photos to Delta/);
  assert.equal(useApp.getState().toastLink?.label, "Open chat");
  assert.deepEqual(await (await storage.open(SHARE_CACHE)).keys(), [], "the files are gone from the cache once sent");
});

test("sent: the toast says what went and offers Open chat, and the share is cleared", async () => {
  await seed(payload({ title: "", text: "", url: "", files: [photoMeta("a.png")] }), [png()]);
  uploads();
  globalThis.fetch = async (url) => {
    fetchCalls.push(url);
    return Response.json({});
  };
  await open();
  await click(button("Send 1 photo to Delta"));
  await settle();
  await settle();
  assert.equal(useApp.getState().toast, "Sent 1 photo to Delta");
  assert.equal(useApp.getState().toastLink?.label, "Open chat");
  assert.equal(useApp.getState().dialog, null);
});

test("an upload that fails shakes its tile, says which file, and Try again resumes without sending a second message", async () => {
  await seed(payload({ title: "", text: "", url: "", files: [photoMeta("IMG_2046.png"), photoMeta("IMG_2047.png")] }), [
    png(1),
    png(2),
  ]);
  uploads();
  let failing = true;
  globalThis.fetch = async (url) => {
    fetchCalls.push(url);
    if (failing && String(url).includes("IMG_2047")) throw new Error("connection lost");
    return Response.json({});
  };
  await open();
  await click(button("Send 2 photos to Delta"));
  await settle();
  await settle();
  assert.match(document.body.textContent ?? "", /Couldn't upload IMG_2047\.png/);
  assert.equal(document.querySelectorAll(".share-tile.is-shaking").length, 1, "the failed file shakes once");
  assert.equal(commands.length, 0, "no message went with a file missing");
  failing = false;
  fetchCalls.length = 0;
  await click(button("Try again"));
  await settle();
  await settle();
  assert.equal(fetchCalls.length, 1, "the first file isn't sent again");
  assert.equal(commands.length, 1);
  assert.equal(commands[0].attachments.length, 2);
});

// ---------- #73: does the picture reach the provider turn as a picture? The fake T3 records what a model is handed ----------

async function withFakeT3<T>(run: (fake: { rpc: ServerT3Client; origin: string }) => Promise<T>): Promise<T> {
  const root = await mkdtemp(join(tmpdir(), "bot-share-t3-"));
  const fake = await startFakeT3(root, 0, { scenario: "share-photos" });
  const origin = `http://127.0.0.1:${fake.port}`;
  const rpc = new ServerT3Client({ baseUrl: origin, token: "fixture-only" });
  const realFetch = NODE_FETCH;
  try {
    globalThis.fetch = realFetch; // the server client connects with the real one
    // ...and Node's WebSocket opens with Node's own Event, not the page's.
    const pageEvent = Object.getOwnPropertyDescriptor(globalThis, "Event")!;
    Object.defineProperty(globalThis, "Event", { configurable: true, writable: true, value: NODE_EVENT });
    try {
      await rpc.connect();
    } finally {
      Object.defineProperty(globalThis, "Event", pageEvent);
    }
    // The page's T3 boundary, pointed at the fake: the real upload and dispatch code runs against it.
    t3.call = (method, params) => rpc.call(method, params);
    t3.dispatch = (command) =>
      rpc.call("orchestration.dispatchCommand", { commandId: crypto.randomUUID(), ...command });
    globalThis.fetch = async (url, init) =>
      realFetch(`${origin}${String(url).replace(/^\/t3/, "")}`, {
        ...init,
        body: init?.body ? Buffer.from(await (init.body as Blob).arrayBuffer()) : undefined,
      });
    return await run({ rpc, origin });
  } finally {
    globalThis.fetch = realFetch;
    rpc.close();
    await fake.close();
    await rm(root, { recursive: true });
  }
}

test("a shared photo reaches a model with vision as a picture, byte for byte, and a text-only model gets only its name", async () => {
  await withFakeT3(async ({ rpc, origin }) => {
    const config = (await rpc.call("server.getConfig", {})) as { providers: unknown[] };
    const snapshot = await new Promise<{ threads: { id: string; modelSelection: unknown }[] }>((resolve) => {
      rpc.stream("orchestration.subscribeShell", {}, (event: any) => {
        if (event.kind === "snapshot") resolve(event.snapshot);
      });
    });
    const model = (slug: string) => snapshot.threads.find((thread) => thread.id === `thread-${slug}`)!.modelSelection;
    const botFor = (slug: string, name: string) => ({ ...bot(slug, name, 1), projectId: `project-${slug}` });
    useApp.setState({
      bots: { atlas: botFor("atlas", "Atlas"), pesquisa: botFor("pesquisa", "Pesquisa") },
      providers: config.providers,
      threads: {
        "thread-atlas": { modelSelection: model("atlas") },
        "thread-pesquisa": { modelSelection: model("pesquisa") },
      },
    });
    // A real PNG: a 2x2 image, its bytes are what the model has to be handed.
    const bytes = Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAAFElEQVR4nGP8z8Dwn4GBgYGJAQoAHxcCAr7wL60AAAAASUVORK5CYII=",
      "base64",
    );
    const sha = createHash("sha256").update(bytes).digest("hex");
    const turns = async () =>
      ((await (await NODE_FETCH(`${origin}/fixture/provider-turns`)).json()) as { turns: any[] }).turns;
    for (const [slug, name, sees] of [
      ["atlas", "Atlas", true],
      ["pesquisa", "Pesquisa", false],
    ] as const) {
      const id = crypto.randomUUID();
      await seed(payload({ id, title: "", text: "", url: "", files: [photoMeta("IMG_2047.png", bytes.length)] }), [
        bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.length),
      ]);
      localStorage.setItem(SHARE_RECENT_KEY, JSON.stringify([slug]));
      await act(async () => {
        useApp.setState({ dialog: { kind: "share", id } });
      });
      await settle();
      assert.deepEqual(selected(), [name]);
      // The sheet warns before sending when the model can't look at it; the button says so.
      if (sees) await click(button("Send 1 photo to Atlas"));
      else {
        assert.match(document.body.textContent ?? "", /Pesquisa's model \(Haiku 3\) can't see images/);
        await click(button("Send 1 photo to Pesquisa anyway"));
      }
      for (let tries = 0; tries < 400 && useApp.getState().dialog; tries++) {
        await settle();
        await new Promise((resolve) => setTimeout(resolve, 5));
      }
      assert.equal(useApp.getState().dialog, null, "the sheet closed: the message went");
      const turn = (await turns()).at(-1);
      assert.equal(turn.threadId, `thread-${slug}`);
      assert.equal(turn.sees, sees);
      const images = turn.parts.filter((part) => part.type === "image");
      if (sees) {
        assert.equal(images.length, 1, "the photo is a picture in the provider's turn");
        assert.equal(images[0].mimeType, "image/png");
        assert.equal(images[0].sha256, sha, "the bytes the model gets are the bytes that were shared");
        assert.equal(images[0].bytes, bytes.length);
        assert.ok(
          !turn.parts.some((part) => part.type === "text" && /attached file/.test(part.text)),
          "not also as a name",
        );
      } else {
        assert.equal(images.length, 0, "a model that can't see gets no picture");
        assert.ok(
          turn.parts.some((part) => part.type === "text" && part.text === "[attached file: IMG_2047.png]"),
          "only the name, which is what the sheet warned about",
        );
      }
    }
  });
});

test("up to six Bots are one list, the recent ones first, with nothing to search", async () => {
  localStorage.setItem(SHARE_RECENT_KEY, JSON.stringify(["gamma", "alpha"]));
  await seed(payload());
  await open();
  assert.deepEqual(
    rows().map(nameOf),
    ["Gamma", "Alpha", "Delta", "Beta"],
    "recent first, then the rest, every Bot once",
  );
  assert.ok(labeled("Search Bots") === null);
  assert.equal(document.querySelectorAll("h3").length, 0);
  assert.deepEqual(selected(), ["Gamma"]);
});
