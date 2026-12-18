// The helpers' team card, its rules without a screen (issue #220 part 1): what a record can say, the state of a helper, how helpers
// are grouped into teams, the tally, the receipt and the stop. The rules are pure, so each one is a plain assertion.
import avatar from "../../shared/avatar-config.json" with { type: "json" };
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  BATCH_GAP_MS,
  SILENT_MS,
  clock,
  faceOf,
  helperElapsed,
  helperLine,
  helperState,
  joinsTeam,
  mergeRecord,
  readHelper,
  receiptOf,
  segmentOf,
  splitTeams,
  stopAll,
  stopTargets,
  teamPhase,
  teamStats,
  teamTitle,
  teamTone,
  tierOf,
  type HelperKind,
  type HelperRecord,
  type HelperState,
} from "../src/lib/kinbot/helpers.ts";
import { lightPaths, lightFrames, TAIL, LIGHT_TIMING } from "../src/lib/kinbot/helperLight.ts";

const T0 = Date.parse("2026-12-09T10:00:00Z");
const iso = (seconds: number) => new Date(T0 + seconds * 1000).toISOString();

const record = (extra: Record<string, unknown> = {}) =>
  readHelper({ id: "s1", status: "running", startedAt: iso(0), updatedAt: iso(0), ...extra });
const stateOf = (status: string, extra: Partial<Parameters<typeof helperState>[0]> & { rec?: HelperRecord } = {}) =>
  helperState({
    status,
    record: extra.rec ?? record(),
    question: extra.question ?? null,
    lastNewsAt: "lastNewsAt" in extra ? (extra.lastNewsAt ?? null) : T0,
    now: extra.now ?? T0 + 5_000,
  });

test("a record is read for what it can say, and a field that is missing or of the wrong kind says nothing", () => {
  const empty = readHelper({});
  assert.equal(empty.id, "");
  assert.equal(empty.title, "");
  assert.equal(empty.status, "unknown");
  assert.equal(empty.startedAt, null);
  assert.equal(empty.steps, null);
  assert.equal(empty.tokens, null);
  assert.equal(empty.attempt, null);
  assert.equal(empty.model, null);
  const odd = readHelper({
    id: 7,
    title: ["x"],
    progress: {},
    result: 3,
    startedAt: "yesterday",
    childThreadId: false,
    remoteChild: { threadId: "t" },
    workflow: "nope",
  });
  assert.equal(odd.id, "");
  assert.equal(odd.title, "");
  assert.equal(odd.progress, "");
  assert.equal(odd.startedAt, null);
  assert.equal(odd.childThreadId, null);
  assert.equal(odd.remote, null, "a remote child with no machine is not remote");
  assert.equal(readHelper(null).status, "unknown");
  assert.equal(readHelper("text").status, "unknown");
});

test("the model it really ran on wins, then the one asked for, then the selection", () => {
  assert.equal(readHelper({ executedModel: "a", model: "b" }).model, "a");
  assert.equal(readHelper({ model: "b", modelSelection: { model: "c" } }).model, "b");
  assert.equal(readHelper({ modelSelection: { model: "c" } }).model, "c");
});

test("what a helper writes is plain text on one line: controls and direction marks go, and a long text is cut", () => {
  assert.equal(helperLine("  Fetch‮gnp.exe\u0007 now\n\nsecond line  "), "Fetchgnp.exe now");
  assert.equal(helperLine("\n\n  \nfirst real line\nnext"), "first real line");
  assert.equal(helperLine("a​b⁦c⁩"), "abc");
  assert.equal(
    helperLine("<img src=x onerror=alert(1)>"),
    "<img src=x onerror=alert(1)>",
    "markup is text, never parsed here",
  );
  const long = helperLine("x".repeat(5000));
  assert.ok(long.length <= 601, "cut");
  assert.ok(long.endsWith("…"));
  const rec = readHelper({ title: "A‮B", progress: "p\u0000q", result: "r‏s" });
  assert.deepEqual([rec.title, rec.progress, rec.result], ["AB", "p q", "rs"]);
});

test("Claude's note that a report went to the bot as a message is not a result", () => {
  assert.equal(readHelper({ result: "This agent's report was delivered to you as a message." }).result, "");
  assert.equal(readHelper({ result: "Sai 38% mais barata" }).result, "Sai 38% mais barata");
});

