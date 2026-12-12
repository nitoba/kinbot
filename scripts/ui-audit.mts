#!/usr/bin/env node
// Looks for text and buttons that don't fit: the built app over a fixture, in headless Chrome, with long names, in both
// languages and several widths. Not part of `bun run check` (it takes minutes). It needs a Chrome or Chromium:
//   bun run --cwd web build
//   CHROME=/path/to/chrome node scripts/ui-audit.mts [--scenarios basic,home] [--widths 1440,390] [--locales pt-BR,en]
//     [--pages home,settings:bots,bot] [--click] [--out FOLDER] [--themes dark,light]
// `--click` also presses every button of every page and looks at what opens. One line per finding, with where and what;
// `--out` keeps a picture of each. It exits 1 when it found something.
// What runs in the page is sent there as text, so each piece holds its own helpers.
/* oxlint-disable unicorn/consistent-function-scoping */
import { spawn } from "node:child_process";
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import path from "node:path";
import { createFixture } from "./fixture.mts";

type Json = any;
type Finding = { kind: string; what: string; text: string; detail: string; box: [number, number, number, number] };

const flag = (name: string, fallback: string) => {
  const at = process.argv.indexOf(`--${name}`);
  return at < 0 ? fallback : process.argv[at + 1];
};
const list = (name: string, fallback: string) => flag(name, fallback).split(",").filter(Boolean);
const SETTINGS =
  "account general appearance notifications voice bots permissions models room-router connectors vault machines remote-access channels computer updates usage-stats beta";
const PAGES = [
  ..."list home needs chats work routines map projects health bot memory rooms threads rail".split(" "),
  ...SETTINGS.split(" ").map((section) => `settings:${section}`),
];
const wait = (ms: number) => new Promise((done) => setTimeout(done, ms));

async function findChrome() {
  if (process.env.CHROME) return process.env.CHROME;
  const cache = path.join(homedir(), ".cache", "ms-playwright");
  for (const folder of (await readdir(cache).catch(() => [])).toSorted().toReversed())
    if (folder.startsWith("chromium_headless_shell-"))
      return path.join(cache, folder, "chrome-headless-shell-linux64", "chrome-headless-shell");
  throw new Error("Set CHROME to a Chrome or Chromium.");
}

async function openChrome() {
  const profile = await mkdtemp(path.join(tmpdir(), "kinbot-ui-audit-"));
  const child = spawn(
    await findChrome(),
    ["--headless", "--no-sandbox", "--remote-debugging-port=0", `--user-data-dir=${profile}`, "about:blank"],
    { stdio: ["ignore", "ignore", "pipe"] },
  );
  const endpoint = await new Promise<string>((done, fail) => {
    let said = "";
    child.stderr.on("data", (chunk) => {
      said += chunk;
      const match = /ws:\/\/\S+/.exec(said);
      if (match) done(match[0]);
    });
    child.once("exit", () => fail(new Error(`Chrome left: ${said}`)));
  });
  const socket = new WebSocket(endpoint);
  await new Promise((done) => socket.addEventListener("open", done, { once: true }));
  let serial = 0;
  const waiting = new Map<number, { done: (value: Json) => void; fail: (error: Error) => void }>();
  socket.addEventListener("message", (event) => {
    const message = JSON.parse(String(event.data));
    const asked = waiting.get(message.id);
    if (!asked) return;
    waiting.delete(message.id);
    if (message.error) asked.fail(new Error(message.error.message));
    else asked.done(message.result);
  });
  const send = (method: string, params: object = {}, sessionId?: string) =>
    new Promise<Json>((done, fail) => {
      waiting.set(++serial, { done, fail });
      socket.send(JSON.stringify({ id: serial, method, params, sessionId }));
    });
  const { targetId } = await send("Target.createTarget", { url: "about:blank" });
  const { sessionId } = await send("Target.attachToTarget", { targetId, flatten: true });
  const page = (method: string, params: object = {}) => send(method, params, sessionId);
  await page("Page.enable");
  await page("Runtime.enable");
  return {
    page,
    async run(source: string): Promise<Json> {
      const said = await page("Runtime.evaluate", { expression: source, awaitPromise: true, returnByValue: true });
      if (said.exceptionDetails)
        throw new Error(said.exceptionDetails.exception?.description ?? said.exceptionDetails.text);
      return said.result.value;
    },
    async close() {
      const left = new Promise((done) => child.once("exit", done));
      child.kill();
      await left;
      await rm(profile, { recursive: true, force: true, maxRetries: 5 }).catch(() => {});
    },
  };
}

