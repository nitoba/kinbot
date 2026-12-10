// The Work board's model (delivery 7): which column each kind of item lands in, what a card says only when the data
// said it, the time range, and paging. Pure functions, no DOM.
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  boardKind,
  buildBoard,
  columnOf,
  DONE_PAGE,
  OLDER_PAGE,
  olderParents,
  ageText,
  durationText,
  dayLabel,
  doneDays,
  elapsedText,
  pageDone,
  parseProgress,
  rangeStart,
  roomNames,
  rowFacts,
  type BoardKind,
  type RowFacts,
} from "../src/lib/kinbot/workBoard.ts";
import { FAILED_WINDOW, needsItems } from "../src/lib/kinbot/needsYou.ts";
import type { Bot, Machine } from "../src/lib/types.ts";
import type { WorkRow } from "../src/lib/workOverview.ts";

// Noon local time, so "today" has hours on both sides of it in any time zone.
const NOW = new Date(2026, 0, 10, 12, 0, 0).getTime();
const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const ago = (ms: number) => new Date(NOW - ms).toISOString();

const bot = (slug: string) => ({ slug, name: slug, projectId: `p-${slug}`, mainThreadId: `${slug}-main` }) as Bot;
const atlas = bot("atlas");
const facts = (kind: BoardKind, over: Partial<RowFacts> = {}): RowFacts => ({
  kind,
  model: null,
  branch: null,
  progress: null,
  machine: null,
  room: null,
  startedAt: null,
  error: null,
  ...over,
});
const base = (id: string, kind: BoardKind, over: Partial<RowFacts> = {}) => ({
  id,
  title: id,
  bot: atlas,
  inApp: true,
  facts: facts(kind, over),
});
const needs = (id: string, kind: BoardKind = "chat", requestKind: "approval" | "question" = "approval"): WorkRow => ({
  ...base(id, kind),
  group: "needs",
  status: "Needs you",
  request: { kind: "inline", id: `req-${id}` },
  at: ago(2 * MIN),
  requestKind,
});
const working = (id: string, kind: BoardKind, over: Partial<RowFacts> = {}): WorkRow => ({
  ...base(id, kind, over),
  group: "working",
  status: "Working",
  at: ago(41_000),
});
const done = (
  id: string,
  kind: BoardKind,
  status: "Completed" | "Failed" | "Cancelled" = "Completed",
  at = ago(HOUR),
  over: Partial<RowFacts> = {},
  archived = false,
): WorkRow => ({ ...base(id, kind, over), group: "done", status, at, archived });
const board = (rows: WorkRow[], range: "today" | "week" | "month" = "today", machines: Machine[] = []) =>
  buildBoard({ rows, machines, now: NOW, range });
/** The row, ended longer ago than the Needs you page keeps a failure. */
const aged = (row: WorkRow) => ({ ...row, at: ago(FAILED_WINDOW + HOUR) }) as WorkRow;
const rowIn = (group: string, kind: BoardKind, status: string) =>
  ({ ...base("x", kind), group, status, at: ago(MIN), requestKind: "approval" }) as WorkRow;
const lineage = (relationshipToParent: string | null) => ({
  parentThreadId: null,
  rootThreadId: "t",
  relationshipToParent,
});
const ids = (cards: { id: string }[]) => cards.map((card) => card.id);

test("each kind of work lands in its column: live work in Working, ended work in Done, a request in Needs you", () => {
  const kinds: BoardKind[] = ["subagent", "worktree", "delegated", "routine", "room"];
  const rows = kinds.flatMap((kind) => [working(`w-${kind}`, kind), done(`d-${kind}`, kind), needs(`n-${kind}`, kind)]);
  const result = board(rows);
  assert.deepEqual(ids(result.working).toSorted(), kinds.map((kind) => `w-${kind}`).toSorted());
  assert.deepEqual(ids(result.done).toSorted(), kinds.map((kind) => `d-${kind}`).toSorted());
  assert.deepEqual(ids(result.needs).toSorted(), kinds.map((kind) => `n-${kind}`).toSorted());
});

test("the bot's own conversation is not work it opened: running or finished, it is on no column", () => {
  const result = board([
    working("chat-run", "chat"),
    done("chat-done", "chat"),
    done("chat-stopped", "chat", "Cancelled"),
  ]);
  assert.deepEqual(
    [result.needs, result.working, result.done].map((cards) => cards.length),
    [0, 0, 0],
  );
  assert.equal(columnOf(working("chat-run", "chat"), NOW), null);
});

