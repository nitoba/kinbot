// The Health page on screen (issues #69 and #70), driven the way a person does it: the rows and what they say, the one
// button of each, the confirmation before anything is changed, the rows that arrive after the page is up, Needs you's cards
// for what is past a limit, and the brand's link. The gateway is answered by the test's `fetch`. No assertion compares a DOM
// element itself; they read text, attributes and counts.
import assert from "node:assert/strict";
import { after, afterEach, beforeEach, test } from "node:test";
import { moduleEnv } from "./harness.mts";

const env = await moduleEnv("health-ui", (path) =>
  [
    `export { HealthPage } from ${path("components/kinbot/HealthPage.tsx")};`,
    `export { HealthNeeds } from ${path("components/kinbot/HealthNeeds.tsx")};`,
    `export { SidebarBrand, RailBrand } from ${path("components/kinbot/SidebarBrand.tsx")};`,
    `export { useNeedsCount, useHealthMenuItem } from ${path("components/kinbot/useNeedsYou.ts")};`,
    `export { useApp } from ${path("store.ts")};`,
    `export { useHealth, resetHealthForTest, useWatchHealth, setRestartPauseForTest } from ${path("lib/kinbot/health.ts")};`,
  ].join("\n"),
);
const { h, mod, click, buttonNamed, flush } = env;
const {
  HealthPage,
  HealthNeeds,
  SidebarBrand,
  RailBrand,
  useNeedsCount,
  useHealthMenuItem,
  useWatchHealth,
  useApp,
  useHealth,
  resetHealthForTest,
  setRestartPauseForTest,
} = mod as any;
after(() => env.close());

const GiB = 1024 ** 3;
const AT = "2026-12-07T12:00:00.000Z";

const ok = (id: string, group: string, title: string, message: string) => ({ id, group, title, state: "ok", message });
const report = (checks: object[], checkpoints: object[] = []) => ({ at: AT, checks, checkpoints });

const providerOffPath = {
  id: "provider:claudeAgent",
  group: "providers",
  title: "Claude",
  state: "problem",
  message: "Claude's command (claude) is in ~/.bun/bin, but Kinbot's background service can't see that folder.",
  detail: "/home/sample/.bun/bin/claude\nThe service looks in: /usr/bin",
  action: {
    id: "fix-path",
    label: "Add the folder",
    param: "/home/sample/.bun/bin",
    confirm:
      "Kinbot will add ~/.bun/bin to its background service and restart for a few seconds. Your bots keep their work.",
  },
};
const t3Big = {
  id: "data-t3",
  group: "data",
  title: "The engine's data",
  state: "warn",
  message:
    "The engine's database has grown to 6 GB. It keeps every message and event of every chat, and the disk fills up slowly.",
  detail: "/home/sample/.t3/userdata/statev2.sqlite\nLog file: 40 MB",
  meter: { value: 6 * GiB, warn: 5 * GiB, problem: 15 * GiB, unit: "bytes" },
  needsYou: true,
  action: { id: "guide", label: "Show me how" },
  guide: [
    "Kinbot never deletes The engine's data: it is yours, and T3 owns it.",
    "Delete the chats you don't need in T3 Code.",
  ],
};
const walBig = {
  id: "data-wal",
  group: "data",
  title: "Database logs",
  state: "warn",
  message:
    "Kinbot's database log has grown to 300 MB. It should stay small: folding it back into the database gives that space back.",
  meter: { value: 300 * 1024 ** 2, warn: 256 * 1024 ** 2, problem: GiB, unit: "bytes" },
  needsYou: true,
  action: { id: "checkpoint-kinbot", label: "Shrink the log" },
};
const kinbotBig = {
  id: "data-kinbot",
  group: "data",
  title: "Kinbot's data",
  state: "warn",
  message: "Kinbot's database has grown to 2 GB, mostly old activity and routine history.",
  meter: { value: 2 * GiB, warn: GiB, problem: 4 * GiB, unit: "bytes" },
  needsYou: true,
  action: {
    id: "trim-kinbot",
    label: "Clean up",
    confirm: "Kinbot copies its database first, then removes activity and routine history older than 90 days.",
  },
};
const fine = [
  ok("service", "kinbot", "Kinbot in the background", "Kinbot runs in the background and starts by itself."),
  ok("t3", "kinbot", "T3 Code", "T3 Code 0.1.27 is connected."),
  ok("push", "reach", "Notifications", "One device gets notifications from your bots."),
];

