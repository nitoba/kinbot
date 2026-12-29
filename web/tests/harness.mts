// What the delivery-8 dialog tests share. A happy-dom window for the globals the app reads, the part of the app
// the test names bundled once with Vite (the same way the other tests do it), and the few helpers every dialog
// test uses. `mount` renders into a fresh <main>; `close` stops the window and removes the bundle.
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { MessageChannel } from "node:worker_threads";
import { Window } from "happy-dom";
import { buildOnce, domWindow, entryChunk, passTime } from "./support.mts";

export const src = fileURLToPath(new URL("../src/", import.meta.url));
const flush = () => new Promise((resolve) => setTimeout(resolve, 0));
const modulePath = (file: string) => JSON.stringify(`${src}${file}`);

const GLOBALS = [
  "window",
  "document",
  "navigator",
  "HTMLElement",
  "HTMLInputElement",
  "HTMLTextAreaElement",
  "HTMLCanvasElement",
  "Element",
  "Node",
  "Event",
  "MouseEvent",
  "KeyboardEvent",
  "PointerEvent",
  "localStorage",
  "requestAnimationFrame",
  "cancelAnimationFrame",
  "ResizeObserver",
  "IntersectionObserver",
] as const;

export async function moduleEnv<Exports>(
  name: string,
  /** The module the test imports: `export … from ${JSON.stringify(src + "…")}` lines. */
  exportsSource: (path: (file: string) => string) => string,
  size = { width: 1440, height: 900 },
  /** Changes a source file before it is bundled, to count what it draws. */
  change?: (code: string, file: string) => string,
) {
  const channels: MessageChannel[] = [];
  globalThis.MessageChannel = class extends MessageChannel {
    constructor() {
      super();
      channels.push(this);
    }
  };
  const window = domWindow(new Window({ url: `http://${name}.test`, ...size }));
  for (const key of GLOBALS) Object.defineProperty(globalThis, key, { configurable: true, value: window[key] });
  globalThis.getComputedStyle = window.getComputedStyle.bind(window);
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  window.HTMLElement.prototype.getClientRects = function (this: HTMLElement) {
    // The phone-only header is `display: none` on a desktop and has no boxes.
    return (this.hidden || this.closest(".bot-mobile-only-header")
      ? []
      : [{ width: 32, height: 32 }]) as unknown as DOMRectList;
  };
  const virtual = `virtual:${name}`;
  const bundle = await buildOnce({
    configFile: false,
    logLevel: "silent",
    define: { "process.env.NODE_ENV": '"development"' },
    plugins: [
      {
        name: `${name}-entry`,
        resolveId: (id) => (id.endsWith(virtual) ? `\0${virtual}` : undefined),
        load: (id) =>
          id === `\0${virtual}`
            ? `export { createElement, act } from "react";
               export { createRoot } from "react-dom/client";
               ${exportsSource(modulePath)}`
            : undefined,
      },
      {
        name: `${name}-change`,
        enforce: "pre",
        transform: (code: string, id: string) => {
          const changed = change?.(code, id.replaceAll("\\", "/")) ?? code;
          return changed === code ? undefined : { code: changed, map: null };
        },
      },
    ],
    ssr: { noExternal: true },
    build: { ssr: virtual, write: false },
  });
  const dir = await mkdtemp(join(tmpdir(), `${name}-`));
  const entry = join(dir, "components.mjs");
  await writeFile(entry, entryChunk(bundle).code);
  const mod = (await import(pathToFileURL(entry).href)) as {
    createElement: (...args: unknown[]) => unknown;
    act: (run: () => unknown) => Promise<void>;
    createRoot: (host: Element) => { render: (node: unknown) => void; unmount: () => void };
  } & Exports;

  let root: ReturnType<typeof mod.createRoot> | undefined;
  return {
    window,
    mod,
    h: mod.createElement,
    act: mod.act,
    flush,
    mount: async (node: unknown) => {
      const host = document.createElement("main");
      document.body.append(host);
      root = mod.createRoot(host);
      const mounted = root;
      await mod.act(async () => {
        mounted.render(node);
        await flush();
      });
    },
    /** Update what is mounted. */
    render: (node: unknown) =>
      mod.act(async () => {
        assert.ok(root, "mount first");
        root.render(node);
        await flush();
      }),
    unmount: async () => {
      const mounted = root;
      root = undefined;
      if (mounted) await mod.act(async () => mounted.unmount());
      document.body.replaceChildren();
    },
    /** A press by someone who has read what is on screen: a card drops the ones that land as it appears (useClickGuard). */
    click: async (el: Element | null | undefined) => {
      assert.ok(el, "the control exists");
      passTime(1_000);
      await mod.act(async () => {
        (el as HTMLElement).click();
        await flush();
      });
    },
    typeInto: async (el: Element | null, value: string) => {
      assert.ok(el, "the field exists");
      const proto = el instanceof window.HTMLTextAreaElement ? window.HTMLTextAreaElement : window.HTMLInputElement;
      await mod.act(async () => {
        Object.getOwnPropertyDescriptor(proto.prototype, "value")!.set!.call(el, value);
        el.dispatchEvent(new window.Event("input", { bubbles: true }));
        await flush();
      });
    },
    buttonNamed: (label: string | RegExp, within: ParentNode = document) =>
      [...within.querySelectorAll<HTMLButtonElement>("button")].find((el) =>
        typeof label === "string" ? el.textContent!.trim() === label : label.test(el.textContent!),
      ),
    close: async () => {
      for (const channel of channels) {
        channel.port1.close();
        channel.port2.close();
      }
      await window.happyDOM.close();
      await rm(dir, { recursive: true });
    },
  };
}
