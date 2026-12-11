// The Home page's view model (delivery 7). Built from the bots, their chats, what waits on the user and the
// routines, with the clock passed in: what the greeting says, which numbers are shown, and which are left out.
import assert from "node:assert/strict";
import { test } from "node:test";
import { allChatRows, type ChatShell } from "../src/lib/kinbot/allChats.ts";
import { CHAT_TAG } from "../src/lib/kinbot/chats.ts";
import {
  chatTime,
  clock,
  defaultAsker,
  greetingText,
  homeModel,
  mentionMatches,
  parseAsk,
  summaryText,
  todaysRoutines,
  untilText,
  type HomeInput,
  type WorkLike,
} from "../src/lib/kinbot/home.ts";
import type { NeedsItem } from "../src/lib/kinbot/needsYou.ts";
import { setLocale } from "../src/lib/i18n.ts";
import { instantIn } from "../src/lib/kinbot/routines.ts";
import type { Bot, ScheduledTask } from "../src/lib/types.ts";

// Wednesday 2026-01-14, 15:22 in the machine's own zone: every time below is built from it, so the zone never matters.
const NOW = new Date(2026, 0, 14, 15, 22, 0).getTime();
const todayAt = (h: number) => new Date(2026, 0, 14, h, 5).getTime();
const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const ago = (ms: number) => new Date(NOW - ms).toISOString();
const at = (hour: number, minute = 0, days = 0) => new Date(2026, 0, 14 + days, hour, minute).toISOString();
/** A time as Home and the Routines page write it. */
const clockOf = (hour: number, minute = 0) =>
  `${hour % 12 || 12}:${String(minute).padStart(2, "0")} ${hour < 12 ? "AM" : "PM"}`;
/** This machine's zone: the routines below run on it unless a test names the server's. */
const LOCAL = Intl.DateTimeFormat().resolvedOptions().timeZone;

const bot = (slug: string, name: string, extra: Partial<Bot> = {}) =>
  ({
    slug,
    name,
    projectId: `p-${slug}`,
    mainThreadId: `${slug}-main`,
    color: "green",
    shape: "sphere",
    hidden: false,
    primary: false,
    ...extra,
  }) as Bot;
const atlas = bot("atlas", "Atlas", { primary: true });
const dev = bot("dev", "Dev");
const financas = bot("financas", "Finanças");
const saude = bot("saude", "Saúde", { projectId: null, mainThreadId: null });

const thread = (id: string, projectId: string, title: string, minutes: number, extra: Partial<ChatShell> = {}) =>
  ({
    id,
    projectId,
    title,
    archivedAt: null,
    pinnedAt: null,
    updatedAt: ago(minutes * MIN),
    latestVisibleMessage: {
      id: `${id}-m`,
      role: "assistant",
      text: `last words of ${title}`,
      updatedAt: ago(minutes * MIN),
    },
    lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: id },
    tags: [CHAT_TAG],
    status: "idle",
    ...extra,
  }) as ChatShell;
const main = (b: Bot, minutes = 3000) => thread(b.mainThreadId!, b.projectId!, b.name, minutes, { tags: [] });

const need = (b: Bot, kind: NeedsItem["kind"], id = `need-${b.slug}-${kind}`): NeedsItem => ({
  id,
  bot: b,
  kind,
  thread: "Somewhere",
  at: ago(5 * MIN),
  requestId: null,
  inApp: true,
  taskId: null,
});

const task = (id: string, title: string, b: Bot, extra: Partial<ScheduledTask> = {}): ScheduledTask => ({
  id,
  title,
  prompt: "",
  enabled: true,
  schedule: { type: "fixed_time", timeOfDay: "07:30" },
  projectId: b.projectId!,
  threadId: null,
  nextRunAt: null,
  lastRunAt: null,
  lastRunStatus: null,
  ...extra,
});

/** The Work row of a routine's run, as T3 labels it. */
const run = (taskId: string, b: Bot, when: string, extra: Partial<WorkLike> = {}): WorkLike => ({
  id: `run-${taskId}-${when}`,
  bot: b,
  title: "its first message",
  group: "done",
  status: "Completed",
  at: when,
  ...extra,
  facts: { kind: "routine", progress: null, startedAt: null, taskId, ...extra.facts },
});