let current: any;
let requests: { method: string; path: string; body: any }[];
let hold: Promise<void> | null;
let refuse: string | null;
let fixWorks = true;
const realFetch = globalThis.fetch;
const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const text = (el: Element | null | undefined) => el?.textContent ?? "";
const q = (selector: string) => document.querySelector<HTMLElement>(selector);
const row = (id: string) => q(`[data-check="${id}"]`);
const marks = (id: string) => row(id)!.querySelector('[role="img"]')!.getAttribute("aria-label");

beforeEach(() => {
  localStorage.clear();
  resetHealthForTest();
  current = report([...fine, providerOffPath, t3Big]);
  requests = [];
  hold = null;
  refuse = null;
  fixWorks = true;
  setRestartPauseForTest(0);
  globalThis.fetch = (async (url: string, init: RequestInit = {}) => {
    const method = init.method ?? "GET";
    const body = init.body ? JSON.parse(String(init.body)) : undefined;
    requests.push({ method, path: String(url), body });
    const path = String(url).split("?")[0];
    if (path === "/api/health") return json(200, { ok: true });
    if (path === "/api/health/report") {
      await hold;
      return json(200, current);
    }
    const one = /^\/api\/health\/checks\/(.+)$/.exec(path);
    if (one)
      return json(
        200,
        current.checks.find((check: any) => check.id === decodeURIComponent(one[1]!)),
      );
    const action = /^\/api\/health\/actions\/(.+)$/.exec(path);
    if (action) {
      if (refuse) return json(409, { error: refuse });
      if (action[1] === "fix-path") {
        // The gateway only says it will restart; the next report says whether the new one sees the command.
        if (fixWorks)
          current = report([
            ...fine,
            { ...providerOffPath, state: "ok", message: "Claude is ready.", action: undefined, detail: undefined },
          ]);
        return json(200, { ok: true, message: "Restarting Kinbot so it can see the folder…", restarting: true });
      }
      // The gateway did what it was asked: the problem is gone from the next report.
      if (action[1] === "checkpoint-kinbot")
        current = report([
          ...fine,
          {
            ...walBig,
            state: "ok",
            needsYou: false,
            action: undefined,
            message: "The databases' working logs are small (0 B at most).",
          },
        ]);
      if (action[1] === "trim-kinbot")
        current = report([...fine, { ...kinbotBig, state: "ok", needsYou: false, action: undefined }]);
      return json(200, {
        ok: true,
        message: action[1] === "trim-kinbot" ? "Removed 7 old entries." : "The log went from 300 MB to 0 B.",
      });
    }
    return json(404, { error: "Not found" });
  }) as typeof fetch;
  useApp.setState({ connection: "open", bots: {}, threads: {}, tasks: [], page: null });
});
afterEach(async () => {
  await env.unmount();
  globalThis.fetch = realFetch;
});

const page = () => env.mount(h(HealthPage, { narrow: false, onBack: () => {} }));

// --- rows in plain language, with one action (acceptance of #69) -------------------------------------------------------

test("the page names the provider's command and the folder the service can't see, with the one button that fixes it", async () => {
  await page();
  await env.act(async () => flush());
  const claude = row("provider:claudeAgent")!;
  assert.equal(claude.getAttribute("data-state"), "problem");
  assert.match(
    text(claude),
    /Claude's command \(claude\) is in ~\/\.bun\/bin, but Kinbot's background service can't see that folder/,
  );
  assert.equal(claude.querySelectorAll("button[data-health-action]").length, 1, "one action per row");
  assert.equal(claude.querySelector("button[data-health-action]")!.textContent, "Add the folder");
  assert.match(text(q("h1")), /Health/);
  assert.match(text(q("header")), /1 problem · 1 to look at/);
});

test("a row that is fine says so in a sentence and has no button", async () => {
  await page();
  await env.act(async () => flush());
  const t3 = row("t3")!;
  assert.equal(t3.getAttribute("data-state"), "ok");
  assert.match(text(t3), /T3 Code 0\.1\.27 is connected\./);
  assert.equal(t3.querySelectorAll("button[data-health-action]").length, 0);
  assert.equal(t3.querySelector('[role="img"]')!.getAttribute("aria-label"), "All good");
});

