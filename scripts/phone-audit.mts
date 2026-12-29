#!/usr/bin/env node
// Walks the whole app at a phone's size, with a real person's long names, and says by measuring what doesn't fit: a page that
// slides sideways, text cut or over other text, a button whose words break or that leaves the text beside it a narrow column,
// controls on each other or under the composer, targets a finger misses. It needs the built app and a Chrome or Chromium:
//   bun run --cwd web build
//   node scripts/phone-audit.mts --out /var/tmp/phone                       (every scenario, every page; long)
//   node scripts/phone-audit.mts --scenarios home --pages home --press 0    (one page, nothing pressed; seconds)
//   node scripts/phone-audit.mts --repo ../kinbot-wt/other-branch …         (another checkout's app, with this tool)
// --scenarios, --pages (settings:bots, thread:<id>, bot, rooms …; "settings:account > Editar" presses what says so), --press N (how deep it opens what can be pressed: 1),
// --modes 360,320:largest,393:browser (width:text; text is normal, largest or browser), --theme light|dark, --only KINDS, --max N
// (screens of a page). `--out` keeps a picture of each screen, one of each finding, and report.json. Exits 1 when it found
// something that isn't in phone-audit-allowed.mts. The main screens are a test: phone-audit.test.mts.
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { openChrome, type Chrome } from "./audit-chrome.mts";
import {
  longData,
  madeOf,
  measurePhone,
  press,
  pressables,
  scrollOn,
  type Finding,
  type Target,
} from "./audit-phone-page.mts";
import { ALLOWED } from "./phone-audit-allowed.mts";

type Json = any;
type Fixture = {
  url: string;
  t3Port: number;
  request(route: string, method?: string, body?: unknown): Promise<{ status: number; body: Json }>;
  close(): Promise<void>;
};
export type Mode = { width: number; text: "normal" | "largest" | "browser"; keyboard?: boolean };
export type Found = Finding & { place: string; scenario: string; modes: string[]; picture?: string };

const SETTINGS =
  "account organization people roles team-usage log general appearance notifications voice bots permissions models usage room-router connectors vault machines remote-access channels computer updates usage-stats beta";