function input(extra: Partial<HomeInput> & { threads?: ChatShell[]; bots?: Bot[] } = {}): HomeInput {
  const bots = extra.bots ?? [atlas, dev, financas, saude];
  const threads = extra.threads ?? bots.filter((b) => b.projectId).map((b) => main(b));
  return {
    now: NOW,
    userName: "Nitoba",
    bots,
    chats: allChatRows(bots, Object.fromEntries(threads.map((t) => [t.id, t]))),
    needs: [],
    work: [],
    tasks: [],
    zone: LOCAL,
    viewerZone: LOCAL,
    ...extra,
  };
}

const busy = () => [
  main(atlas),
  main(dev),
  main(financas),
  thread("prod", "p-atlas", "Production server", 0.4, {
    pendingRuntimeRequest: { id: "r1", kind: "command" },
  } as Partial<ChatShell>),
  thread("vps", "p-atlas", "Compare VPS providers", 0.5, { status: "running", activityRunStatus: "running" }),
  thread("login", "p-dev", "Login refactor", 140, {
    pendingRuntimeRequest: { id: "r2", kind: "user_input" },
  } as Partial<ChatShell>),
  thread("tax", "p-financas", "Tax return 2027", DAY / MIN),
  thread("old", "p-dev", "Archived idea", 3000, { archivedAt: ago(DAY) }),
];

test("the greeting follows the time of day and the name the app has", () => {
  assert.equal(greetingText(todayAt(7), "Nitoba"), "Good morning, Nitoba");
  assert.equal(greetingText(todayAt(12), "Nitoba"), "Good afternoon, Nitoba");
  assert.equal(greetingText(todayAt(17), "Nitoba"), "Good afternoon, Nitoba");
  assert.equal(greetingText(todayAt(18), "Nitoba"), "Good evening, Nitoba");
  assert.equal(greetingText(todayAt(2), "Nitoba"), "Good evening, Nitoba");
  assert.equal(greetingText(todayAt(9), "  "), "Good morning", "a blank name is no name");
  assert.equal(greetingText(todayAt(9), undefined), "Good morning");
});

test("the summary says only what is true", () => {
  assert.equal(summaryText(2, 6), "2 bots are working and 6 things need you.");
  assert.equal(summaryText(1, 1), "1 bot is working and 1 thing needs you.");
  assert.equal(summaryText(0, 3), "No bot is working and 3 things need you.");
  assert.equal(summaryText(2, 0), "2 bots are working and nothing needs you.");
  assert.equal(summaryText(0, 0), "All quiet. Nothing needs you and no bot is working.");
});

test("a wait reads as minutes, hours and days", () => {
  assert.equal(untilText(38 * MIN), "38 min");
  assert.equal(untilText(20_000), "1 min");
  assert.equal(untilText(2 * HOUR), "2 h");
  assert.equal(untilText(2 * HOUR + 10 * MIN), "2 h 10 min");
  assert.equal(untilText(3 * DAY), "3 d");
});

test("with bots at work and things waiting, every block is built from the app's data", () => {
  const model = homeModel(
    input({
      threads: busy(),
      needs: [need(atlas, "approval"), need(atlas, "question"), need(dev, "question")],
      tasks: [task("inbox", "Afternoon inbox sweep", atlas, { nextRunAt: at(16, 0) })],
    }),
  );
  assert.equal(model.mode, "active");
  assert.equal(model.greeting.text, "Good afternoon, Nitoba");
  assert.equal(model.greeting.summary, "1 bot is working and 3 things need you.");
  assert.deepEqual(
    model.needs.map((item) => item.id),
    ["need-atlas-approval", "need-atlas-question", "need-dev-question"],
    "Home's Needs you panel reads the same list as the page: the first is its full card",
  );
  assert.deepEqual(
    model.working.map((entry) => [entry.bot.slug, entry.task]),
    [["atlas", "Compare VPS providers"]],
    "the bot at work says what it works on",
  );
  assert.deepEqual(model.needsCount, 3);
});