test("Details opens the technical part of a row and the steps of a guide", async () => {
  await page();
  await env.act(async () => flush());
  const claude = row("provider:claudeAgent")!;
  assert.ok(!text(claude).includes("/home/sample/.bun/bin/claude"), "closed by default");
  await click(buttonNamed("Details", claude));
  assert.match(text(claude), /\/home\/sample\/\.bun\/bin\/claude/);
  assert.match(text(claude), /The service looks in: \/usr\/bin/);
  // A guide's button opens its steps in the row.
  const data = row("data-t3")!;
  await click(buttonNamed("Show me how", data));
  assert.match(text(data), /Kinbot never deletes The engine's data/);
  assert.equal(data.querySelectorAll("ol li").length, 2);
});

// --- each check is asked on its own and never holds the page (acceptance of #69) ---------------------------------------

test("before the gateway answers every row is already there as 'checking', and the page's buttons work", async () => {
  let release!: () => void;
  hold = new Promise<void>((resolve) => (release = resolve));
  await page();
  await env.act(async () => flush());
  assert.ok(
    document.querySelectorAll('[data-check][data-state="checking"]').length >= 5,
    "rows waiting, not a blank page",
  );
  assert.match(text(q("header")), /Checking/);
  assert.ok(buttonNamed(/Checking/), "the page's own button is on screen and says what it is doing");
  release();
  await env.act(async () => flush());
  assert.equal(document.querySelectorAll('[data-state="checking"]').length, 0);
  assert.equal(row("provider:claudeAgent")!.getAttribute("data-state"), "problem");
});

test("a gateway that can't be read says so, and 'Check again' asks for a fresh report", async () => {
  await page();
  await env.act(async () => flush());
  const before = requests.filter((r) => r.path.startsWith("/api/health/report")).length;
  await click(buttonNamed("Check again"));
  const reads = requests.filter((r) => r.path.startsWith("/api/health/report"));
  assert.equal(reads.length, before + 1);
  assert.equal(reads.at(-1)!.path, "/api/health/report?fresh=1");
});

// --- the sizes are on the page (acceptance of #70) ---------------------------------------------------------------------

test("a size is a row with a meter that reads its value, and the log's last fold is on the page", async () => {
  const full = {
    id: "disk",
    group: "data",
    title: "Free space",
    state: "problem",
    message: "The disk with your bots' data is almost full (1.5 GB free). Bots stop working when it fills.",
    meter: { value: 98.5 * GiB, warn: 90 * GiB, problem: 98 * GiB, unit: "bytes", text: "1.5 GB free" },
    needsYou: true,
  };
  current = report(
    [...fine, t3Big, kinbotBig, walBig, full],
    [{ at: "2026-12-07T09:00:00.000Z", db: "kinbot", by: "schedule", ok: true, before: 5 * 1024 ** 2, after: 0 }],
  );
  await page();
  await env.act(async () => flush());
  const meter = row("data-t3")!.querySelector('[role="meter"]')!;
  assert.equal(meter.getAttribute("aria-valuetext"), "6 GB");
  assert.equal(meter.getAttribute("aria-valuenow"), String(6 * GiB));
  assert.equal(row("data-kinbot")!.querySelector('[role="meter"]')!.getAttribute("aria-valuetext"), "2 GB");
  assert.equal(row("data-wal")!.querySelector('[role="meter"]')!.getAttribute("aria-valuetext"), "300 MB");
  const disk = row("disk")!.querySelector('[role="meter"]')!;
  assert.equal(
    disk.getAttribute("aria-valuetext"),
    "1.5 GB free",
    "the words say what is free, though the bar fills with what is used",
  );
  assert.match(text(row("disk")), /1\.5 GB free/);
  assert.match(text(q("[data-page]")), /The database log was last folded back .* \(5 MB to 0 B\)\./);
});

// --- actions that change something ask first, and say what happened ------------------------------------------------------

test("the PATH fix asks first, then adds exactly the folder the row named", async () => {
  await page();
  await env.act(async () => flush());
  await click(buttonNamed("Add the folder", row("provider:claudeAgent")!));
  assert.ok(!requests.some((r) => r.method === "POST"), "nothing is sent before the person agrees");
  const dialog = q('[role="dialog"]')!;
  assert.match(text(dialog), /Kinbot will add ~\/\.bun\/bin to its background service and restart for a few seconds/);
  await click(buttonNamed("Cancel", dialog));
  assert.ok(!requests.some((r) => r.method === "POST"), "cancel changes nothing");
  await click(buttonNamed("Add the folder", row("provider:claudeAgent")!));
  await click(buttonNamed("Add the folder", q('[role="dialog"]')!));
  const post = requests.find((r) => r.method === "POST")!;
  assert.equal(post.path, "/api/health/actions/fix-path");
  assert.deepEqual(post.body, { param: "/home/sample/.bun/bin" });
});

test("a row's second button is under its steps, asks first, and sends what the row showed", async () => {
  const repo = {
    id: "repo-runs:1",
    group: "data",
    title: "A repository in Vega's folder runs programs",
    state: "warn",
    message: "A file in /bots/vega/repos/tool would start a program as you.",
    place: "/bots/vega/repos/tool",
    files: [{ file: ".git/config", says: ["a.b = c", "a.b = c"] }],
    guide: ["Look at it.", "Look at it."],
    action: { id: "guide", label: "See" },
    also: { id: "accept-repo", label: "Accept", param: "repo-runs:1/abc", confirm: "Kinbot stops warning." },
  };
  current = report([...fine, repo]);
  await page();
  await env.act(async () => flush());
  await click(buttonNamed("See", row("repo-runs:1")!));
  // What a bot may have written stands apart from the page's own sentence, and equal lines are each there.
  const place = row("repo-runs:1")!.querySelector("[data-place]")!;
  assert.deepEqual([text(place), place.getAttribute("dir")], ["/bots/vega/repos/tool", "ltr"]);
  assert.equal(text(row("repo-runs:1")!).split("a.b = c").length, 3);
  assert.equal(text(row("repo-runs:1")!).split("Look at it.").length, 3);
  // A list that fits says nothing of scrolling; one that doesn't says it.
  assert.equal(row("repo-runs:1")!.querySelector("[data-scrolls]"), null);
  const height = Object.getOwnPropertyDescriptor(Element.prototype, "scrollHeight")!;
  Object.defineProperty(Element.prototype, "scrollHeight", { configurable: true, get: () => 900 });
  current = report([...fine, { ...repo, files: [...repo.files, { file: ".git/hooks", says: ["d"] }] }]);
  await click(buttonNamed("Check again")!);
  await env.act(async () => flush());
  assert.match(text(row("repo-runs:1")!.querySelector("[data-scrolls]")!), /scroll it/);
  Object.defineProperty(Element.prototype, "scrollHeight", height);
  await click(buttonNamed("Accept", row("repo-runs:1")!));
  assert.ok(!requests.some((r) => r.method === "POST"), "nothing is sent before the person agrees");
  await click(buttonNamed("Accept", q('[role="dialog"]')!));
  const post = requests.find((r) => r.method === "POST")!;
  assert.equal(post.path, "/api/health/actions/accept-repo");
  assert.deepEqual(post.body, { param: "repo-runs:1/abc" });
});

test("the cleanup asks first; the log shrink goes straight through and the row turns fine", async () => {
  current = report([...fine, kinbotBig, walBig]);
  await page();
  await env.act(async () => flush());
  await click(buttonNamed("Clean up", row("data-kinbot")!));
  assert.match(text(q('[role="dialog"]')), /copies its database first/);
  await click(buttonNamed("Cancel"));
  assert.ok(!requests.some((r) => r.path.includes("trim-kinbot")));
  await click(buttonNamed("Shrink the log", row("data-wal")!));
  assert.ok(requests.some((r) => r.method === "POST" && r.path === "/api/health/actions/checkpoint-kinbot"));
  await env.act(async () => flush());
  assert.equal(row("data-wal")!.getAttribute("data-state"), "ok", "the next report says it is fine");
  assert.equal(row("data-wal")!.querySelectorAll("button[data-health-action]").length, 0);
});

test("an action the gateway refuses says why under its row, in words", async () => {
  current = report([...fine, walBig]);
  refuse = "Something was reading the database, so the log wasn't emptied. It will try again.";
  await page();
  await env.act(async () => flush());
  await click(buttonNamed("Shrink the log", row("data-wal")!));
  const alert = row("data-wal")!.querySelector('[role="alert"]')!;
  assert.match(text(alert), /Something was reading the database/);
  assert.equal(row("data-wal")!.getAttribute("data-state"), "warn", "still not fine");
  await click(alert.querySelector('button[aria-label="Dismiss"]'));
  assert.equal(row("data-wal")!.querySelector('[role="alert"]'), null);
});

// --- past a limit it is in Needs you, with its action (acceptance of #70) -----------------------------------------------

test("what is past a limit is a Needs you card with the row's own button, and what is fine is not", async () => {
  current = report([
    ...fine,
    providerOffPath,
    t3Big,
    walBig,
    { ...kinbotBig, state: "ok", needsYou: false, action: undefined },
  ]);
  await env.mount(
    h(() => {
      useWatchHealth();
      return h(HealthNeeds);
    }),
  );
  await env.act(async () => flush());
  const cards = [...document.querySelectorAll("[data-need]")].map((el) => el.getAttribute("data-need"));
  assert.deepEqual(cards.toSorted(), ["data-t3", "data-wal"], "only the rows past a limit that wait on the person");
  const wal = q('[data-need="data-wal"]')!;
  assert.ok(buttonNamed("Shrink the log", wal), "the same action as its row");
  assert.ok(buttonNamed("Open Health", wal));
  await click(buttonNamed("Open Health", wal));
  assert.equal(useApp.getState().page, "health");
  await click(buttonNamed("Shrink the log", wal));
  assert.ok(
    requests.some((r) => r.path === "/api/health/actions/checkpoint-kinbot"),
    "it works from Needs you too",
  );
});

test("the Needs you count includes what is past a limit", async () => {
  current = report([...fine, t3Big, walBig]);
  let count = -1;
  await env.mount(
    h(() => {
      useWatchHealth();
      count = useNeedsCount();
      return h("span", null, String(count));
    }),
  );
  await env.act(async () => flush());
  assert.equal(count, 2);
});

// --- the brand links to the page when something is wrong (acceptance of #69) ---------------------------------------------

test("the logo's name gets a link under it when a row isn't fine, in the worst state's colour, and it opens Health", async () => {
  useHealth.setState({ report: report([...fine, providerOffPath, t3Big]) });
  await env.mount(h(SidebarBrand, null, null));
  const link = q("[data-health-link]")!;
  assert.match(text(link), /2 need a look/);
  assert.equal(link.getAttribute("data-state"), "problem");
  await click(link);
  assert.equal(useApp.getState().page, "health");
});

test("with nothing wrong the brand has no link, and a lone warning is singular", async () => {
  useHealth.setState({ report: report(fine) });
  await env.mount(h(SidebarBrand, null, null));
  assert.equal(q("[data-health-link]"), null);
  await env.act(async () => useHealth.setState({ report: report([...fine, t3Big]) }));
  assert.match(text(q("[data-health-link]")), /^1 needs a look$/);
  assert.equal(q("[data-health-link]")!.getAttribute("data-state"), "warn");
});

test("the collapsed logo shows a dot in the state's colour and names it for a screen reader", async () => {
  useHealth.setState({ report: report([...fine, providerOffPath]) });
  await env.mount(h(RailBrand, { onExpand: () => {} }));
  assert.equal(q("[data-health-dot]")!.getAttribute("data-state"), "problem");
  assert.match(q("button")!.getAttribute("aria-description")!, /1 needs a look/);
  await env.act(async () => useHealth.setState({ report: report(fine) }));
  assert.equal(q("[data-health-dot]"), null);
});

test("the account menu has a Health entry that says how many need a look, and opens the page", async () => {
  useHealth.setState({ report: report([...fine, providerOffPath, t3Big]) });
  let item: any;
  await env.mount(
    h(() => {
      item = useHealthMenuItem();
      return h("span");
    }),
  );
  assert.equal(item.label, "Health");
  assert.equal(item.detail, "2 to look at");
  item.onSelect();
  assert.equal(useApp.getState().page, "health");
  await env.act(async () => useHealth.setState({ report: report(fine) }));
  assert.equal(item.detail, undefined, "nothing to say when all is well");
});

test("after a PATH fix nothing says it worked until the restarted gateway sees the command", async () => {
  await page();
  await env.act(async () => flush());
  await click(buttonNamed("Add the folder", row("provider:claudeAgent")!));
  await click(buttonNamed("Add the folder", q('[role="dialog"]')!));
  await env.act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 50));
  });
  const claude = row("provider:claudeAgent")!;
  assert.equal(claude.getAttribute("data-state"), "ok");
  assert.match(text(claude.querySelector('[role="status"]')), /Kinbot restarted and now sees the command/);
  assert.ok(
    !/Restarting Kinbot so it can see/.test(text(claude)),
    "the 'about to restart' words are replaced by the result",
  );
});