export const PAGES = [
  ..."list home needs chats work routines week map dashboard projects health bot memory rooms threads".split(" "),
  ...SETTINGS.split(" ").map((section) => `settings:${section}`),
];
/** What each scenario is for: the pages it fills. Any other page looks the same as in `basic`. */
export const SCENARIOS: Record<string, string[]> = {
  basic: PAGES,
  home: ["list", "home", "needs"],
  "home-first-time": ["home", "needs", "chats", "routines", "work", "projects"],
  showcase: ["list", "home", "needs", "work", "map", "rooms", "threads", "settings:usage-stats"],
  people: [
    "home",
    "rooms",
    ...["account", "organization", "people", "roles", "team-usage", "log"].map((s) => `settings:${s}`),
  ],
  // The same install as somebody else: a member's app, a visitor's, and the door (sign-in and an invite's page).
  "people:member": ["list", "home", "needs", "rooms", "?page=settings"],
  "people:visitor": ["list", "rooms"],
  "people:signed-out": ["list", "invite"],
  interactions: ["needs", "threads"],
  "latest-t3": ["needs", "threads", "routines"],
  conversation: ["threads"],
  "cut-answer": ["threads"],
  "app-receipt": ["threads", "rooms"],
  questions: ["needs", "threads"],
  "what-i-did": ["threads"],
  helpers: ["threads"],
  "generative-ui": ["threads"],
  context: ["threads"],
  "never-silent": ["needs", "threads"],
  "hold-links-location": ["threads", "needs"],
  "skill-offers": ["threads", "needs", "settings:computer"],
  "needs-you": ["needs", "home"],
  "approval-rules": ["needs", "threads", "settings:permissions"],
  access: ["threads", "settings:permissions", "bot"],
  "per-bot-access": ["settings:permissions"],
  "fine-access": ["settings:bots", "settings:connectors", "bot"],
  chats: ["bot", "chats"],
  "all-chats": ["chats"],
  rooms: ["rooms"],
  "room-discussions": ["rooms"],
  // A room with a project folder: its topics, one of each kind, its settings and the choice of a folder.
  "rooms:folder": ["", " > bocejo passa", " > Pasta do projeto", " > Pasta do projeto > ^Trocar$"].map(
    (at) => `rooms${at}`,
  ),
  routines: ["routines", "week", "home"],
  "routine-triggers": ["routines"],
  work: ["work"],
  "bot-map": ["map"],
  dashboard: ["dashboard"],
  reserve: ["settings:usage", "settings:bots", "bot", "threads", "rooms", "routines", "needs", "home"],
  library: ["projects"],
  memory: ["memory", "bot"],
  "memory-review": ["memory", "bot"],
  skills: ["settings:connectors", "bot"],
  executor: ["settings:connectors", "bot"],
  connectors: ["settings:connectors"],
  mcp: ["settings:connectors"],
  providers: ["settings:models"],
  accounts: ["settings:models"],
  spend: ["bot", "settings:bots", "settings:usage-stats", "needs"],
  browser: ["threads"],
  health: ["health"],
  "release-notes": ["home", "settings:updates"],
  "whats-new": ["home", "settings:updates"],
  "update-undone": ["home", "settings:updates"],
  activity: ["list", "home"],
  avatars: ["list", "bot"],
  "share-photos": ["bot"],
  dictation: ["bot", "settings:voice"],
  adopt: ["home", "projects"],
  "fresh-install": ["home"],
};
export const MODES: Mode[] = [
  { width: 360, text: "normal" },
  { width: 393, text: "normal" },
  { width: 320, text: "normal" },
  { width: 393, text: "browser" },
  { width: 360, text: "largest" },
  { width: 320, text: "largest" },
  { width: 393, text: "normal", keyboard: true },
];
/** A 393 x 873 phone less its status bar and Chrome's own bar; with the keyboard open. */
const TALL = 769;
const TALL_KEYBOARD = 400;
/** How long it waits for a page, or for what it is going to press, before saying it isn't there. */
const PATIENCE = 20_000;
const wait = (ms: number) => new Promise((done) => setTimeout(done, ms));
const nameOf = (mode: Mode) =>
  `${mode.width}${mode.text === "normal" ? "" : `:${mode.text}`}${mode.keyboard ? ":keyboard" : ""}`;
const call = (fn: Function, ...args: unknown[]) => `(${fn})(${args.map((one) => JSON.stringify(one)).join(",")})`;

/** Whether an entry of the list lets this finding be, and why. */
export const allowed = (one: Finding) =>
  ALLOWED.find(
    (entry) => entry.kind === one.kind && entry.what.test(one.what) && (!entry.text || entry.text.test(one.text)),
  );