// Runs in the page before the app: people's data gets long. Every answer the app reads goes through JSON.parse or json().
function lengthen(locale: string) {
  localStorage.setItem("kinbot.language", locale);
  const threads = ((window as Json).auditThreads = new Map<string, string>());
  const rooms = ((window as Json).auditRooms = new Set<string>());
  const seen = new WeakSet();
  const walk = (value: Json): Json => {
    if (!value || typeof value !== "object" || seen.has(value)) return value;
    seen.add(value);
    const longer = (key: string, words: string) => {
      if (typeof value[key] === "string" && value[key] && !value[key].includes(words)) value[key] += ` ${words}`;
    };
    if ("mainThreadId" in value && "slug" in value && typeof value.name === "string")
      value.name = `Assistente Financeiro da Empresa Biosistêmica ${value.name}`.slice(0, 60);
    else if (typeof value.projectId === "string" && typeof value.id === "string" && "modelSelection" in value) {
      threads.set(value.id, value.projectId);
      longer("title", "· Fechamento mensal com a conciliação do extrato");
    } else if (Array.isArray(value.members) && typeof value.id === "string" && typeof value.name === "string") {
      rooms.add(value.id);
      longer("name", "Sala de Planejamento Financeiro Anual");
    } else if (typeof value.slug === "string" && "capabilities" in value) longer("name", "Pensamento Estendido (1M)");
    if (typeof value.instanceId === "string" && Array.isArray(value.models) && !value.displayName?.includes("Conta"))
      value.displayName = `${value.displayName ?? value.driver} Conta Secundária`;
    if (typeof value.email === "string" && value.email.includes("@"))
      value.email = "financeiro.contabilidade@empresabiosistemica.com.br";
    for (const key in value) walk(value[key]);
    return value;
  };
  const parse = JSON.parse;
  JSON.parse = (text, reviver) => walk(parse(text, reviver));
  const json = Response.prototype.json;
  Response.prototype.json = async function () {
    return walk(await json.call(this));
  };
}