test("a bot's card says what it waits for, else what it does, else how many chats it has", () => {
  const model = homeModel(
    input({ threads: busy(), needs: [need(atlas, "question"), need(atlas, "approval"), need(dev, "question")] }),
  );
  const card = (slug: string) => model.bots.find((c) => c.bot.slug === slug)!;
  assert.deepEqual(
    [card("atlas").mood, card("atlas").line],
    ["waiting", "Wants your approval"],
    "an approval is the most urgent",
  );
  assert.deepEqual([card("dev").mood, card("dev").line, card("dev").tone], ["waiting", "Waits on your answer", "warn"]);
  assert.deepEqual([card("financas").mood, card("financas").line], ["idle", "Ready · 2 chats"]);
  assert.deepEqual(
    [card("saude").line, card("saude").ready],
    ["Getting ready…", false],
    "no project yet: no chat can start with it",
  );

  const calmer = homeModel(input({ threads: busy() }));
  assert.deepEqual(
    [calmer.bots[0]!.mood, calmer.bots[0]!.line],
    ["working", "Working · Compare VPS providers"],
    "with nothing waiting, a bot that runs says what it runs",
  );
});

test("a bot whose run failed acts out the failure its line names, not a wait", () => {
  const model = homeModel(input({ threads: busy(), needs: [need(dev, "failed")] }));
  const card = model.bots.find((c) => c.bot.slug === "dev")!;
  assert.deepEqual([card.mood, card.line, card.tone], ["failed", "A run failed", "warn"]);
  assert.deepEqual(model.crew[0], { bot: card.bot, mood: "failed" }, "it still leads the crew, with what needs you");
});

test("the bots are listed with the main bot first, then by name", () => {
  const model = homeModel(input({ bots: [financas, dev, atlas] }));
  assert.deepEqual(
    model.bots.map((c) => c.bot.slug),
    ["atlas", "dev", "financas"],
  );
});

test("Continue where you left off lists the newest chats of every bot, with what each one asks", () => {
  const model = homeModel(input({ threads: busy(), needs: [need(atlas, "approval")] }));
  assert.deepEqual(
    model.recent.map((r) => [r.title, r.bot.slug, r.line, r.tone, r.time]),
    [
      ["Production server", "atlas", "Wants your approval", "warn", "just now"],
      ["Compare VPS providers", "atlas", "last words of Compare VPS providers", "live", "just now"],
      ["Login refactor", "dev", "last words of Login refactor", "warn", clockOf(13, 2)],
      ["Tax return 2027", "financas", "last words of Tax return 2027", "muted", "Yesterday"],
    ],
  );
  assert.deepEqual(
    model.recent.map((r) => r.mood),
    ["waiting", "working", "waiting", "idle"],
  );
});

test("a chat with no message yet is not 'where you left off'", () => {
  const empty = thread("blank", "p-atlas", "New chat", 1, { latestVisibleMessage: null });
  const model = homeModel(input({ threads: [...busy(), empty] }));
  assert.ok(!model.recent.some((r) => r.title === "New chat"));
});

// Real T3: shells carry no last message, and a gateway restart moves every `updatedAt` to now.
test("Continue where you left off lists real T3 chats by their last message, not by the restart", () => {
  const real = (id: string, title: string, days: number, extra: Partial<ChatShell> = {}) =>
    thread(id, "p-atlas", title, 1, {
      latestVisibleMessage: null,
      latestUserMessageAt: ago(days * DAY),
      latestRunCompletedAt: ago(days * DAY),
      ...extra,
    });
  const threads = [
    real(atlas.mainThreadId!, "Atlas", 2, { tags: [] }),
    real("flat", "Find a flat", 3),
    real("blank", "New chat", 0, { latestUserMessageAt: null, latestRunCompletedAt: null, createdAt: ago(MIN) }),
  ];
  const previews = { flat: { text: "Three flats near the park.", at: ago(3 * DAY) } };
  const chats = allChatRows([atlas], Object.fromEntries(threads.map((t) => [t.id, t])), previews);
  const model = homeModel(input({ bots: [atlas], threads, chats }));
  assert.deepEqual(
    model.recent.map((r) => [r.title, r.line, r.time]),
    [
      ["Main", "", new Date(NOW - 2 * DAY).toLocaleDateString([], { weekday: "short" })],
      [
        "Find a flat",
        "Three flats near the park.",
        new Date(NOW - 3 * DAY).toLocaleDateString([], { weekday: "short" }),
      ],
    ],
  );
});