export async function auditPhone({
  chrome,
  fixture,
  scenario,
  pages,
  modes = MODES,
  theme = "light",
  locale = "pt-BR",
  depth = 0,
  max = Infinity,
  version,
  signIn,
  invite,
  out = "",
  only,
  say = () => {},
}: {
  chrome: Chrome;
  fixture: Fixture;
  scenario: string;
  pages: string[];
  modes?: Mode[];
  theme?: string;
  locale?: string;
  /** How many presses deep it goes from each page. */
  depth?: number;
  max?: number;
  version: string;
  /** Who looks, where there are accounts. */
  signIn?: { email: string; password: string };
  /** An invite's link, for the page `invite`. */
  invite?: string;
  out?: string;
  only?: string[];
  say?: (line: string) => void;
}): Promise<{ found: Found[]; states: number }> {
  const found = new Map<string, Found>();
  const known = new Set<string>();
  const pressed = new Set<string>();
  let states = 0;
  let before = 0; // the states of the pages already done
  let pictures = 0;
  /** The person's settings, with what a first visit asks already answered. */
  const settle = async (put: (route: string, body: object) => Promise<number>) => {
    if (scenario === "fresh-install") return;
    const seen = scenario === "whats-new" ? {} : { whatsNewSeen: version };
    const status = await put("/api/settings", {
      theme,
      language: locale,
      palette: "kinbot",
      paletteVersion: 1,
      ...seen,
    });
    // A member has no settings of the server's: their language is the browser's, which longData sets.
    if (status !== 200 && !(signIn && status === 404)) throw new Error(`The settings weren't taken: ${status}`);
    await put("/api/telemetry", { enabled: false });
  };
  if (!scenario.startsWith("people"))
    await settle((route, body) => fixture.request(route, "PUT", body).then((said) => said.status));
  const script = await chrome.page("Page.addScriptToEvaluateOnNewDocument", {
    source: call(longData, { locale, text: "normal" }),
  });
  const size = (mode: Mode) =>
    chrome.page("Emulation.setDeviceMetricsOverride", {
      width: mode.width,
      height: mode.keyboard ? TALL_KEYBOARD : TALL,
      deviceScaleFactor: 1,
      mobile: true,
    });
  /** The same screen in another width or text size, live: what a person's own change of either does. */
  const wear = async (mode: Mode) => {
    await size(mode);
    await chrome.run(`(() => {
      const root = document.documentElement;
      root.style.setProperty("--kin-zoom", ${mode.text === "largest" ? '"1.25"' : '"1"'});
      root.style.setProperty("text-size-adjust", ${mode.text === "browser" ? '"130%"' : '"auto"'});
      if (${Boolean(mode.keyboard)}) {
        const layer = [...document.querySelectorAll("[role=dialog]")].at(-1) ?? document;
        const field = [...layer.querySelectorAll("textarea, input:not([type=checkbox], [type=radio], [type=range], [type=file]), [contenteditable=true]")].find((el) => el.checkVisibility());
        field?.focus();
        field?.scrollIntoView({ block: "nearest" });
      }
      for (const view of [window, visualViewport]) view.dispatchEvent(new Event("resize")); // what is placed by a measure is placed again
    })()`);
    await wait(90);
  };
  await chrome.page("Emulation.setTouchEmulationEnabled", { enabled: true });
  await chrome.page("Emulation.setEmulatedMedia", {
    features: [
      { name: "prefers-reduced-motion", value: "reduce" },
      { name: "prefers-color-scheme", value: theme },
    ],
  });
  const first = modes[0]!;
  const open = async (query: string) => {
    await size(first);
    await chrome.page("Page.navigate", { url: `${fixture.url}/${query}` });
    for (const until = Date.now() + PATIENCE; Date.now() < until;) {
      await wait(70);
      const ready = await chrome
        .run("document.querySelectorAll('button').length > 1 && !document.querySelector('.app-loading, .kin-boot')")
        .catch(() => false);
      if (ready) break;
    }
    await wait(350);
  };
  const shot = async (name: string, clip?: object) => {
    const { data } = await chrome.page("Page.captureScreenshot", { format: "png", ...(clip ? { clip } : {}) });
    await writeFile(path.join(out, name), Buffer.from(data, "base64"));
  };
  const note = async (place: string, mode: Mode, findings: Finding[]) => {
    for (const one of findings) {
      if (only && !only.includes(one.kind)) continue;
      const key = `${one.kind}|${one.what}`;
      const old = found.get(key);
      if (old) {
        if (!old.modes.includes(nameOf(mode))) old.modes.push(nameOf(mode));
        continue;
      }
      const entry: Found = { ...one, place, scenario, modes: [nameOf(mode)] };
      found.set(key, entry);
      if (!out) continue;
      const [x, y, w, h] = one.box;
      entry.picture = `f-${scenario}-${String(found.size).padStart(3, "0")}-${one.kind}.png`;
      await chrome.run(
        `(() => { const mark = document.createElement("div"); mark.id = "audit-mark"; mark.style.cssText = "position:fixed;z-index:99999;pointer-events:none;outline:2px solid red;zoom:" + 1 / (Number(getComputedStyle(document.documentElement).zoom) || 1) + ";left:${x}px;top:${y}px;width:${w}px;height:${h}px"; document.documentElement.append(mark); })()`,
      );
      const top = Math.max(0, Math.min(y - 90, (mode.keyboard ? TALL_KEYBOARD : TALL) - 260));
      await shot(entry.picture, { x: 0, y: top, width: mode.width, height: Math.min(h + 180, 420), scale: 1 }).catch(
        () => {},
      );
      await chrome.run(`document.getElementById("audit-mark")?.remove()`);
    }
  };
  const look = async (place: string) => {
    const made = await chrome.run(call(madeOf));
    if (known.has(made)) return false;
    known.add(made);
    states++;
    for (const mode of modes) {
      if (
        mode.keyboard &&
        !(await chrome.run(
          `!!document.querySelector("textarea, input:not([type=checkbox], [type=radio], [type=range], [type=file])")`,
        ))
      )
        continue;
      if (mode !== first || modes.length > 1) await wear(mode);
      let at = await chrome.run(call(scrollOn, true));
      await wait(40); // what was far from the screen is laid out in the next frame
      for (let step = 0; step < 14; step++) {
        if (out && mode === first)
          await shot(
            `p-${scenario}-${String(++pictures).padStart(4, "0")}-${place
              .replace(/[^\w:.▸ -]/g, "")
              .replace(/[ :▸/]+/g, "_")
              .slice(0, 90)}-${step}.png`,
          );
        await note(place, mode, await chrome.run(call(measurePhone, at.foot)));
        if (at.foot || mode.keyboard) break;
        at = await chrome.run(call(scrollOn, false));
        if (!at.moved) break;
        await wait(40);
      }
    }
    if (modes.length > 1) await wear(first);
    return true;
  };
  const STAY = /sair|sign out|desligar|reiniciar|restart|apagar tudo|recarregar/i; // leaves the app, or the fixture
  /** The first thing on view whose words match: "settings:account > Editar" opens the page and presses it. */
  const find = async (words: string) => {
    for (const until = Date.now() + PATIENCE; Date.now() < until;) {
      const all = (await chrome.run(call(pressables))) as Target[];
      const one = all.find((each) => new RegExp(words, "i").test(each.name));
      if (one) return one;
      await wait(100); // what the page asked the gateway for is still on its way
    }
  };
  const visit = async (place: string, query: string, trail: (Target | string)[] = []) => {
    if (states - before >= max) return;
    const missing = (step: Target | string) => {
      say(`  ${place}: nothing to press for ${typeof step === "string" ? step : step.name}`);
      return false;
    };
    const arrive = async () => {
      await open(query);
      for (const step of trail) {
        const target = typeof step === "string" ? await find(step) : step;
        let done = false;
        if (!target) return missing(step);
        // A list still on its way from the gateway has nothing to press yet, and a slow computer takes seconds.
        for (const until = Date.now() + (typeof step === "string" ? PATIENCE : 4000); !done;) {
          done = await chrome.run(call(press, target)).catch(() => false);
          if (done || Date.now() > until) break;
          await wait(150);
        }
        if (!done) return missing(step);
        await wait(420);
      }
      return true;
    };
    if (!(await arrive())) return;
    let fresh = false;
    try {
      fresh = await look(place);
    } catch (error) {
      say(`  ${place}: ${String(error).slice(0, 160)}`);
      return;
    }
    const deep = trail.filter((step) => typeof step !== "string").length;
    if (deep >= depth || (!fresh && deep)) return;
    if (!(await arrive())) return;
    for (const target of (await chrome.run(call(pressables))) as Target[]) {
      const words = target.name.replace(/\d+/g, "#").slice(0, 14);
      const key = `${place.split(" ")[0]!.split(":")[0]}|${target.kind}|${target.kind.length < 24 ? target.name : words}`;
      if (pressed.has(key) || STAY.test(target.name)) continue;
      pressed.add(key);
      await visit(`${place} ▸ ${target.name.replace(/\s+/g, " ").slice(0, 28) || "·"}`, query, [...trail, target]);
    }
  };
  await chrome.page("Storage.clearDataForOrigin", { origin: fixture.url, storageTypes: "all" });
  if (signIn) {
    await open("");
    // Through the form, as a person: the session is tied to a key the page makes.
    for (const [kind, words] of [
      ["email", signIn.email],
      ["password", signIn.password],
    ]) {
      await chrome.run(`document.querySelector("input[type=${kind}]").focus()`);
      await chrome.page("Input.insertText", { text: words });
    }
    await chrome.run(`document.querySelector("input[type=password]").form.requestSubmit()`);
    const outside = () => chrome.run(`!!document.querySelector("input[type=password]")`).catch(() => true);
    for (const until = Date.now() + PATIENCE; (await outside()) && Date.now() < until;) await wait(200);
    await wait(600);
    if (await outside()) throw new Error(`${signIn.email} didn't get in`);
    await settle((route, body) =>
      chrome.run(
        `fetch(${JSON.stringify(route)}, { method: "PUT", headers: { "content-type": "application/json" }, body: ${JSON.stringify(JSON.stringify(body))} }).then((answer) => answer.status)`,
      ),
    );
  }
  for (const asked of pages) {
    const started = (before = states);
    const [page, ...steps] = asked.split(" > ") as [string, ...string[]];
    if (page === "invite" && invite) await visit(asked, invite.slice(invite.indexOf("/", 8) + 1), steps);
    else if (page.startsWith("settings:")) await visit(asked, `?page=settings&section=${page.slice(9)}`, steps);
    else if (page === "list") await visit(asked, "", steps);
    else if (page === "week") await visit(asked, "?page=routines&week=1", steps);
    else if (page === "bot" || page === "memory") {
      await open("?page=home");
      const project = (await chrome.run("[...window.auditThreads.values()][0]")) as string | null;
      if (!project) continue;
      const slug = project.replace(/^project-/, "");
      await visit(asked, page === "bot" ? `?bot=${slug}` : `?page=memory&bot=${slug}`, steps);
    } else if (page === "threads" || page.startsWith("thread:")) {
      await open("?page=chats");
      const threads = (await chrome.run("[...window.auditThreads]")) as [string, string][];
      for (const [id, project] of threads.slice(0, 60))
        if (page === "threads" || id === page.slice(7))
          await visit(
            `thread ${id}${steps.map((one) => ` > ${one}`).join("")}`,
            `?bot=${project.replace(/^project-/, "")}&thread=${id}`,
            steps,
          );
    } else if (page === "rooms") {
      await open("?page=home");
      // The list may still be on its way; a scenario with no rooms has none to wait for.
      for (const until = Date.now() + 4000; !(await chrome.run("window.auditRooms.size")) && Date.now() < until;)
        await wait(100);
      for (const id of (await chrome.run("[...window.auditRooms]")) as string[])
        await visit(`room ${id}${steps.map((one) => ` > ${one}`).join("")}`, `?room=${id}`, steps);
    } else await visit(asked, page.startsWith("?") ? page : `?page=${page}`, steps);
    if (states > started) say(`  ${scenario} ${asked}: ${states - started} screens`);
  }
  await chrome.page("Page.removeScriptToEvaluateOnNewDocument", script);
  return { found: [...found.values()], states };
}