// Runs in the page: everything on view that doesn't fit.
function measure(): Finding[] {
  const found: Finding[] = [];
  const short = (text: string) => text.replace(/\s+/g, " ").trim().slice(0, 60);
  const nameOf = (el: Element) =>
    el.tagName.toLowerCase() +
    [...el.classList]
      .filter((name) => !/[[\]:!]/.test(name))
      .slice(0, 5)
      .map((name) => `.${name}`)
      .join("");
  const where = (el: Element) => [el.parentElement, el].flatMap((one) => (one ? [nameOf(one)] : [])).join(" > ");
  const add = (kind: string, el: Element, detail: string) => {
    const { x, y, width, height } = el.getBoundingClientRect();
    const text = short(el.getAttribute("aria-label") ?? el.textContent ?? "");
    found.push({ kind, what: where(el), text, detail, box: [x, y, width, height] });
  };
  const shown = (el: Element) => {
    const box = el.getBoundingClientRect();
    return (
      box.width > 1 &&
      box.height > 1 &&
      el.checkVisibility({ opacityProperty: true, visibilityProperty: true }) &&
      !el.closest("[aria-hidden=true], [inert]")
    );
  };
  const inView = (el: Element) => {
    const box = el.getBoundingClientRect();
    return box.bottom > 0 && box.right > 0 && box.top < innerHeight && box.left < innerWidth;
  };
  const style = (el: Element) => getComputedStyle(el);
  const textsOf = (el: Element) => {
    const texts: { node: Text; rects: DOMRect[] }[] = [];
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode() as Text | null; node; node = walker.nextNode() as Text | null) {
      if (!node.data.trim() || !node.parentElement || !shown(node.parentElement)) continue;
      if (/absolute|fixed/.test(style(node.parentElement).position) && node.parentElement !== el) continue;
      const range = document.createRange();
      range.selectNodeContents(node);
      const rects = [...range.getClientRects()].filter((rect) => rect.width > 1);
      if (rects.length) texts.push({ node, rects });
    }
    return texts;
  };
  /** The box that cuts `el` sideways, and whether it scrolls instead. */
  const cutter = (el: Element) => {
    for (let up = el.parentElement; up && up !== document.documentElement; up = up.parentElement) {
      const { overflowX, position } = style(up);
      if (overflowX === "auto" || overflowX === "scroll") return { up, scrolls: true };
      if (overflowX !== "visible") return { up, scrolls: style(up).textOverflow === "ellipsis" };
      if (position === "fixed") return null;
    }
    return null;
  };
  const buttons = [
    ...document.querySelectorAll("button, a[href], [role=button], [role=tab], [role=menuitem], [role=option], summary"),
  ].filter((el) => shown(el) && inView(el));

  for (const el of buttons) {
    const box = el.getBoundingClientRect();
    const inline = style(el).display === "inline";
    for (const { node, rects } of textsOf(el)) {
      const parent = node.parentElement!;
      // A row or a card may hold a paragraph; a button as tall as a button may not hold two lines.
      const lines = new Set(rects.map((rect) => Math.round(rect.top))).size;
      const size = Number.parseFloat(style(parent).fontSize);
      if (!inline && lines > 1 && box.height < 60 && rects[0].height * lines > box.height - 8)
        add("wrap", el, `${lines} lines`);
      if (
        !inline &&
        el.tagName === "BUTTON" &&
        lines > 1 &&
        node.data.trim().length < 40 &&
        el.textContent!.trim() === node.data.trim() &&
        style(el).borderRadius !== "0px"
      )
        add("wrap", el, `label in ${lines} lines (${size}px)`);
      let clipped = false;
      for (let up: Element | null = parent; up; up = up === el ? null : up.parentElement)
        if (style(up).overflowX !== "visible") clipped = true;
      if (!inline && !clipped)
        for (const rect of rects)
          if (
            rect.left < box.left - 1 ||
            rect.right > box.right + 1 ||
            rect.top < box.top - 2 ||
            rect.bottom > box.bottom + 2
          ) {
            add(
              "spill",
              el,
              `text ${Math.round(rect.width)}x${Math.round(rect.height)} in ${Math.round(box.width)}x${Math.round(box.height)}`,
            );
            break;
          }
    }
    for (const svg of el.querySelectorAll(":scope > svg, :scope > span > svg")) {
      const want = Number(svg.getAttribute("width"));
      const got = (svg as SVGElement).clientWidth;
      if (want && got && got < want - 0.6) add("squeezed-icon", el, `${got.toFixed(1)} of ${want}`);
      const at = svg.getBoundingClientRect();
      if (shown(svg) && (at.left < box.left - 1 || at.right > box.right + 1) && style(svg).position === "static")
        add("icon-out", el, "");
    }
    // Ink on a filled button.
    const fill = style(el).backgroundColor;
    if (el.tagName === "BUTTON" && !el.matches(":disabled") && el.textContent!.trim()) {
      const first = textsOf(el)[0]?.node.parentElement;
      const ratio = first && contrast(style(first).color, fill);
      if (ratio && ratio < 4.4) add("contrast", el, `${ratio.toFixed(1)}:1, ${style(first).color} on ${fill}`);
    }
  }
  function contrast(ink: string, fill: string) {
    const pen = ((window as Json).auditPen ??= Object.assign(document.createElement("canvas"), {
      width: 1,
      height: 1,
    }).getContext("2d", { willReadFrequently: true })) as CanvasRenderingContext2D;
    const light = (color: string) => {
      pen.clearRect(0, 0, 1, 1);
      pen.fillStyle = color;
      pen.fillRect(0, 0, 1, 1);
      const [r, g, b, a] = pen.getImageData(0, 0, 1, 1).data;
      if (a < 250) return null;
      const [x, y, z] = [r, g, b].map((c) =>
        c / 255 <= 0.04045 ? c / 255 / 12.92 : ((c / 255 + 0.055) / 1.055) ** 2.4,
      );
      return 0.2126 * x + 0.7152 * y + 0.0722 * z;
    };
    const [a, b] = [light(ink), light(fill)];
    if (a === null || b === null) return null;
    return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
  }

  // A button that has nowhere to go: two of them on the same spot.
  for (const a of buttons)
    for (const b of buttons) {
      if (!(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING) || a.contains(b)) continue;
      const x = a.getBoundingClientRect();
      const y = b.getBoundingClientRect();
      const wide = Math.min(x.right, y.right) - Math.max(x.left, y.left);
      const tall = Math.min(x.bottom, y.bottom) - Math.max(x.top, y.top);
      if (wide < 3 || tall < 3) continue;
      // Both must be what a press there would find, or one is simply behind a dialog.
      const on = (el: Element) => {
        const { left, top, width, height } = el.getBoundingClientRect();
        const hit = document.elementFromPoint(left + width / 2, top + height / 2);
        return hit && el.contains(hit);
      };
      if (!on(a) || !on(b)) continue;
      // One of them in a list that scrolls under the other is cut by the list's edge.
      if (cutter(a)?.up !== cutter(b)?.up) continue;
      if (a.closest("[role=dialog], [role=menu]") !== b.closest("[role=dialog], [role=menu]")) continue;
      if ([a, b].some((el) => /absolute|fixed|sticky/.test(style(el).position))) continue;
      if (style(a).pointerEvents === "none" || style(b).pointerEvents === "none") continue;
      add(
        "overlap",
        a,
        `with "${short(b.getAttribute("aria-label") ?? b.textContent ?? "")}" ${Math.round(wide)}x${Math.round(tall)}`,
      );
    }

  for (const el of document.querySelectorAll("body *")) {
    if (!(el instanceof HTMLElement) || !shown(el) || !inView(el)) continue;
    if (el.closest(".md, pre, code, svg, textarea, .sr-only, .xterm, .uic-canvas, [data-sample]")) continue;
    const own = [...el.childNodes].some((node) => node.nodeType === 3 && node.textContent!.trim());
    if (!own) continue;
    const look = style(el);
    const box = el.getBoundingClientRect();
    if (look.position === "absolute" && look.clip !== "auto") continue;
    const wide = el.scrollWidth > el.clientWidth + 1 && look.display !== "inline";
    if (
      wide &&
      look.overflowX !== "visible" &&
      look.overflowX !== "auto" &&
      look.textOverflow !== "ellipsis" &&
      look.webkitLineClamp === "none"
    )
      add("cut", el, `${el.scrollWidth} in ${el.clientWidth}`);
    else if (wide && look.overflowX === "visible") add("overflow", el, `${el.scrollWidth} in ${el.clientWidth}`);
    if (wide && look.textOverflow === "ellipsis" && el.clientWidth < 28) add("crushed", el, `${el.clientWidth}px left`);
    if (wide && look.textOverflow === "ellipsis" && el.closest("button, [role=tab]") && el.clientWidth < 60)
      add("short-label", el, `${el.scrollWidth} in ${el.clientWidth}`);
    const cut = cutter(el);
    if (box.right > innerWidth + 1 || box.left < -1) {
      if (!cut?.scrolls && look.textOverflow !== "ellipsis" && look.webkitLineClamp === "none")
        add("off-screen", el, `${Math.round(box.left)}..${Math.round(box.right)} of ${innerWidth}`);
    } else if (cut && !cut.scrolls) {
      const edge = cut.up.getBoundingClientRect();
      const range = document.createRange();
      range.selectNodeContents(el);
      const text = range.getBoundingClientRect();
      const right = Math.min(text.right, look.overflowX === "visible" ? text.right : box.right);
      if (
        style(cut.up).textOverflow !== "ellipsis" &&
        (right > edge.right + 2 || text.left < edge.left - 2) &&
        text.left < edge.right
      )
        add("cut-by-parent", el, `${Math.round(right - edge.right)} past ${nameOf(cut.up)}`);
    }
  }
  if (document.documentElement.scrollWidth > innerWidth + 1) add("page-scrolls-sideways", document.documentElement, "");
  for (const el of document.querySelectorAll(".kin-peek, [role=menu], [role=listbox], [role=tooltip], .kin-popup")) {
    if (!shown(el)) continue;
    const box = el.getBoundingClientRect();
    if (box.left < 4 || box.top < 4 || box.right > innerWidth - 4 || box.bottom > innerHeight - 4)
      if (style(el).position === "fixed") add("at-the-edge", el, `${Math.round(box.bottom)} of ${innerHeight}`);
  }
  // A row that scrolls sideways with nothing saying so.
  for (const el of document.querySelectorAll<HTMLElement>("body *"))
    if (
      /auto|scroll/.test(style(el).overflowX) &&
      el.scrollWidth > el.clientWidth + 2 &&
      shown(el) &&
      inView(el) &&
      !el.matches(".kin-strip-row, pre, textarea, .md *, [class*=table], [class*=code], [class*=diff]")
    )
      add("sideways", el, `${el.scrollWidth} in ${el.clientWidth}`);
  return found;
}