test("a request is Needs you whatever opened it, and keeps its kind: an approval and a question", () => {
  const result = board([needs("a", "subagent", "approval"), needs("q", "chat", "question")]);
  assert.deepEqual(result.needs.map((card) => [card.id, card.ask]).toSorted(), [
    ["a", "approval"],
    ["q", "question"],
  ]);
});

test("a recent failure of any kind is Needs you, as on the Needs you page; an old or archived one is a red card in Done", () => {
  const rows = [
    done("chat-failed", "chat", "Failed", ago(HOUR)),
    done("room-failed", "room", "Failed", ago(HOUR)),
    done("routine-failed", "routine", "Failed", ago(HOUR)),
    done("agent-failed", "subagent", "Failed", ago(HOUR)),
    done("old-chat-failed", "chat", "Failed", ago(FAILED_WINDOW + HOUR)), // older than the Needs you page keeps
    done("old-routine-failed", "routine", "Failed", ago(FAILED_WINDOW + HOUR)),
    done("put-away", "chat", "Failed", ago(HOUR), {}, true), // archived on purpose
  ];
  const result = board(rows, "month");
  assert.deepEqual(
    ids(result.needs),
    needsItems(rows, NOW).map((item) => item.id),
    "the column is the page's list, in its order",
  );
  assert.deepEqual(ids(result.needs).toSorted(), ["agent-failed", "chat-failed", "room-failed", "routine-failed"]);
  assert.ok(result.needs.every((card) => card.ask === "failed"));
  assert.deepEqual(
    ids(result.done).toSorted(),
    ["old-chat-failed", "old-routine-failed", "put-away"],
    "no failure is on both columns",
  );
  assert.ok(result.done.every((card) => card.outcome === "failed"));
});

test("a column's rule is one table: working → needs → working, working → done, and a failure waits while the page lists it", () => {
  const table: [WorkRow, ReturnType<typeof columnOf>][] = [
    [rowIn("working", "subagent", "Working"), "working"],
    [rowIn("needs", "subagent", "Needs you"), "needs"],
    [rowIn("done", "subagent", "Completed"), "done"],
    [rowIn("done", "subagent", "Cancelled"), "done"],
    [rowIn("done", "subagent", "Failed"), "needs"],
    [aged(rowIn("done", "subagent", "Failed")), "done"],
    [rowIn("done", "chat", "Failed"), "needs"],
    [aged(rowIn("done", "chat", "Failed")), "done"],
    [rowIn("done", "chat", "Completed"), null],
  ];
  for (const [input, column] of table)
    assert.equal(columnOf(input, NOW), column, `${input.group} ${input.status} ${input.facts?.kind} ${input.at}`);
});

test("the time range bounds Done by when it finished; what is live is never hidden by it", () => {
  const rows = [
    done("minutes-ago", "subagent", "Completed", ago(5 * MIN)),
    done("yesterday", "subagent", "Completed", ago(DAY)),
    done("last-week", "subagent", "Completed", ago(5 * DAY)),
    done("last-month", "subagent", "Completed", ago(20 * DAY)),
    done("ancient", "subagent", "Completed", ago(45 * DAY)),
    { ...working("still-going", "subagent"), at: ago(3 * DAY) },
    { ...needs("waiting-since-friday", "chat"), at: ago(3 * DAY) },
  ];
  const at = (range: "today" | "week" | "month") => board(rows, range);
  assert.deepEqual(ids(at("today").done), ["minutes-ago"]);
  assert.deepEqual(ids(at("week").done), ["minutes-ago", "yesterday", "last-week"]);
  assert.deepEqual(ids(at("month").done), ["minutes-ago", "yesterday", "last-week", "last-month"]);
  for (const range of ["today", "week", "month"] as const) {
    assert.deepEqual(ids(at(range).working), ["still-going"]);
    assert.deepEqual(ids(at(range).needs), ["waiting-since-friday"]);
  }
  assert.equal(
    rangeStart("today", NOW),
    new Date(2026, 0, 10).getTime(),
    "today starts at midnight of this machine's day",
  );
  assert.equal(rangeStart("week", NOW), NOW - 7 * DAY);
});