test("today's routines are one row each: the run still to come, else the one that ran", () => {
  const tasks = [
    task("brief", "Daily brief", atlas, { lastRunAt: at(7, 30), lastRunStatus: "completed", nextRunAt: at(7, 30, 1) }),
    task("backups", "Check backups", dev, {
      lastRunAt: at(3, 15),
      lastRunStatus: "completed",
      nextRunAt: at(3, 15, 1),
    }),
    task("sweep", "Afternoon inbox sweep", atlas, { lastRunAt: at(16, 0, -1), nextRunAt: at(16, 0) }),
    task("price", "Monitor price watch", atlas, { nextRunAt: at(18, 0) }),
    task("broken", "Weekly health", financas, { lastRunAt: at(9, 0), lastRunStatus: "failed", nextRunAt: at(9, 0, 7) }),
    task("off", "Disabled thing", atlas, { enabled: false, nextRunAt: at(17, 0) }),
    task("held", "Held back", atlas, { blockedByPolicy: "Turned off by an administrator", nextRunAt: at(17, 30) }),
    task("tomorrow", "Tomorrow only", dev, { nextRunAt: at(7, 0, 1) }),
  ];
  const work = [run("brief", atlas, at(7, 34)), run("backups", dev, at(3, 20))];
  const { title, rows } = todaysRoutines(tasks, [atlas, dev, financas], NOW, LOCAL, work);
  assert.equal(title, "Today");
  assert.deepEqual(
    rows.map((r) => [r.title, r.bot.slug, r.status, r.time, r.until]),
    [
      ["Check backups", "dev", "done", clockOf(3, 15), null],
      ["Daily brief", "atlas", "done", clockOf(7, 30), null],
      ["Weekly health", "financas", "failed", clockOf(9), null],
      ["Afternoon inbox sweep", "atlas", "next", clockOf(16), "38 min"],
      ["Monitor price watch", "atlas", "later", clockOf(18), null],
    ],
  );
});

test("the next routine is far away: it says how long, and 'all ran' names a quiet day", () => {
  const { rows } = todaysRoutines(
    [task("late", "Evening review", atlas, { nextRunAt: at(20, 0) })],
    [atlas],
    NOW,
    LOCAL,
  );
  assert.deepEqual([rows[0]!.status, rows[0]!.time], ["next", clockOf(20)]);
  const ran = todaysRoutines(
    [task("done", "Daily brief", atlas, { lastRunAt: at(7, 30), nextRunAt: at(7, 30, 1) })],
    [atlas],
    NOW,
    LOCAL,
    [run("done", atlas, at(7, 34))],
  );
  assert.equal(ran.title, "Today · all ran");
  assert.deepEqual(todaysRoutines([], [atlas], NOW, LOCAL).rows, []);
});

test("no routine today: no row is invented", () => {
  const model = homeModel(input({ threads: busy(), needs: [need(atlas, "approval")] }));
  assert.deepEqual(model.routines.rows, []);
  assert.equal(model.routines.title, "Today");
});

test("today ends at the server's next midnight, also on a day the clocks move", () => {
  const zone = "America/New_York";
  // 2026-03-08 has 23 hours in New York: 00:30 on the 9th is tomorrow, not today.
  const now = instantIn("2026-03-08T10:00", zone);
  const late = instantIn("2026-03-08T23:30", zone);
  const after = instantIn("2026-03-09T00:30", zone);
  const tasks = [
    task("late", "Late check", atlas, { nextRunAt: new Date(late).toISOString() }),
    task("after", "After midnight", atlas, { nextRunAt: new Date(after).toISOString() }),
  ];
  assert.deepEqual(
    todaysRoutines(tasks, [atlas], now, zone).rows.map((row) => [row.id, row.time]),
    [["late", "11:30 PM"]],
  );
  assert.equal(clock(instantIn("2026-03-08T03:15", zone), zone), "3:15 AM", "the hour after the jump");
});