// Runs in the page: the buttons `--click` presses, each with what finds it again after a reload.
function pressable() {
  const count = new Map<string, number>();
  return [...document.querySelectorAll<HTMLElement>("button, [role=button], summary")].flatMap((el) => {
    if (!el.checkVisibility({ opacityProperty: true, visibilityProperty: true }) || el.matches(":disabled")) return [];
    if (el.closest("[aria-hidden=true], [inert]")) return [];
    const name = (el.getAttribute("aria-label") ?? el.textContent ?? "").trim().slice(0, 50);
    const look = `${el.className}|${name}`;
    const nth = count.get(look) ?? 0;
    count.set(look, nth + 1);
    return [{ look, nth, name, kind: el.className.replace(/\s+/g, " ") }];
  });
}
function press({ look, nth }: { look: string; nth: number }) {
  const el = [...document.querySelectorAll<HTMLElement>("button, [role=button], summary")].filter(
    (one) =>
      `${one.className}|${(one.getAttribute("aria-label") ?? one.textContent ?? "").trim().slice(0, 50)}` === look,
  )[nth];
  el?.scrollIntoView({ block: "nearest" });
  el?.click();
  return !!el;
}

const { version } = JSON.parse(await readFile(new URL("../package.json", import.meta.url), "utf8"));
const out = flag("out", "");
const clicks = process.argv.includes("--click");
const widths = list("widths", "1440,1024,768,390").map(Number);
const locales = list("locales", "pt-BR,en");
const themes = list("themes", "dark");
const pages = list("pages", PAGES.join(","));
if (out) await mkdir(out, { recursive: true });
const chrome = await openChrome();
const reported = new Set<string>();