test("a workflow's numbers are used only when T3 gave them: totals first, else the sum when every agent says its own", () => {
  assert.deepEqual(
    (({ steps, tokens, attempt }) => ({ steps, tokens, attempt }))(
      record({ workflow: { toolCalls: 6, totalTokens: 21500, agents: [] } }),
    ),
    { steps: 6, tokens: 21500, attempt: null },
  );
  const summed = record({
    workflow: {
      agents: [
        { toolCalls: 2, totalTokens: 100, state: "completed" },
        { toolCalls: 3, totalTokens: 50, state: "completed" },
      ],
    },
  });
  assert.equal(summed.steps, 5);
  assert.equal(summed.tokens, 150);
  const partial = record({ workflow: { agents: [{ toolCalls: 2, totalTokens: 100 }, { state: "completed" }] } });
  assert.equal(partial.steps, null, "one agent is silent: no sum is made up");
  assert.equal(partial.tokens, null);
  const negative = record({ workflow: { toolCalls: -1, totalTokens: Number.NaN } });
  assert.equal(negative.steps, null);
  assert.equal(negative.tokens, null);
  const retry = record({
    workflow: {
      agents: [
        { state: "running", attempt: 2 },
        { state: "completed", attempt: 5 },
      ],
    },
  });
  assert.equal(retry.attempt, 2, "only an agent still going counts");
});

test("the newer record wins, and an equal one does too", () => {
  const item = { id: "a", updatedAt: "2026-01-01T00:00:01Z", status: "running" };
  assert.equal(mergeRecord(item, undefined), item);
  assert.equal(
    (mergeRecord(item, { updatedAt: "2026-01-01T00:00:00Z", status: "x" } as never) as typeof item).status,
    "running",
  );
  assert.equal(
    (mergeRecord(item, { updatedAt: "2026-01-01T00:00:01Z", status: "completed" } as never) as typeof item).status,
    "completed",
  );
});

test("every status maps to a state, and what a helper waits on decides amber", () => {
  const table: [string, HelperKind][] = [
    ["pending", "starting"],
    ["preparing", "starting"],
    ["starting", "starting"],
    ["running", "working"],
    ["completed", "done"],
    ["failed", "failed"],
    ["cancelled", "stopped"],
    ["interrupted", "interrupted"],
    ["rolled_back", "interrupted"],
    ["mystery", "waiting"],
  ];
  for (const [status, kind] of table) assert.equal(stateOf(status).kind, kind, status);
  assert.equal(stateOf("pending", { rec: record({ startedAt: null }) }).kind, "queued", "in line until it has started");
  assert.equal(stateOf("idle", { rec: record({ result: "ok" }) }).kind, "done");
  assert.equal(stateOf("idle", { rec: record({ startedAt: null }) }).kind, "queued");
  // Waiting: the person's approval and question are theirs (amber); the bot's own question is not.
  assert.equal(stateOf("waiting", { question: "approval" }).kind, "needs-you");
  assert.equal(stateOf("waiting", { question: "person" }).kind, "needs-you");
  assert.equal(stateOf("waiting", { question: "bot" }).kind, "waits-bot");
  assert.equal(stateOf("waiting", { question: null }).kind, "waiting", "no request to read: it only says waiting");
});

test("a second attempt shows only when T3 reported it", () => {
  const second = stateOf("running", { rec: record({ workflow: { agents: [{ state: "running", attempt: 2 }] } }) });
  assert.equal(second.kind, "retrying");
  assert.equal(second.attempt, 2);
  assert.equal(
    stateOf("running", { rec: record({ workflow: { agents: [{ state: "running", attempt: 1 }] } }) }).kind,
    "working",
  );
  assert.equal(stateOf("running").attempt, null);
});

test("no news for ten minutes is said, once it is true, and only of a helper that is going", () => {
  assert.equal(stateOf("running", { lastNewsAt: T0, now: T0 + SILENT_MS - 1 }).kind, "working");
  const silent = stateOf("running", { lastNewsAt: T0, now: T0 + SILENT_MS });
  assert.equal(silent.kind, "silent");
  assert.equal(silent.silentMs, SILENT_MS);
  assert.equal(silent.active, true);
  assert.equal(stateOf("completed", { lastNewsAt: T0, now: T0 + 3 * SILENT_MS }).kind, "done");
  assert.equal(stateOf("waiting", { question: "approval", lastNewsAt: T0, now: T0 + 3 * SILENT_MS }).kind, "needs-you");
  assert.equal(
    stateOf("running", { lastNewsAt: null, now: T0 + 3 * SILENT_MS }).kind,
    "working",
    "no time to measure from",
  );
});