test("with the T3 server in another zone, Home reads a routine's time and day on the server's clock", () => {
  const was = process.env.TZ;
  process.env.TZ = "America/Fortaleza";
  try {
    const server = "Asia/Tokyo";
    // 18:00 on Jan 14 in Fortaleza is 06:00 on Jan 15 in Tokyo: the server's day is the 15th.
    const now = instantIn("2026-01-15T06:00", server);
    const tasks = [
      task("brief", "Daily brief", atlas, { nextRunAt: new Date(instantIn("2026-01-15T07:30", server)).toISOString() }),
      task("night", "Night sweep", atlas, { nextRunAt: new Date(instantIn("2026-01-16T00:30", server)).toISOString() }),
      task("backup", "Check backups", dev, {
        lastRunAt: new Date(instantIn("2026-01-15T03:15", server)).toISOString(),
        nextRunAt: new Date(instantIn("2026-01-16T03:15", server)).toISOString(),
      }),
    ];
    const model = homeModel(input({ now, tasks, zone: server, viewerZone: "America/Fortaleza" }));
    assert.deepEqual(
      model.routines.rows.map((row) => [row.id, row.time]),
      [
        ["backup", "3:15 AM"],
        ["brief", "7:30 AM"],
      ],
      "7:30 server time, as the Routines page writes it; 00:30 tomorrow on the server is not today",
    );
    assert.equal(model.routines.zoneNote, "Asia/Tokyo (GMT+9)");
    const same = homeModel(input({ now, tasks, zone: server, viewerZone: server }));
    assert.equal(same.routines.zoneNote, null, "one clock is not named");
  } finally {
    // Back to the zone in force before, by name: on Windows, deleting TZ leaves Node on the last zone set.
    process.env.TZ = was ?? LOCAL;
  }
});

test("all calm: nothing waits and nothing runs, and each panel says so itself", () => {
  const model = homeModel(input({ tasks: [task("brief", "Daily brief", atlas, { nextRunAt: at(7, 30, 1) })] }));
  assert.equal(model.mode, "active");
  assert.equal(model.greeting.summary, "All quiet. Nothing needs you and no bot is working.");
  assert.deepEqual([model.needs, model.extras, model.working, model.finished], [[], [], [], []]);
  assert.deepEqual([model.needsCount, model.workingCount], [0, 0]);
});

test("a routine running on its own thread counts as its bot working, as Work shows it", () => {
  const model = homeModel(
    input({
      work: [
        { id: "run-backups", bot: dev, title: "Check backups", group: "working", at: ago(12 * MIN) },
        { id: "run-brief", bot: atlas, title: "Daily brief", group: "done", status: "Completed", at: ago(HOUR) },
      ],
    }),
  );
  assert.equal(model.mode, "active");
  assert.equal(model.workingCount, 1);
  assert.equal(model.greeting.summary, "1 bot is working and nothing needs you.");
  assert.deepEqual(
    model.working.map((entry) => [entry.bot.slug, entry.task, entry.since]),
    [["dev", "Check backups", ago(12 * MIN)]],
    "what it does and since when, from the run's own start",
  );
  const card = model.bots.find((b) => b.bot.slug === "dev")!;
  assert.deepEqual([card.mood, card.line], ["working", "Working · Check backups"]);
});

test("first time: no bot yet", () => {
  const model = homeModel(input({ bots: [], threads: [] }));
  assert.equal(model.mode, "first-time");
  assert.deepEqual([model.bots, model.recent, model.crew], [[], [], []]);
  assert.equal(model.greeting.text, "Good afternoon, Nitoba");
});

test("a hidden bot's request still needs you: Home counts what the badge and the Needs you page count", () => {
  const ghost = bot("ghost", "Ghost", { hidden: true });
  const model = homeModel(input({ needs: [need(ghost, "approval")] }));
  assert.equal(model.needsCount, 1);
  assert.equal(model.mode, "active");
  assert.equal(model.greeting.summary, "No bot is working and 1 thing needs you.");
  assert.deepEqual(
    model.needs.map((item) => item.id),
    ["need-ghost-approval"],
  );
  assert.equal(
    model.bots.find((card) => card.bot.slug === "ghost"),
    undefined,
    "the hidden bot still has no card",
  );
});