export const describe = (one: Found) =>
  `${one.kind.padEnd(12)} ${one.scenario} ${one.place} [${one.modes.join(" ")}]\n      ${one.what}\n      "${one.text}" ${one.detail}`;

/** A scenario's fixture, with what `fixture.mts` adds after it starts, and who is looking. */
export async function openScenario(repo: string, name: string) {
  const load = (file: string) => import(pathToFileURL(path.join(repo, "scripts", file)).href);
  const [scenario, who = "owner"] = name.split(":") as [string, string?];
  const { createFixture } = await load("fixture.mts");
  const fixture: Fixture = await createFixture({ scenario });
  try {
    if (scenario === "room-discussions")
      await (await load("fixture-room-discussions.mts")).seedRoomDiscussions(fixture);
    if (scenario === "rooms" && who === "folder") await (await load("fixture-room-folder.mts")).seedRoomFolder(fixture);
    if (scenario === "showcase") await (await load("fixture-showcase.mts")).seedShowcaseRoom(fixture);
    if (scenario === "routine-triggers")
      await (await load("fixture-routine-triggers.mts")).seedRoutineTriggers(fixture);
    if (scenario === "reserve") {
      // A plan near its end, and a conversation that already went on with the reserve.
      const model = { instanceId: "codex", model: "gpt-5" };
      await fixture.request("/api/reserve", "PUT", {
        on: true,
        plans: { claudeAgent: { model, acceptsCompany: "OpenAI" } },
      });
      await fetch(`http://127.0.0.1:${fixture.t3Port}/fixture/reserve`, { method: "POST", body: '{"claude":92}' });
      const { body: bots } = await fixture.request("/api/bots");
      const members = (bots.bots ?? bots).slice(0, 5).map((bot: Json) => bot.slug);
      const { body: made } = await fixture.request("/api/rooms", "POST", {
        name: "familia-planejamento-4205",
        members,
      });
      const moved = async () => (await fixture.request("/api/reserve")).body.threads["reserve-trip"]?.on;
      for (const until = Date.now() + PATIENCE; !(await moved()) && Date.now() < until; await wait(200))
        await fixture.request("/api/reserve/threads/reserve-trip/ready", "POST");
      for (const { threadId } of made.room?.members ?? [])
        if (threadId) await fixture.request(`/api/reserve/threads/${threadId}/ready`, "POST");
    }
    if (scenario !== "people") return { fixture };
    const { PEOPLE, seedPeople } = await load("fixture-people.mts");
    const { inviteLink } = await seedPeople(fixture);
    return { fixture, invite: inviteLink as string, ...(who in PEOPLE ? { signIn: PEOPLE[who] } : {}) };
  } catch (error) {
    await fixture.close();
    throw error;
  }
}