test("terminal and active are opposites for every state, and only a going helper can be stopped", () => {
  const kinds: HelperKind[] = [
    "queued",
    "starting",
    "working",
    "retrying",
    "silent",
    "needs-you",
    "waits-bot",
    "waiting",
    "done",
    "failed",
    "stopped",
    "interrupted",
  ];
  for (const kind of kinds) {
    const stats = teamStats([kind]);
    assert.equal(stats.active === 1, ["done", "failed", "stopped", "interrupted"].includes(kind) === false, kind);
  }
  assert.equal(stateOf("running").active, true);
  assert.equal(stateOf("failed").terminal, true);
});

test("the tier follows the count: one line, a tree, compact cards, a summary", () => {
  assert.deepEqual([1, 2, 4, 5, 9, 10, 40].map(tierOf), [
    "one",
    "tree",
    "tree",
    "compact",
    "compact",
    "summary",
    "summary",
  ]);
});

// ---------- grouping ----------
const member = (runId: string | null, at: number | null) => ({ runId, startedAt: at === null ? null : iso(at) });

const step = (ordinal: number, at: number) => ({ type: "reasoning", ordinal, startedAt: iso(at) });
test("helpers of one run that start close together are one team; a later batch is another", () => {
  const parallel = [member("r1", 0), member("r1", 2), member("r1", 9), member("r1", 30)];
  assert.deepEqual(
    splitTeams(parallel).map((team) => team.length),
    [4],
    "up to the gap from the latest start",
  );
  const placed = (ordinal: number, at: number | null) => ({ ...member("r1", at), ordinal });
  const gap = BATCH_GAP_MS / 1000;
  const sizes = (helpers: ReturnType<typeof placed>[], steps: ReturnType<typeof step>[]) =>
    splitTeams(helpers, steps).map((team) => team.length);
  assert.deepEqual(
    sizes([placed(1, 0), placed(2, 1), placed(5, gap + 9)], [step(3, 2), step(4, gap + 8)]),
    [2, 1],
    "a later batch in the same turn, with work recorded between, is another card",
  );
  assert.deepEqual(
    sizes([placed(1, 0), placed(3, 8), placed(5, 16)], [step(2, 4), step(4, 12)]),
    [3],
    "a thought between two calls doesn't split them",
  );
  assert.deepEqual(
    splitTeams([member("r1", 0), member("r2", 1)]).map((team) => team.length),
    [1, 1],
    "another run, another card",
  );
  assert.deepEqual(
    splitTeams([member("r1", 0), member("r1", null)]).map((team) => team.length),
    [2],
    "in line: joins",
  );
  assert.deepEqual(
    splitTeams([member(null, 0), member(null, 1)]).map((team) => team.length),
    [2],
    "no run id: still one team",
  );
  assert.deepEqual(splitTeams([]), []);
});

test("the grouping reads only what never changes, so a card does not regroup as helpers finish", () => {
  const before = splitTeams([member("r1", 0), member("r1", 20), member("r1", 80)]);
  // The same helpers after the first two finished (nothing about their start changes).
  const after = splitTeams([member("r1", 0), member("r1", 20), member("r1", 80)]);
  assert.deepEqual(
    before.map((team) => team.length),
    after.map((team) => team.length),
  );
  assert.equal(joinsTeam([], member("r1", 0)), false);
  // A helper that was in line starts two minutes later: the card it is in, and what its "Stop all" covers, stay.
  const sizes = (last: number | null, steps: { startedAt: string }[] = []) =>
    joinsTeam([member("r1", 0), member("r1", 1)], member("r1", last), steps);
  assert.equal(sizes(null), true);
  assert.equal(sizes(120), true);
  // And one whose neighbour before it was in line when it was called.
  const steps = [{ startedAt: iso(2) }];
  assert.equal(joinsTeam([member("r1", null)], member("r1", null), steps), true);
  assert.equal(joinsTeam([member("r1", 120)], member("r1", 121), steps), true);
});