test("7 and 30 days load the parents of older subagent work, newest first and a page at a time; the last day's are already followed", () => {
  const children = [
    { parent: "recent", at: ago(2 * HOUR) }, // followed by the overview already
    { parent: "recent", at: ago(3 * DAY) },
    { parent: "three-days", at: ago(3 * DAY) },
    { parent: "three-days", at: ago(4 * DAY) },
    { parent: "twenty-days", at: ago(20 * DAY) },
    { parent: "ancient", at: ago(45 * DAY) },
  ];
  assert.deepEqual(olderParents(children, "today", NOW, OLDER_PAGE), { ids: [], left: 0 });
  assert.deepEqual(olderParents(children, "week", NOW, OLDER_PAGE), { ids: ["three-days"], left: 0 });
  assert.deepEqual(olderParents(children, "month", NOW, OLDER_PAGE), { ids: ["three-days", "twenty-days"], left: 0 });
  assert.deepEqual(olderParents(children, "month", NOW, 1), { ids: ["three-days"], left: 1 }, "bounded, and says so");

  const busy = Array.from({ length: OLDER_PAGE + 5 }, (_, index) => ({
    parent: `p${index}`,
    at: ago((2 + index / 10) * DAY),
  }));
  const first = olderParents(busy, "month", NOW, OLDER_PAGE);
  assert.equal(first.ids.length, OLDER_PAGE);
  assert.equal(first.left, 5);
  assert.deepEqual(olderParents(busy, "month", NOW, 2 * OLDER_PAGE).ids.length, OLDER_PAGE + 5);
});

test("Done pages inside the chosen range: a page at first, then a page more, with the count left", () => {
  const rows = Array.from({ length: DONE_PAGE * 2 + 3 }, (_, index) =>
    done(`d${String(index).padStart(2, "0")}`, "subagent", "Completed", ago((index + 1) * MIN)),
  );
  const { done: all } = board(rows);
  assert.equal(all.length, DONE_PAGE * 2 + 3);
  const first = pageDone(all, 1);
  assert.deepEqual([first.shown.length, first.remaining, first.more], [DONE_PAGE, DONE_PAGE + 3, DONE_PAGE]);
  assert.equal(first.shown[0].id, "d00", "newest first");
  const second = pageDone(all, 2);
  assert.deepEqual([second.shown.length, second.remaining, second.more], [DONE_PAGE * 2, 3, 3]);
  const third = pageDone(all, 3);
  assert.deepEqual([third.shown.length, third.remaining, third.more], [DONE_PAGE * 2 + 3, 0, 0]);
  assert.deepEqual(pageDone([], 1), { shown: [], remaining: 0, more: 0 });
});

test("progress is only what the item said: its own words, a bar only from a count, nothing for an item that said nothing", () => {
  assert.deepEqual(parseProgress("6 of ~10 routes"), { text: "6 of ~10 routes", fraction: 0.6 });
  assert.deepEqual(parseProgress("Running 64 of 112 tests"), { text: "Running 64 of 112 tests", fraction: 64 / 112 });
  assert.deepEqual(parseProgress("Reading paper 7/12"), { text: "Reading paper 7/12", fraction: 7 / 12 });
  assert.deepEqual(
    parseProgress("Reading the benchmark"),
    { text: "Reading the benchmark", fraction: null },
    "words without a count: no bar",
  );
  assert.equal(parseProgress("15 of 10 files")?.fraction, null, "a count past its total is not a count");
  for (const date of [
    "Due on 5/12",
    "05/12 meeting",
    "Pronto dia 5 de 12",
    "10 de 2026",
    "5/12/2026",
    "5/12",
    "v1.2 of 3",
  ])
    assert.equal(parseProgress(date)?.fraction, null, `${date} is no count`);
  assert.equal(parseProgress("6/10 páginas")?.fraction, 0.6, "a small count with its noun still is");
  assert.equal(parseProgress("0 of 0")?.fraction, null, "no total, no bar");
  assert.equal(parseProgress("  \n "), null);
  assert.equal(parseProgress(null), null);
  const result = board([working("quiet", "worktree"), working("counted", "subagent", { progress: "3 of 4 files" })]);
  const byId = Object.fromEntries(result.working.map((card) => [card.id, card]));
  assert.equal(byId.quiet.progress, null, "a worktree thread reports no progress, so none is shown");
  assert.equal(byId.counted.progress?.fraction, 0.75);
});