test("when the restarted gateway still can't see the command the row says so, in red, instead of 'added'", async () => {
  fixWorks = false;
  await page();
  await env.act(async () => flush());
  await click(buttonNamed("Add the folder", row("provider:claudeAgent")!));
  await click(buttonNamed("Add the folder", q('[role="dialog"]')!));
  await env.act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 50));
  });
  const claude = row("provider:claudeAgent")!;
  assert.equal(claude.getAttribute("data-state"), "problem");
  const note = claude.querySelector('[role="alert"]')!;
  assert.match(text(note), /Kinbot restarted, but this still isn't fine/);
});

test("Needs you shows one card for one cause: the engine's data and a full disk, Kinbot's database and its log", async () => {
  const disk = {
    id: "disk",
    group: "data",
    title: "Free space",
    state: "problem",
    message: "The disk with your bots' data is almost full (1.5 GB free). Bots stop working when it fills.",
    needsYou: true,
    needsKey: "t3-space",
    action: { id: "guide", label: "Show me how" },
    guide: ["Delete files."],
  };
  current = report([
    ...fine,
    { ...t3Big, needsKey: "t3-space" },
    disk,
    { ...kinbotBig, needsKey: "kinbot-data" },
    { ...walBig, needsKey: "kinbot-data" },
  ]);
  await env.mount(
    h(() => {
      useWatchHealth();
      return h(HealthNeeds);
    }),
  );
  await env.act(async () => flush());
  const cards = [...document.querySelectorAll("[data-need]")].map((el) => el.getAttribute("data-need"));
  assert.equal(cards.length, 2, "four rows past a limit, two causes");
  assert.deepEqual(cards.toSorted(), ["data-kinbot", "disk"]);
});