// ---------- the team ----------
test("the tally, the phase, the tone and the title", () => {
  const kinds: HelperKind[] = ["done", "working", "needs-you", "failed", "stopped", "waits-bot", "queued"];
  const stats = teamStats(kinds);
  assert.deepEqual(
    {
      total: stats.total,
      done: stats.done,
      working: stats.working,
      needs: stats.needs,
      failed: stats.failed,
      cancelled: stats.cancelled,
      waits: stats.waits,
      queued: stats.queued,
      active: stats.active,
    },
    { total: 7, done: 1, working: 1, needs: 1, failed: 1, cancelled: 1, waits: 1, queued: 1, active: 4 },
  );
  assert.equal(teamTone(stats), "warn");
  assert.deepEqual(teamTitle(stats), { key: "team.title.needs", count: 1 });
  assert.equal(teamPhase(stats, true), "live");
  const finished = teamStats(["done", "done"]);
  assert.equal(teamPhase(finished, false), "joining");
  assert.equal(teamPhase(finished, true), "receipt");
  assert.equal(teamPhase(teamStats([]), true), "live");
  assert.equal(teamTone(teamStats(["failed", "failed"])), "danger");
  assert.deepEqual(teamTitle(teamStats(["failed", "failed"])), { key: "team.title.failedAll", count: 2 });
  assert.deepEqual(teamTitle(teamStats(["failed"])), { key: "team.title.failedOne", count: 1 });
  assert.equal(teamTone(teamStats(["stopped", "interrupted"])), "quiet");
  assert.deepEqual(teamTitle(teamStats(["stopped", "stopped"])), { key: "team.title.stopped", count: 2 });
  assert.equal(teamTone(teamStats(["done", "stopped"])), "live", "one finished: the card is not grey");
  assert.deepEqual(teamTitle(teamStats(["working", "done"])), { key: "team.title.many", count: 2 });
  assert.deepEqual(teamTitle(teamStats(["working"])), { key: "team.title.one", count: 1 });
});

test("a segment shows state, never a share: it is full, moving or empty", () => {
  assert.deepEqual(segmentOf("done"), { tone: "ok", fill: "full" });
  assert.deepEqual(segmentOf("working"), { tone: "live", fill: "moving" });
  assert.deepEqual(segmentOf("queued"), { tone: "live", fill: "none" });
  assert.deepEqual(segmentOf("needs-you"), { tone: "warn", fill: "full" });
  assert.deepEqual(segmentOf("retrying"), { tone: "warn", fill: "full" });
  assert.deepEqual(segmentOf("waits-bot"), { tone: "live", fill: "waiting" });
  assert.deepEqual(segmentOf("failed"), { tone: "danger", fill: "full" });
  assert.deepEqual(segmentOf("stopped"), { tone: "quiet", fill: "full" });
  const kinds: HelperKind[] = [
    "queued",
    "starting",
    "working",
    "retrying",
    "silent",
    "needs-you",
    "waits-bot",
    "waiting",
    "done",
    "failed",
    "stopped",
    "interrupted",
  ];
  for (const kind of kinds) assert.ok(["full", "moving", "waiting", "none"].includes(segmentOf(kind).fill), kind);
});

test("every state has a face mood the engine has", () => {
  const moods = new Set<string>(Object.keys(avatar.states));
  const kinds: HelperKind[] = [
    "queued",
    "starting",
    "working",
    "retrying",
    "silent",
    "needs-you",
    "waits-bot",
    "waiting",
    "done",
    "failed",
    "stopped",
    "interrupted",
  ];
  for (const kind of kinds) assert.ok(moods.has(faceOf(kind)), kind);
  assert.equal(faceOf("done"), "happy");
  assert.equal(faceOf("needs-you"), "waiting");
});

test("time is real: it needs a start, runs to the end, and the clock reads m:ss", () => {
  assert.equal(helperElapsed({ startedAt: null, completedAt: null }, false, T0), null);
  assert.equal(helperElapsed({ startedAt: T0, completedAt: null }, false, T0 + 38_000), 38_000);
  assert.equal(helperElapsed({ startedAt: T0, completedAt: T0 + 31_000 }, true, T0 + 99_000), 31_000);
  assert.equal(
    helperElapsed({ startedAt: T0, completedAt: null }, true, T0 + 99_000),
    null,
    "ended with no end time: no made-up time",
  );
  assert.equal(clock(38_000), "0:38");
  assert.equal(clock(24 * 60_000 + 2_000), "24:02");
  assert.equal(clock(3_729_000), "1:02:09");
  assert.equal(clock(-5), "0:00");
});