test("a card says what its data says: the kind and the conversation or branch it belongs to (never the model), the room, how long it took and why it failed", () => {
  const result = board(
    [
      working("sub", "subagent", { model: "GPT-5 mini", parent: "Production server" }),
      working("tree", "worktree", { branch: "feat/iron-session", model: "Claude Sonnet" }),
      working("far", "delegated", { model: "Claude Sonnet" }),
      done("room", "room", "Completed", ago(HOUR), { room: "#infra", startedAt: ago(HOUR + 17 * MIN) }),
      // Older than the Needs you page keeps, so they are Done.
      done("routine", "routine", "Failed", ago(FAILED_WINDOW + HOUR), { error: "disk full" }),
      done("routine-no-reason", "routine", "Failed", ago(FAILED_WINDOW + 2 * HOUR)),
      done("stopped", "subagent", "Cancelled", ago(3 * HOUR)),
      done("no-start", "subagent", "Completed", ago(4 * HOUR)),
    ],
    "month",
  );
  const meta = Object.fromEntries([...result.working, ...result.done].map((card) => [card.id, card.meta]));
  assert.deepEqual(meta, {
    // Plain words: a helper, a project copy, another bot's request (not subagent, worktree, delegated)
    sub: "helper · Production server",
    tree: "project copy · feat/iron-session",
    far: "another bot's request",
    room: "#infra · 17 min",
    routine: "routine failed · disk full",
    "routine-no-reason": "routine failed",
    stopped: "helper · Stopped",
    "no-start": "helper",
  });
});

test("a card that needs you is titled by its request when its thread says it, else by the kind of ask; it names where it was asked", () => {
  const row = { ...needs("n", "chat", "question"), title: "Login refactor" };
  const plain = buildBoard({ rows: [row], machines: [], now: NOW, range: "today" }).needs[0];
  assert.deepEqual([plain.title, plain.meta, plain.ask], ["Has a question", "Login refactor", "question"]);
  const titled = buildBoard({
    rows: [row],
    machines: [],
    now: NOW,
    range: "today",
    requestInfo: () => ({ title: "Pick a session library", detail: "" }),
  }).needs[0];
  assert.equal(titled.title, "Pick a session library");
});

test("a machine chip names where it runs, and says so when that machine is offline", () => {
  const machine = (status: Machine["status"]) =>
    ({ environmentId: "mac", label: "mac-studio", local: false, status, lastSeenAt: ago(12 * MIN) }) as Machine;
  const row = working("far", "delegated", { machine: { id: "mac", label: "mac-studio" } });
  const online = board([row], "today", [machine("online")]).working[0].machine;
  assert.deepEqual(online, { label: "mac-studio", offline: false, lastSeenAt: ago(12 * MIN) });
  assert.equal(board([row], "today", [machine("asleep")]).working[0].machine?.offline, true);
  assert.equal(board([row], "today", [machine("unreachable")]).working[0].machine?.offline, true);
  assert.equal(
    board([row]).working[0].machine?.offline,
    false,
    "a machine the list doesn't know is not called offline",
  );
  assert.equal(board([working("here", "subagent")]).working[0].machine, null);
});

test("what a row is comes from its shell and subagent record: routine, delegate, worktree, subagent, room, else the bot's chat", () => {
  const shell = (over: Record<string, unknown> = {}) =>
    ({ lineage: lineage(null), modelSelection: { instanceId: "i", model: "m" }, ...over }) as never;
  const from = (over: Record<string, unknown>) => input(over) as never;
  const input = (over: Record<string, unknown>): Record<string, unknown> => ({
    shell: shell(),
    agent: undefined,
    routine: false,
    room: null,
    ...over,
  });
  assert.equal(
    boardKind(from({ routine: true, shell: shell({ worktreePath: "/w" }) })),
    "routine",
    "a routine run wins",
  );
  assert.equal(
    boardKind(from({ shell: shell({ delegatedFrom: { environmentId: "e", threadId: "p" }, worktreePath: "/w" }) })),
    "delegated",
  );
  assert.equal(boardKind(from({ shell: shell({ environmentId: "far" }) })), "delegated");
  assert.equal(
    boardKind(
      from({
        shell: undefined,
        agent: { status: "running", startedAt: null, remoteChild: { threadId: "t", environmentId: "far" } },
      }),
    ),
    "delegated",
  );
  assert.equal(boardKind(from({ shell: shell({ worktreePath: "/w", lineage: lineage("subagent") }) })), "worktree");
  assert.equal(boardKind(from({ shell: shell({ lineage: lineage("subagent") }) })), "subagent");
  assert.equal(boardKind(from({ agent: { status: "running", startedAt: null } })), "subagent");
  assert.equal(boardKind(from({ room: "#infra" })), "room");
  assert.equal(boardKind(from({})), "chat");

  const named = rowFacts({
    shell: shell({
      worktreePath: "/home/me/.t3/worktrees/app/feat-login/",
      branch: null,
      lastError: "disk full\nmore",
      latestRunStartedAt: "2026-01-10T11:00:00.000Z",
    }),
    agent: {
      status: "running",
      startedAt: null,
      model: "gpt-5-mini",
      providerInstanceId: "openai",
      progress: "6 of ~10 routes\nmore",
    },
    routine: false,
    room: null,
    modelName: ({ instanceId, model }) => `${instanceId}:${model}`,
    machineLabel: (id) => `label-${id}`,
  });
  assert.deepEqual(named, {
    kind: "worktree",
    model: "openai:gpt-5-mini",
    branch: "feat-login",
    progress: "6 of ~10 routes",
    machine: null,
    room: null,
    startedAt: "2026-01-10T11:00:00.000Z",
    error: "disk full",
  });
  const far = rowFacts({
    ...input({ shell: shell({ environmentId: "mac", branch: "main" }) }),
    modelName: () => "M",
    machineLabel: (id) => `label-${id}`,
  } as never);
  assert.deepEqual(far.machine, { id: "mac", label: "label-mac" });
  assert.equal(far.branch, null, "a branch is only for a worktree");
});