test("the crew beside the greeting puts the bots that wait first", () => {
  const model = homeModel(input({ threads: busy(), needs: [need(dev, "question")] }));
  assert.deepEqual(
    model.crew.map((c) => [c.bot.slug, c.mood]),
    [
      ["dev", "waiting"],
      ["atlas", "working"],
      ["financas", "idle"],
    ],
    "three faces at most",
  );
});

test("the composer starts with the main bot, else the first bot that can chat", () => {
  assert.equal(defaultAsker([dev, financas, atlas])!.slug, "atlas");
  assert.equal(defaultAsker([saude, financas, dev])!.slug, "dev", "a bot with no project can't be asked");
  assert.equal(defaultAsker([saude]), null);
  assert.equal(defaultAsker([]), null);
});

test("an @Bot at the start picks that bot and is taken out of the message", () => {
  const bots = [atlas, dev, financas, saude];
  assert.deepEqual(parseAsk("@Dev fix the login", bots), { bot: dev, message: "fix the login" });
  assert.deepEqual(parseAsk("  @dev   fix it ", bots), { bot: dev, message: "fix it" });
  assert.deepEqual(parseAsk("@financas how much was the tax?", bots), {
    bot: financas,
    message: "how much was the tax?",
  });
  assert.deepEqual(parseAsk("@Finanças how much?", bots), { bot: financas, message: "how much?" });
  assert.deepEqual(parseAsk("@Dev", bots), { bot: dev, message: "" });
  assert.deepEqual(parseAsk("hello @Dev", bots), { bot: null, message: "hello @Dev" }, "only at the start");
  assert.deepEqual(parseAsk("@Devious plan", bots), { bot: null, message: "@Devious plan" }, "a name is a whole word");
  assert.deepEqual(
    parseAsk("@Saúde hi", bots),
    { bot: null, message: "@Saúde hi" },
    "a bot with no project can't be asked",
  );
  assert.deepEqual(parseAsk("no mention", bots), { bot: null, message: "no mention" });
});

test("the longest name wins when one bot's name starts another's", () => {
  const devOps = bot("devops", "Dev Ops");
  assert.equal(parseAsk("@Dev Ops deploy", [dev, devOps]).bot, devOps);
  assert.equal(parseAsk("@Dev Ops deploy", [dev, devOps]).message, "deploy");
  assert.equal(parseAsk("@Dev deploy", [dev, devOps]).bot, dev);
});

test("while the name after a leading @ is being typed, the bots it could be are offered", () => {
  const bots = [atlas, dev, financas, saude];
  assert.deepEqual(
    mentionMatches("@", bots)!.map((b) => b.slug),
    ["atlas", "dev", "financas"],
  );
  assert.deepEqual(
    mentionMatches("@fi", bots)!.map((b) => b.slug),
    ["financas"],
  );
  assert.deepEqual(mentionMatches("@zzz", bots), []);
  assert.equal(mentionMatches("@Dev hello", bots), null, "past the name: no menu");
  assert.equal(mentionMatches("plain", bots), null);
});

test("what finished today: routines that ran and tasks a bot completed, never a chat and never the same run twice", () => {
  const model = homeModel(
    input({
      tasks: [
        task("brief", "Daily brief", atlas, {
          lastRunAt: at(7, 30),
          lastRunStatus: "completed",
          nextRunAt: at(7, 30, 1),
        }),
      ],
      work: [
        // the routine's own run: it is the routine's row already
        {
          id: "run-brief",
          bot: atlas,
          title: "Daily brief",
          group: "done",
          status: "Completed",
          at: at(7, 31),
          facts: { kind: "routine", progress: null, startedAt: null, taskId: "brief" },
        },
        {
          id: "sub",
          bot: dev,
          title: "Release notes",
          group: "done",
          status: "Completed",
          at: at(10, 5),
          facts: { kind: "subagent", progress: null, startedAt: null },
        },
        // a chat that finished is the person's conversation, not work
        {
          id: "chat",
          bot: dev,
          title: "Some chat",
          group: "done",
          status: "Completed",
          at: at(11, 0),
          facts: { kind: "chat", progress: null, startedAt: null },
        },
        // yesterday, and one that failed
        {
          id: "old",
          bot: dev,
          title: "Yesterday's",
          group: "done",
          status: "Completed",
          at: at(10, 0, -1),
          facts: { kind: "subagent", progress: null, startedAt: null },
        },
        {
          id: "bad",
          bot: dev,
          title: "Broke",
          group: "done",
          status: "Failed",
          at: at(12, 0),
          facts: { kind: "subagent", progress: null, startedAt: null },
        },
      ],
    }),
  );
  assert.deepEqual(
    model.finished.map((entry) => [entry.title, entry.time]),
    [
      ["Release notes", clockOf(10, 5)],
      ["Daily brief", clockOf(7, 31)],
    ],
    "the time each ended",
  );
});