const flag = (name: string, fallback: string) => {
  const at = process.argv.indexOf(`--${name}`);
  return at < 0 ? fallback : process.argv[at + 1]!;
};

async function main() {
  const out = flag("out", "");
  if (out) await mkdir(out, { recursive: true });
  const repo = path.resolve(flag("repo", path.join(import.meta.dirname, "..")));
  const { version } = JSON.parse(await readFile(path.join(repo, "package.json"), "utf8"));
  const modes = flag("modes", "")
    .split(",")
    .filter(Boolean)
    .map((one): Mode => {
      const [width, ...rest] = one.split(":");
      const text = rest.includes("largest") ? "largest" : rest.includes("browser") ? "browser" : "normal";
      return { width: Number(width), text, keyboard: rest.includes("keyboard") };
    });
  const only = flag("only", "").split(",").filter(Boolean);
  const chrome = await openChrome();
  const all: Found[] = [];
  let states = 0;
  let open: Fixture | undefined;
  for (const signal of ["SIGINT", "SIGTERM"] as const)
    process.once(signal, async () => {
      await Promise.allSettled([chrome.close(), open?.close()]);
      process.exit(130);
    });
  try {
    for (const scenario of flag("scenarios", Object.keys(SCENARIOS).join(",")).split(",")) {
      const { fixture, ...door } = await openScenario(repo, scenario);
      open = fixture;
      try {
        const said = await auditPhone({
          chrome,
          fixture,
          scenario,
          pages: flag("pages", (SCENARIOS[scenario] ?? PAGES).join(",")).split(","),
          ...(modes.length ? { modes } : {}),
          theme: flag("theme", "light"),
          locale: flag("locale", "pt-BR"),
          depth: Number(flag("press", "1")),
          max: Number(flag("max", "Infinity")),
          version,
          ...door,
          out,
          ...(only.length ? { only } : {}),
          say: (line) => console.error(line),
        });
        states += said.states;
        for (const one of said.found) {
          if (all.some((old) => old.kind === one.kind && old.what === one.what)) continue;
          all.push(one);
          if (!allowed(one)) console.log(describe(one));
        }
      } catch (error) {
        console.error(`${scenario}: ${error instanceof Error ? error.stack : error}`);
      } finally {
        await fixture.close();
      }
      if (out) await writeFile(path.join(out, "report.json"), JSON.stringify(all, null, 1));
    }
  } finally {
    await chrome.close();
  }
  const left = all.filter((one) => !allowed(one));
  const count = new Map<string, number>();
  for (const { kind } of left) count.set(kind, (count.get(kind) ?? 0) + 1);
  const kinds = [...count].map(([kind, many]) => `${kind} ${many}`);
  console.log(`${states} screens, ${left.length} findings (${kinds.join(", ")}), ${all.length - left.length} allowed`);
  process.exitCode = left.length ? 1 : 0;
}
if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) await main();