// ---------- the receipt ----------
type Row = { record: HelperRecord; state: HelperState; name: string };
const row = (status: string, extra: Record<string, unknown> = {}, name = "Hetzner"): Row => {
  const rec = record({ status, ...extra });
  return { record: rec, state: stateOf(status, { rec }), name };
};

test("the receipt says tokens only when every finished helper says its own", () => {
  const done = (tokens: number | undefined) =>
    row("completed", {
      startedAt: iso(0),
      completedAt: iso(40),
      workflow: tokens === undefined ? undefined : { totalTokens: tokens, toolCalls: 3 },
    });
  assert.equal(receiptOf([done(21500), done(24700)]).tokens, 46200);
  assert.equal(receiptOf([done(21500), done(undefined)]).tokens, null, "one is silent: no total");
  assert.equal(receiptOf([row("failed")]).tokens, null);
  const facts = receiptOf([done(1), done(2)]);
  assert.equal(facts.durationMs, 40_000);
  assert.equal(facts.total, 2);
  assert.equal(facts.done, 2);
});

test("a receipt with a failure names it and why", () => {
  const facts = receiptOf([
    row("completed", { startedAt: iso(0), completedAt: iso(30) }),
    row("failed", { startedAt: iso(0), completedAt: iso(20), progress: "a página não respondeu" }, "Vultr"),
  ]);
  assert.deepEqual(facts.failure, { name: "Vultr", reason: "a página não respondeu" });
  assert.equal(facts.done, 1);
  assert.equal(facts.failed, 1);
  assert.equal(receiptOf([row("running")]).durationMs, null, "a helper still going has no end");
});

// ---------- stopping ----------
test("Stop all names only the helpers that are in this card and still going", () => {
  const rows = [
    row("running", { id: "a", runId: "run-1" }),
    row("waiting", { id: "b", runId: "run-1" }),
    row("completed", { id: "c", runId: "run-1" }),
    row("failed", { id: "d", runId: "run-1" }),
    row("running", { id: "e", runId: null }),
  ];
  // The state of the "waiting" one is the person's approval.
  rows[1] = { ...rows[1]!, state: stateOf("waiting", { question: "approval", rec: rows[1]!.record }) };
  const { targets, unreachable } = stopTargets("thread-1", rows);
  assert.deepEqual(
    targets.map((target) => target.subagentId),
    ["a", "b"],
  );
  assert.ok(targets.every((target) => target.threadId === "thread-1" && target.runId === "run-1"));
  assert.equal(unreachable, 1, "one going helper has no run id to name: it is counted, not guessed");
  assert.deepEqual(stopTargets("t", []), { targets: [], unreachable: 0 });
});

test("Stop all sends one subagent.stop each, tells which did not go through, and a retry reuses the command ids", async () => {
  const targets = ["a", "b", "c"].map((subagentId) => ({ threadId: "t", runId: "r", subagentId }));
  const sent: { commandId: string; subagentId: string; type: string }[] = [];
  const ids = new Map<string, string>();
  let counter = 0;
  const newId = () => `cmd-${++counter}`;
  const failing = new Set(["b"]);
  const send = async (command: { type: "subagent.stop"; commandId: string; subagentId: string }) => {
    sent.push(command);
    if (failing.has(command.subagentId)) throw new Error("offline");
    return { sequence: 1 };
  };
  const first = await stopAll(targets, send, ids, newId);
  assert.equal(first.stopped, 2);
  assert.deepEqual(
    first.failed.map((target) => target.subagentId),
    ["b"],
  );
  assert.ok(sent.every((command) => command.type === "subagent.stop"));
  failing.clear();
  const again = await stopAll(first.failed, send, ids, newId);
  assert.deepEqual(again, { stopped: 1, failed: [] });
  const ofB = sent.filter((command) => command.subagentId === "b");
  assert.equal(ofB.length, 2);
  assert.equal(ofB[0]!.commandId, ofB[1]!.commandId, "the same command: T3 never stops it twice");
  assert.equal(new Set(sent.map((command) => command.commandId)).size, 3);
  assert.deepEqual(await stopAll([], send, ids, newId), { stopped: 0, failed: [] });
});