for (const scenario of list("scenarios", "basic")) {
  const fixture = await createFixture({ scenario });
  const pressed = new Set<string>();
  try {
    for (const theme of themes)
      for (const locale of locales) {
        if (scenario !== "fresh-install")
          await fixture.request("/api/settings", "PUT", {
            theme,
            language: locale,
            palette: "kinbot",
            paletteVersion: 1,
            whatsNewSeen: version,
          });
        await fixture.request("/api/telemetry", "PUT", { enabled: false }).catch(() => {}); // asked and answered
        await chrome.page("Page.addScriptToEvaluateOnNewDocument", {
          source: `(${lengthen})(${JSON.stringify(locale)})`,
        });
        for (const width of widths) {
          const phone = width < 600;
          await chrome.page("Emulation.setDeviceMetricsOverride", {
            width,
            height: phone ? 844 : 800,
            deviceScaleFactor: 1,
            mobile: phone,
          });
          await chrome.page("Emulation.setTouchEmulationEnabled", { enabled: phone });
          const open = async (query: string) => {
            await chrome.page("Page.navigate", { url: `${fixture.url}/${query}` });
            for (let tries = 0; tries < 30; tries++) {
              await wait(100);
              const ready = await chrome
                .run("document.querySelectorAll('button').length > 2 && !document.querySelector('.app-loading')")
                .catch(() => false);
              if (ready) break;
            }
            await wait(450);
          };
          const shot = async (name: string, clip: object) => {
            const { data } = await chrome.page("Page.captureScreenshot", { clip });
            await writeFile(path.join(out, `${name}.png`), Buffer.from(data, "base64"));
          };
          const look = async (place: string) => {
            const findings = (await chrome.run(`(${measure})()`)) as Finding[];
            for (const finding of findings) {
              const key = `${finding.kind}|${finding.what}`;
              if (reported.has(key)) continue;
              reported.add(key);
              const n = reported.size;
              console.log(
                `${String(n).padStart(3)} ${finding.kind.padEnd(14)} ${scenario} ${place} ${width} ${locale} ${theme}\n      ${finding.what}\n      "${finding.text}" ${finding.detail}`,
              );
              if (!out) continue;
              const [x, y, w, h] = finding.box;
              const clip = {
                x: Math.max(0, x - 60),
                y: Math.max(0, y - 50),
                width: Math.min(w + 120, 720),
                height: Math.min(h + 100, 420),
                scale: 1.5,
              };
              await shot(`${String(n).padStart(3, "0")}-${finding.kind}`, clip);
            }
          };
          const visit = async (place: string, query: string, before?: () => Promise<void>) => {
            await open(query);
            await before?.();
            await look(place);
            if (!clicks) return;
            for (const target of (await chrome.run(`(${pressable})()`)) as Json[]) {
              // One of each look per page and width: ten bots' rows open the same thing.
              const key = `${width > 760}|${place.split(" ")[0]}|${target.kind}|${target.kind.length < 12 ? target.name : target.name.slice(0, 12)}`;
              if (pressed.has(key)) continue;
              pressed.add(key);
              await open(query);
              await before?.();
              if (!(await chrome.run(`(${press})(${JSON.stringify(target)})`).catch(() => false))) continue;
              await wait(500);
              await look(`${place} ▸ ${target.name.slice(0, 30)}`).catch(() => {});
            }
          };
          for (const page of pages) {
            if (page.startsWith("settings:")) await visit(page, `?page=settings&section=${page.slice(9)}`);
            else if (page === "list") await visit(page, "");
            else if (page === "bot" || page === "memory") {
              await open("?page=home");
              const thread = (await chrome.run("[...window.auditThreads.values()][0]")) as string | null;
              if (!thread) continue;
              const slug = thread.replace(/^project-/, "");
              await visit(page, page === "bot" ? `?bot=${slug}` : `?page=memory&bot=${slug}`);
            } else if (page === "threads") {
              await open("?page=chats");
              const threads = (await chrome.run("[...window.auditThreads]")) as [string, string][];
              for (const [id, project] of threads.slice(0, 40))
                await visit(`thread ${id}`, `?bot=${project.replace(/^project-/, "")}&thread=${id}`);
            } else if (page === "rooms") {
              await open("?page=home");
              for (const id of (await chrome.run("[...window.auditRooms]")) as string[])
                await visit(`room ${id}`, `?room=${id}`);
            } else if (page === "rail") {
              if (phone) continue;
              await open("?page=home");
              await chrome.run('localStorage.setItem("bot.sidebar.compact", "1")');
              await open("?page=home");
              await chrome.run('localStorage.removeItem("bot.sidebar.compact")');
              await wait(600);
              await look("rail");
              const faces = (await chrome.run(
                `[...document.querySelectorAll(".kin-rail-list button")].map((el) => { const b = el.getBoundingClientRect(); return [b.x + b.width / 2, b.y + b.height / 2]; })`,
              )) as [number, number][];
              for (const [x, y] of faces) {
                await chrome.page("Input.dispatchMouseEvent", { type: "mouseMoved", x: 900, y: 10 });
                await wait(250);
                await chrome.page("Input.dispatchMouseEvent", { type: "mouseMoved", x, y });
                await wait(700);
                await look("rail hover");
                if (out)
                  await shot(`rail-${width}-${locale}-${Math.round(y)}`, {
                    x: 0,
                    y: 0,
                    width: 480,
                    height: 800,
                    scale: 1.5,
                  });
              }
            } else await visit(page, `?page=${page}`);
          }
        }
      }
  } finally {
    await fixture.close();
  }
}
await chrome.close();
console.log(`${reported.size} findings`);
process.exitCode = reported.size ? 1 : 0;