test("a bot at work has a progress line only when its own record says one: nothing is invented", () => {
  const model = homeModel(
    input({
      work: [
        {
          id: "a",
          bot: atlas,
          title: "Compare providers",
          group: "working",
          at: ago(12 * MIN),
          facts: { kind: "subagent", progress: "Reading 3 of 5 pages", startedAt: null },
        },
        { id: "d", bot: dev, title: "Run tests", group: "working", at: null },
      ],
    }),
  );
  const [first, second] = model.working;
  assert.deepEqual([first!.bot.slug, first!.progress, first!.since], ["atlas", "Reading 3 of 5 pages", ago(12 * MIN)]);
  assert.deepEqual([second!.bot.slug, second!.progress, second!.since], ["dev", null, null]);
});

test("what needs you and is no chat's (a sign-in, a limit, a size, a helper bot) counts and is listed apart", () => {
  const model = homeModel(
    input({
      needs: [need(atlas, "approval")],
      budget: [
        { id: "extra:signin", bot: null, kind: "signin" },
        { id: "extra:limit:bot:financas", bot: financas, kind: "limit" },
      ],
    }),
  );
  assert.equal(model.needsCount, 3);
  assert.deepEqual(
    model.extras.map((extra) => [extra.id, extra.kind, extra.bot?.slug ?? null]),
    [
      ["extra:signin", "signin", null],
      ["extra:limit:bot:financas", "limit", "financas"],
    ],
  );
  assert.equal(model.greeting.summary, "No bot is working and 3 things need you.");
});

test("in Portuguese the words, the plurals and the clock follow the glossary (7:30, not 7h30; 24 hours)", () => {
  setLocale("pt-BR");
  try {
    assert.equal(greetingText(todayAt(7), "Nitoba"), "Bom dia, Nitoba");
    assert.equal(greetingText(todayAt(15), "Nitoba"), "Boa tarde, Nitoba");
    assert.equal(summaryText(2, 6), "2 bots estão trabalhando e 6 coisas esperam por você.");
    assert.equal(summaryText(1, 1), "1 bot está trabalhando e 1 coisa espera por você.");
    assert.equal(summaryText(0, 0), "Tudo calmo. Nada precisa de você e nenhum bot está trabalhando.");
    assert.equal(clock(instantIn("2026-03-08T07:30", "UTC"), "UTC"), "7:30");
    assert.equal(clock(instantIn("2026-03-08T15:05", "UTC"), "UTC"), "15:05");
    assert.equal(untilText(2 * HOUR + 10 * MIN), "2 h 10 min");
    assert.equal(chatTime(ago(10 * 1000), NOW), "agora");
    assert.equal(chatTime(ago(DAY), NOW), "Ontem");
    const model = homeModel(input({ threads: busy(), needs: [need(atlas, "approval")] }));
    assert.equal(model.bots.find((card) => card.bot.slug === "atlas")!.line, "Quer a sua aprovação");
    assert.equal(model.routines.title, "Hoje");
  } finally {
    setLocale("en");
  }
});