// ---------- the light ----------
const box = (left: number, top: number, w: number, h: number) => ({ left, top, right: left + w, bottom: top + h });

test("the light leaves the trunk, runs the branch to the card's near edge and goes round the border", () => {
  const tree = box(0, 0, 700, 520);
  const trunk = box(349, -4, 2, 524);
  const rightColumn = lightPaths(box(390, 280, 310, 138), trunk, tree);
  assert.match(rightColumn.full, /^M-?\d/, "starts at the trunk, above the card");
  assert.ok(rightColumn.full.startsWith("M-40 -284V32H0.5V16"), rightColumn.full.slice(0, 40));
  assert.ok(rightColumn.lap.startsWith("M0.5 32V16"), "the branch meets the near (left) edge of a right-column card");
  assert.ok(rightColumn.out.startsWith("M0.5 32H-40V"), "and goes back down the trunk");
  const leftColumn = lightPaths(box(0, 0, 310, 138), trunk, tree);
  assert.ok(leftColumn.lap.startsWith("M309.5 32V16"), "a left-column card meets it on its right edge");
  const alone = lightPaths(box(0, 0, 400, 90), null, null);
  assert.equal(alone.full, alone.lap, "a lone helper has no trunk: just the border");
  assert.ok(!/NaN|undefined/.test(rightColumn.full + leftColumn.full + alone.full));
});

test("the light is soft: stacked strokes of one centre, no dot, and one lap takes the approved time", () => {
  assert.ok(TAIL.length >= 8 && TAIL.every((line) => line.width <= 2), "thin strokes");
  assert.deepEqual(
    [...TAIL].map((line) => line.dash),
    TAIL.map((line) => line.dash).toSorted((a, b) => b - a),
    "each shorter than the one before",
  );
  assert.equal(LIGHT_TIMING.loop.ms, 4600, "about 4.6 s a lap");
  assert.ok(LIGHT_TIMING.wait.ms <= LIGHT_TIMING.loop.ms, "amber is gentle, not slower to arrive");
  const frames = lightFrames(30);
  assert.equal(frames.length, 4);
  assert.equal(frames[0]!.opacity, 0, "it fades in");
  assert.equal(frames.at(-1)!.opacity, 0, "and out");
});

/** The corners of a light path: radius x, radius y, sweep, end x, end y. */
const corner = (d: string) =>
  [...d.matchAll(/A(-?[\d.]+) (-?[\d.]+) 0 0 ([01]) (-?[\d.]+) (-?[\d.]+)/g)].map((m) => m.slice(1).map(Number));

test("the light's corners are circular arcs on the border's centre line, of the card's own radius", () => {
  const card = lightPaths(box(0, 0, 310, 138), null, null);
  assert.ok(!/Q/.test(card.lap), "no quadratic corner: it was pointier than the border");
  const arcs = corner(card.lap);
  assert.equal(arcs.length, 4);
  for (const [rx, ry] of arcs) assert.deepEqual([rx, ry], [15.5, 15.5], "16px border radius, half a pixel in");
  // Each arc ends where the straight edge it leads into starts, a radius from the corner.
  assert.deepEqual(arcs[0]!.slice(3), [16, 0.5], "top-left: from the left edge onto the top");
  assert.deepEqual(arcs[1]!.slice(3), [309.5, 16], "top-right: from the top down the right edge");
  const rounder = corner(lightPaths(box(0, 0, 310, 138), null, null, 22).lap);
  assert.deepEqual(rounder[0]!.slice(0, 2), [21.5, 21.5], "it follows the radius the card really has");
  const tiny = corner(lightPaths(box(0, 0, 20, 12), null, null).lap);
  assert.ok(
    tiny.every(([rx]) => rx! <= 5.5),
    "never more than half the card",
  );
  assert.deepEqual(corner(lightPaths(box(0, 0, 310, 138), null, null, Number.NaN).lap)[0]!.slice(0, 2), [15.5, 15.5]);
  const rightColumn = lightPaths(
    box(390, 280, 310, 138),
    { left: 360, right: 362, top: 0, bottom: 600 },
    box(0, 0, 700, 600),
  );
  assert.ok(
    corner(rightColumn.lap).every(([, , sweep]) => sweep === 1),
    "leaving by the left edge, it goes round clockwise",
  );
});