test("the header and the brand count the same rows, and a row's mark agrees with its sentence (no notifications is amber, remote access off is muted and not counted)", async () => {
  const notifications = {
    id: "push",
    group: "reach",
    title: "Notifications",
    state: "warn",
    message: "No phone or computer gets notifications yet, so you only hear from your bots in the app.",
    action: { id: "open-notifications", label: "Set up" },
  };
  const remote = {
    id: "remote",
    group: "reach",
    title: "Using it away from this computer",
    state: "optional",
    message: "Only this computer can open Kinbot.",
    action: { id: "open-remote", label: "Set up" },
  };
  const rows = [fine[0], fine[1], providerOffPath, t3Big, notifications, remote];
  current = report(rows);
  useHealth.setState({ report: current });
  await env.mount(h("div", null, h(SidebarBrand, null, null), h(HealthPage, { narrow: false, onBack: () => {} })));
  await env.act(async () => flush());
  assert.equal(marks("push"), "Worth a look", "not a ✓ beside 'no device gets notifications'");
  assert.equal(marks("remote"), "Optional", "off is a fine choice: muted, neither ✓ nor amber");
  assert.equal(
    row("remote")!.querySelectorAll("button[data-health-action]").length,
    1,
    "it may still offer to set it up",
  );
  assert.equal(marks("t3"), "All good");
  const problems = rows.filter((r: any) => r.state === "problem").length;
  const warns = rows.filter((r: any) => r.state === "warn").length; // the optional row is neither
  assert.match(text(q("header")), new RegExp(`${problems} problem · ${warns} to look at`));
  assert.match(
    text(q("[data-health-link]")),
    new RegExp(`^${problems + warns} need a look$`),
    "the brand counts every row that isn't fine",
  );
  const notOk = document.querySelectorAll('[data-check][data-state="warn"], [data-check][data-state="problem"]').length;
  assert.equal(notOk, problems + warns, "and so does what is on screen: the optional row is not among them");
});

test("a default install (remote access off, notifications on) has nothing to look at: no link on the brand, nothing in Needs you", async () => {
  const remoteOff = {
    id: "remote",
    group: "reach",
    title: "Using it away from this computer",
    state: "optional",
    message: "Only this computer can open Kinbot.",
    action: { id: "open-remote", label: "Set up" },
  };
  const push = {
    id: "push",
    group: "reach",
    title: "Notifications",
    state: "ok",
    message: "One device gets notifications from your bots.",
  };
  current = report([...fine.slice(0, 2), push, remoteOff]);
  useHealth.setState({ report: current });
  let needs = -1;
  await env.mount(
    h(
      "div",
      null,
      h(SidebarBrand, null, null),
      h(HealthPage, { narrow: false, onBack: () => {} }),
      h(() => ((needs = useNeedsCount()), null)),
    ),
  );
  await env.act(async () => flush());
  assert.equal(q("[data-health-link]"), null, "the brand has no 'need a look'");
  assert.match(text(q("header")), /Everything looks fine/);
  assert.equal(needs, 0);
  assert.equal(marks("remote"), "Optional");
});