test("a routine's outcome is its run's, not T3's word that it was sent off", () => {
  const sent = (id: string) =>
    task(id, id, atlas, { lastRunAt: at(9, 0), lastRunStatus: "succeeded", nextRunAt: at(9, 0, 1) });
  const status = (work: WorkLike[], dots?: HomeInput["routineDots"]) => {
    const { rows, allRan } = todaysRoutines([sent("r")], [atlas], NOW, LOCAL, work, dots);
    return [rows[0]?.status, allRan];
  };
  assert.deepEqual(status([run("r", atlas, at(9, 4))]), ["done", true]);
  assert.deepEqual(status([run("r", atlas, at(9, 4), { status: "Failed" })]), ["failed", false]);
  assert.deepEqual(status([run("r", atlas, at(9, 4), { status: "Cancelled" })]), ["cancelled", false]);
  assert.deepEqual(status([run("r", atlas, at(9, 1), { group: "working", status: "Working" })]), ["running", false]);
  assert.deepEqual(status([run("r", atlas, at(9, 1), { group: "needs", status: "Needs you" })]), ["waiting", false]);
  assert.deepEqual(
    status([run("r", atlas, at(9, 1), { group: "needs", status: "Needs you", waitsOnBot: true })]),
    ["running", false],
    "a helper's question its own bot answers is not the person's",
  );
  assert.deepEqual(
    status([run("r", atlas, at(9, 0, -1))]),
    ["started", false],
    "yesterday's run says nothing of today's",
  );
  assert.deepEqual(status([]), ["started", false], "sent off, and nothing says how it ended");
  // A routine that answers in the bot's chat has no row of its own: the gateway's record of its runs says.
  const dot = (state: "ok" | "failed" | "missed", when = at(9, 0)) => ({ r: [{ id: "d", at: when, state }] });
  assert.deepEqual(status([], dot("ok")), ["done", true]);
  assert.deepEqual(status([], dot("failed")), ["failed", false]);
  assert.deepEqual(status([], dot("missed")), ["missed", false]);
  assert.deepEqual(status([], dot("ok", at(8, 0))), ["started", false], "an older run's record is not this run's");
});

test("a routine running now shows that, not its next time", () => {
  const { rows } = todaysRoutines(
    [task("hourly", "Hourly", atlas, { lastRunAt: at(15, 0), lastRunStatus: "succeeded", nextRunAt: at(16, 0) })],
    [atlas],
    NOW,
    LOCAL,
    [run("hourly", atlas, at(15, 0), { group: "working", status: "Working" })],
  );
  assert.deepEqual([rows[0]!.status, rows[0]!.time, rows[0]!.until], ["running", clockOf(15), null]);
});

test("finished today keeps every run: a repeating routine's, a one-shot's and a paused one's, each once", () => {
  const model = homeModel(
    input({
      tasks: [
        task("hourly", "Hourly sweep", atlas, { lastRunAt: at(14, 0), nextRunAt: at(16, 0) }),
        task("once", "Book the flight", dev, { enabled: false, lastRunAt: at(10, 0), nextRunAt: null }),
      ],
      work: [
        run("hourly", atlas, at(14, 3)),
        run("hourly", atlas, at(13, 2)),
        run("once", dev, at(10, 9)),
        run("hourly", atlas, at(12, 2), { group: "working", status: "Working", id: "still" }),
      ],
      // The gateway's record of the same runs never lists them again.
      routineDots: { hourly: [{ id: "d1", at: at(14, 0), state: "ok" }] },
    }),
  );
  assert.deepEqual(
    model.finished.map((entry) => [entry.title, entry.time]),
    [
      ["Hourly sweep", clockOf(14, 3)],
      ["Hourly sweep", clockOf(13, 2)],
      ["Book the flight", clockOf(10, 9)],
    ],
  );
  assert.equal(new Set(model.finished.map((entry) => entry.id)).size, 3);
});

test("a routine that answers in the bot's chat finishes by the gateway's record, and a run only sent off doesn't", () => {
  const chat = (id: string) =>
    task(id, id, atlas, {
      threadId: atlas.mainThreadId,
      threadMode: "continue",
      lastRunAt: at(9, 0),
      lastRunStatus: "succeeded",
    });
  const model = homeModel(
    input({
      tasks: [chat("told"), chat("silent")],
      routineDots: { told: [{ id: "d", at: at(9, 0), state: "quiet" }] },
    }),
  );
  assert.deepEqual(
    model.finished.map((entry) => entry.title),
    ["told"],
  );
});