test("room threads are found by their room's name, discussions included, and a member who left is not", () => {
  const names = roomNames([
    {
      name: "infra",
      members: [{ threadId: "t1" }, { threadId: "gone", removed: true }, { threadId: null }],
      discussions: [{ members: [{ threadId: "t2" }, { threadId: "t1" }] }],
    },
    { name: "garden", members: [{ threadId: "t3" }] },
  ]);
  assert.deepEqual(
    [...names],
    [
      ["t1", "#infra"],
      ["t2", "#infra"],
      ["t3", "#garden"],
    ],
  );
});

test("times read like the design: ages, a running clock and how long a run took", () => {
  assert.deepEqual(
    [0, 59_000, 2 * MIN, HOUR, 3 * HOUR, 2 * DAY].map((ms) => ageText(ago(ms), NOW)),
    ["just now", "just now", "2 min", "1 h", "3 h", "2 d"],
  );
  assert.deepEqual([41_000, 192_000, 3_840_000].map(elapsedText), ["41 s", "3 min", "1 h 4 min"]);
  assert.deepEqual([20_000, 17 * MIN, HOUR + 4 * MIN, 2 * HOUR].map(durationText), [
    "<1 min",
    "17 min",
    "1 h 4 min",
    "2 h",
  ]);
});

test("a failed routine is first in Needs you; once dismissed it moves to Done, still a failed card, and nothing is lost", () => {
  const failedRun = done("routine", "routine", "Failed", ago(2 * HOUR), { taskId: "task-1" });
  const rows = [needs("ask", "chat"), failedRun];
  const live = buildBoard({ rows, machines: [], now: NOW, range: "today", dismissed: {} });
  assert.deepEqual(ids(live.needs), ["routine", "ask"], "the failure comes first, then the ask");
  assert.equal(live.needs[0].taskId, "task-1", "the card knows the routine to run again");
  assert.deepEqual(ids(live.done), []);
  const dismissed = buildBoard({ rows, machines: [], now: NOW, range: "today", dismissed: { routine: failedRun.at } });
  assert.deepEqual(ids(dismissed.needs), ["ask"], "a dismissed failure is no longer waiting on anyone");
  assert.deepEqual(ids(dismissed.done), ["routine"], "it is in Done, so it is not dead-ended");
  assert.equal(dismissed.done[0].outcome, "failed");
});

test("Done goes day by day, newest first, and each day's failures come before what went well", () => {
  const at = (days: number, hour: number) => {
    const day = new Date(NOW);
    day.setDate(day.getDate() - days);
    day.setHours(hour, 0, 0, 0);
    return day.toISOString();
  };
  const result = board(
    [
      done("today-ok", "subagent", "Completed", at(0, 1)),
      done("old-failed", "subagent", "Failed", at(9, 4)),
      done("old-ok", "subagent", "Completed", at(9, 9)),
      done("older-ok", "subagent", "Completed", at(10, 9)),
      done("older-failed", "subagent", "Failed", at(10, 8)),
    ],
    "month",
  );
  assert.deepEqual(
    result.done.map((card) => card.id),
    ["today-ok", "old-failed", "old-ok", "older-failed", "older-ok"],
    "an old failure doesn't jump over today",
  );
  assert.deepEqual(
    doneDays(result.done).map(({ cards }) => cards.length),
    [1, 2, 2],
  );
  const today = doneDays(result.done)[0].day;
  assert.equal(dayLabel(today, NOW), "Today");
  assert.equal(dayLabel(new Date(today).setHours(-24), NOW), "Yesterday");
  assert.match(dayLabel(doneDays(result.done)[1].day, NOW), /^[A-Z][a-z]{2} \d+$/);
});
