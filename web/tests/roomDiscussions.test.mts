// Rooms with discussions. The data shape the room panel, the channel's cards and Needs you read: how a
// discussion is grouped, how it is described, where its card goes in the channel, and who is at work.
import assert from "node:assert/strict";
import { beginVisit, endVisit, newSinceIndex, noteSeen, sinceOf } from "../src/lib/kinbot/roomUnread.ts";
import { test } from "node:test";
import {
  FOLLOW_COPY,
  FOLLOW_LEVELS,
  activityRows,
  ago,
  cardMeta,
  discussionRow,
  discussionStatus,
  elapsed,
  groupDiscussions,
  joinNames,
  memberStatus,
  presenceLine,
  needsYouCount,
  outsideBots,
  placeDiscussions,
  repliesLabel,
  resolvedHeadline,
  rowStamp,
  sectionedSuggestions,
  visibleJoins,
  type DiscussionSummary,
  type JoinSummary,
} from "../src/lib/kinbot/roomDiscussions.ts";

const name = (slug: string) => (slug === "atlas" ? "Atlas" : slug);
const NOW = Date.parse("2026-12-05T21:30:00.000Z");
const MIN = 60_000;
const before = (ms: number) => new Date(NOW - ms).toISOString();

const discussion = (id: string, over: Partial<DiscussionSummary> = {}): DiscussionSummary => ({
  id,
  title: id,
  state: { state: "active", reopenedAt: null },
  follow: "following",
  anchor: null,
  openedBy: { kind: "user" },
  openedAt: before(60 * MIN),
  members: [
    { slug: "atlas", threadId: `${id}-atlas` },
    { slug: "dev", threadId: `${id}-dev` },
  ],
  replies: 0,
  lastActivityAt: before(10 * MIN),
  running: false,
  ...over,
});
const resolved = (at: string): DiscussionSummary["state"] => ({
  state: "resolved",
  by: { kind: "bot", slug: "atlas" },
  at,
  summary: "Done",
});
const discussionGroup = (one: DiscussionSummary, shells: Parameters<typeof discussionRow>[1]) =>
  discussionRow(one, shells).group;
const approval = { id: "r", kind: "command", blocking: true };

test("a discussion needs you when a participant's thread has a pending request, and that pulls a muted or resolved one up", () => {
  const plain = discussion("plain");
  assert.equal(discussionGroup(plain, {}), "stopped");
  assert.equal(discussionGroup(plain, { "plain-dev": { pendingRuntimeRequest: approval } }), "needs-you");
  assert.equal(
    discussionGroup(plain, { "plain-dev": { pendingRuntimeRequest: null } }),
    "stopped",
    "a thread with nothing pending",
  );
  assert.equal(
    discussionGroup(plain, { elsewhere: { pendingRuntimeRequest: approval } }),
    "stopped",
    "only its participants count",
  );
  const muted = discussion("muted", { follow: "muted" });
  assert.equal(
    discussionGroup(muted, { "muted-atlas": { pendingRuntimeRequest: approval } }),
    "needs-you",
    "approvals break through mute",
  );
  const done = discussion("done", { state: resolved(before(MIN)) });
  assert.equal(discussionGroup(done, {}), "stopped");
  assert.equal(
    discussionGroup(done, { "done-atlas": { pendingRuntimeRequest: approval } }),
    "needs-you",
    "and through resolved",
  );
});

test("discussions are grouped Needs you, Working and Not working, newest first and the resolved last, and an empty group is not shown", () => {
  const list = [
    discussion("old", { lastActivityAt: before(300 * MIN) }),
    discussion("new", { lastActivityAt: before(2 * MIN) }),
    discussion("ask", { lastActivityAt: before(50 * MIN) }),
    discussion("busy", { running: true, lastActivityAt: before(400 * MIN) }),
    discussion("early", { state: resolved(before(2000 * MIN)) }),
    discussion("late", { state: resolved(before(1000 * MIN)), lastActivityAt: before(5000 * MIN) }),
  ];
  const groups = groupDiscussions(list, { "ask-dev": { pendingRuntimeRequest: approval } });
  assert.deepEqual(
    groups.map(({ group, rows }) => [group, rows.map((row) => row.discussion.id)]),
    [
      ["needs-you", ["ask"]],
      ["working", ["busy"]],
      ["stopped", ["new", "old", "late", "early"]],
    ],
    "a resolved discussion is ordered by when it was resolved",
  );
  assert.deepEqual(groups[0].rows[0].waiting, { slug: "dev", kind: "approval" });
  assert.equal(groups[1].rows[0].waiting, null);
  assert.deepEqual(groupDiscussions([], {}), []);
  assert.deepEqual(
    groupDiscussions([discussion("a")], {}).map((entry) => entry.group),
    ["stopped"],
  );
  assert.equal(
    needsYouCount(list, {
      "ask-dev": { pendingRuntimeRequest: approval },
      "new-atlas": { pendingRuntimeRequest: approval },
    }),
    2,
  );
  assert.equal(
    groupDiscussions([discussion("q")], {
      "q-dev": { pendingRuntimeRequest: { id: "q", kind: "user_input", blocking: true } },
    })[0].rows[0].waiting?.kind,
    "question",
  );
});

test("a topic whose command goes on is at work, resolved or not, and says whose it is and since when", () => {
  const work = [
    { id: "b2", slug: "dev", what: "Two", startedAt: before(2 * MIN) },
    { id: "b1", slug: "atlas", what: "One", startedAt: before(9 * MIN) },
  ];
  const [one] = groupDiscussions([discussion("a", { work: work.slice(1) })], {});
  assert.deepEqual(
    [one!.group, one!.rows[0]!.face, one!.rows[0]!.left[0]!.startedAt],
    ["working", "atlas", before(9 * MIN)],
  );
  assert.match(discussionStatus(one!.rows[0]!, namesOf), /^A command of Atlas's has been running since \d/u);
  const both = discussionRow(discussion("b", { work }), {});
  assert.match(discussionStatus(both, namesOf), /^2 commands have been running since \d/u);
  assert.equal(discussionGroup(discussion("c", { work, state: resolved(before(MIN)) }), {}), "working");
  assert.equal(discussionGroup(discussion("d", { work: [] }), {}), "stopped");
  const answering = { "b-dev": { pendingRuntimeRequest: null, status: "running" as const } };
  assert.equal(discussionStatus(discussionRow(discussion("b", { work }), answering), namesOf), "Dev is working");
});

const namesOf = (slug: string) => ({ atlas: "Atlas", dev: "Dev" })[slug] ?? slug;

const line = (...[one, shells]: Parameters<typeof discussionRow>) => {
  const row = discussionRow(one, shells);
  return [discussionStatus(row, namesOf), row.face, row.working[0]?.since ?? null];
};

test("a topic's line says who waits or works in it, how it ended, or how much was said, and shows that bot's face", () => {
  const at = (minutes: number) => ({ status: "running", activityRunStartedAt: before(minutes * MIN) }) as const;
  assert.deepEqual(line(discussion("a"), { "a-dev": { pendingRuntimeRequest: approval } }), [
    "Dev is waiting for your OK",
    "dev",
    null,
  ]);
  assert.deepEqual(
    line(discussion("a"), { "a-dev": { pendingRuntimeRequest: { id: "q", kind: "user_input", blocking: true } } })[0],
    "Dev needs your answer",
  );
  const none = { pendingRuntimeRequest: null };
  assert.deepEqual(line(discussion("a"), { "a-atlas": { ...none, ...at(2) }, "a-dev": { ...none, ...at(9) } }), [
    "Dev and Atlas are working",
    "dev",
    before(9 * MIN),
  ]);
  assert.deepEqual(line(discussion("a", { running: true }), {})[0], "Working…", "nobody is named who isn't known");
  assert.deepEqual(
    line(discussion("a", { replies: 3 }), {
      "a-dev": { ...none, latestRunCompletedAt: before(MIN) },
      "a-atlas": { ...none, latestRunCompletedAt: before(5 * MIN) },
    }),
    ["3 replies", "dev", null],
    "the last who answered",
  );
  assert.deepEqual(line(discussion("a", { state: resolved(before(MIN)) }), {})[0], "Resolved: Done");
});

test("the follow levels carry the menu's copy", () => {
  assert.deepEqual(FOLLOW_LEVELS, ["following", "mentions", "muted"]);
  assert.deepEqual(
    FOLLOW_LEVELS.map((level) => FOLLOW_COPY[level].label),
    ["Following", "Only mentions", "Muted"],
  );
  assert.equal(FOLLOW_COPY.mentions.detail, "Notify when a bot needs you");
  assert.equal(FOLLOW_COPY.muted.detail, "No unread, no notifications");
});

test("the card in the channel says how many replies and when the last came, or that it is muted", () => {
  assert.equal(
    cardMeta(discussion("a", { replies: 12, lastActivityAt: before(4 * MIN) }), NOW),
    "12 replies · last 4 min ago",
  );
  assert.equal(cardMeta(discussion("a", { replies: 3, follow: "muted" }), NOW), "3 replies · muted");
  assert.equal(
    cardMeta(discussion("a", { replies: 1, lastActivityAt: before(10_000) }), NOW),
    "1 reply · last just now",
  );
  assert.equal(cardMeta(discussion("a", { replies: 0 }), NOW), "No replies yet");
  assert.equal(repliesLabel(2), "2 replies");
  assert.equal(ago(before(26 * 60 * MIN), NOW), "1 d ago");
  assert.equal(ago(null, NOW), "");
  assert.equal(elapsed(before(20_000), NOW), "20 s");
  assert.equal(elapsed(before(4 * MIN), NOW), "4 min");
});

test("the time column reads now, the time of day, the weekday, then the date", () => {
  assert.equal(rowStamp(before(20_000), NOW), "now");
  assert.match(rowStamp(before(10 * MIN), NOW), /^\d{1,2}:\d{2}\s?(AM|PM)$/);
  assert.match(rowStamp(before(3 * 24 * 60 * MIN), NOW), /^[A-Z][a-z]{2}$/);
  assert.match(rowStamp(before(20 * 24 * 60 * MIN), NOW), /^[A-Z][a-z]{2} \d{1,2}$/);
  assert.equal(rowStamp("garbage", NOW), "");
});

test("names and the resolved line read the way the frames do", () => {
  assert.equal(joinNames(["Atlas"]), "Atlas");
  assert.equal(joinNames(["Atlas", "Dev"]), "Atlas and Dev");
  assert.equal(joinNames(["Atlas", "Dev", "Pesquisa"]), "Atlas, Dev and Pesquisa");
  assert.equal(joinNames([]), "");
  assert.match(
    resolvedHeadline(
      { state: "resolved", by: { kind: "bot", slug: "atlas" }, at: "2026-12-01T16:20:00.000Z", summary: "x" },
      name,
    ),
    /^Resolved by Atlas · [A-Z][a-z]{2} \d{1,2}:\d{2}\s?(AM|PM)$/,
  );
  assert.match(
    resolvedHeadline({ state: "resolved", by: { kind: "user" }, at: "2026-12-01T16:20:00.000Z", summary: "x" }, name),
    /^Resolved by you/,
  );
  assert.equal(
    resolvedHeadline({ state: "resolved", by: { kind: "user" }, at: "not a date", summary: "x" }, name),
    "Resolved by you",
  );
});

test("a discussion's card goes under the reply it hangs from; one with no reply on screen is a card of its own", () => {
  const turns = [
    {
      id: "t1",
      at: before(50 * MIN),
      runs: [
        { slug: "atlas", runId: "run-atlas" },
        { slug: "dev", runId: "run-dev" },
      ],
    },
    { id: "t2", at: before(20 * MIN), runs: [{ slug: "dev", runId: null }] },
  ];
  const lines = [{ runId: "run-atlas" }];
  const placed = placeDiscussions(
    [
      discussion("hung", { anchor: { turnId: "t1", slug: "atlas" }, openedAt: before(40 * MIN) }),
      discussion("second", { anchor: { turnId: "t1", slug: "atlas" }, openedAt: before(30 * MIN) }),
      discussion("silent", { anchor: { turnId: "t1", slug: "dev" } }),
      discussion("norun", { anchor: { turnId: "t2", slug: "dev" } }),
      discussion("gone", { anchor: { turnId: "t9", slug: "atlas" } }),
      discussion("user", { anchor: null }),
    ],
    turns,
    lines,
  );
  assert.deepEqual(
    [...placed.byRun].map(([run, list]) => [run, list.map((entry) => entry.id)]),
    [["run-atlas", ["hung", "second"]]],
  );
  assert.deepEqual(placed.loose.map((entry) => entry.id).toSorted(), ["gone", "norun", "silent", "user"]);
});

test("a join reads just before the message that brought the bot, and one taken back leaves no line", () => {
  const join = (id: string, over: Partial<JoinSummary> = {}): JoinSummary => ({
    id,
    roomId: "r",
    slug: "pesquisa",
    at: before(MIN),
    turnId: "t1",
    undoneAt: null,
    canUndo: true,
    ...over,
  });
  const turns = [{ id: "t1", at: before(2 * MIN) }];
  const [shown, ...rest] = visibleJoins(
    [join("a"), join("b", { undoneAt: before(1000), canUndo: false }), join("c", { turnId: "missing" })],
    turns,
  );
  assert.equal(shown.id, "a");
  assert.equal(Date.parse(shown.at), Date.parse(turns[0].at) - 1);
  assert.equal(rest[0].at, before(MIN), "without its message it keeps the time of the join");
  assert.equal(rest.length, 1);
});

test("the strip lists every bot at work, in the channel and in a discussion, and says which one waits for you", () => {
  const shells = {
    "ch-atlas": {
      status: "running",
      activityRunStatus: "running",
      activityRunStartedAt: before(4 * MIN),
      pendingRuntimeRequest: null,
    },
    "ch-dev": { status: "idle", activityRunStatus: null, pendingRuntimeRequest: null },
    "d1-atlas": {
      status: "running",
      activityRunStatus: "running",
      activityRunStartedAt: before(20_000),
      pendingRuntimeRequest: null,
    },
    "d1-dev": { status: "idle", activityRunStatus: "waiting", pendingRuntimeRequest: approval },
    "d2-atlas": { status: "running", activityRunStatus: "running", pendingRuntimeRequest: null },
  } as never;
  const rows = activityRows({
    members: [
      { slug: "atlas", threadId: "ch-atlas" },
      { slug: "dev", threadId: "ch-dev" },
      { slug: "pesquisa", threadId: null },
    ],
    discussions: [
      discussion("d1", {
        title: "Server update",
        members: [
          { slug: "atlas", threadId: "d1-atlas" },
          { slug: "dev", threadId: "d1-dev" },
        ],
      }),
      discussion("d2", { state: resolved(before(MIN)), members: [{ slug: "atlas", threadId: "d2-atlas" }] }),
    ],
    shells,
    joinedSlugs: ["atlas"],
  });
  assert.deepEqual(
    rows.map((row) => [row.key, row.state, row.place.kind, row.joined]),
    [
      ["atlas:channel", "working", "channel", true],
      ["atlas:d1", "working", "discussion", true],
      ["dev:d1", "waiting", "discussion", false],
    ],
    "an idle bot, a bot with no thread and a resolved discussion are not at work",
  );
  assert.equal(rows[1].place.kind === "discussion" && rows[1].place.title, "Server update");
});

test("the picker offers bots outside the room in a section of their own, after the ones in it", () => {
  const bots = [
    { slug: "atlas", name: "Atlas", label: "" },
    { slug: "dev", name: "Dev", label: "" },
    { slug: "pesquisa", name: "Pesquisa", label: "Research and papers" },
    { slug: "financas", name: "Finanças", label: "Bills and budgets" },
    { slug: "adotado", name: "Adotado", label: "", adopted: true },
    { slug: "oculto", name: "Oculto", label: "", hidden: true },
  ];
  const outside = outsideBots(bots, ["atlas", "dev"]);
  assert.deepEqual(
    outside.map((bot) => bot.slug),
    ["pesquisa", "financas"],
    "an adopted project cannot join a room, a hidden bot is not offered",
  );
  const inRoom = bots.slice(0, 2);
  assert.deepEqual(
    sectionedSuggestions("", inRoom, outside).all.map((bot) => bot.slug),
    ["atlas", "dev", "financas", "pesquisa"],
  );
  const searched = sectionedSuggestions("fin", inRoom, outside);
  assert.deepEqual(
    [searched.inRoom.length, searched.outside.map((bot) => bot.slug)],
    [0, ["financas"]],
    "accents do not matter",
  );
  assert.equal(searched.all[0].outside, true);
});

test("the room panel and the strip say what each bot is doing, and a bot waiting for you outranks one at work", () => {
  const working = {
    key: "a",
    slug: "atlas",
    place: { kind: "discussion", id: "d1", title: "Server update" },
    state: "working",
    since: null,
    joined: false,
  } as const;
  const waiting = {
    key: "b",
    slug: "atlas",
    place: { kind: "channel" },
    state: "waiting",
    since: null,
    joined: false,
  } as const;
  const channelWork = {
    key: "c",
    slug: "dev",
    place: { kind: "channel" },
    state: "working",
    since: null,
    joined: false,
  } as const;
  const ready = { slug: "atlas", status: "ready" } as const;
  assert.deepEqual(memberStatus(ready, [], "infra"), { text: "Ready", live: false });
  assert.deepEqual(memberStatus(ready, [working], "infra"), { text: "Working in “Server update”", live: true });
  assert.deepEqual(memberStatus(ready, [working, waiting], "infra"), { text: "Waiting for you", live: true });
  assert.deepEqual(
    memberStatus({ slug: "dev", status: "ready" }, [working], "infra"),
    { text: "Ready", live: false },
    "another bot's work is not its own",
  );
  assert.deepEqual(memberStatus({ slug: "dev", status: "ready" }, [channelWork], "infra"), {
    text: "Answering in #infra",
    live: true,
  });
  assert.deepEqual(memberStatus({ slug: "dev", status: "pending" }, [], "infra"), { text: "Not ready", live: false });
  assert.deepEqual(memberStatus({ slug: "dev", status: "unavailable" }, [channelWork], "infra"), {
    text: "Unavailable",
    live: false,
  });
  const names = [
    { slug: "atlas", name: "Atlas" },
    { slug: "dev", name: "Dev" },
  ];
  assert.equal(presenceLine([names[0]], [], "garden"), "Atlas is here and ready");
  assert.equal(presenceLine(names, [], "garden"), "Atlas and Dev are here and ready");
  assert.equal(presenceLine(names, [working], "infra"), "Atlas is working in “Server update” · Dev is idle");
  assert.equal(presenceLine([], [working], "infra"), "");
});

test("'New since' keeps the last-seen time of the visit before, whatever the open room writes after it", () => {
  noteSeen("room-a", "2026-12-06T20:40:00.000Z");
  assert.equal(sinceOf("room-a"), "2026-12-06T20:40:00.000Z", "what the room reads when it opens");
  beginVisit("room-a");
  noteSeen("room-a", "2026-12-06T21:00:00.000Z"); // the open room marks itself seen again and again
  assert.equal(sinceOf("room-a"), "2026-12-06T20:40:00.000Z", "a read during the visit is not the visit's start");
  endVisit("room-a");
  noteSeen("room-a", "2026-12-06T21:05:00.000Z");
  assert.equal(sinceOf("room-a"), "2026-12-06T21:05:00.000Z", "the next visit starts from where this one ended");
  noteSeen("room-a", undefined);
  assert.equal(sinceOf("room-a"), null, "a room never seen has nothing to be new since");
});

test("the divider goes before the first message someone else wrote after the last visit", () => {
  const rows = [
    { kind: "user", at: "2026-12-06T20:00:00.000Z" },
    { kind: "reply", at: "2026-12-06T20:10:00.000Z" },
    { kind: "user", at: "2026-12-06T20:50:00.000Z" },
    { kind: "reply", at: "2026-12-06T20:55:00.000Z" },
    { kind: "reply", at: "2026-12-06T21:00:00.000Z" },
  ];
  assert.equal(newSinceIndex(rows, "2026-12-06T20:40:00.000Z"), 3, "your own message at 20:50 is not new to you");
  assert.equal(newSinceIndex(rows, "2026-12-06T21:30:00.000Z"), -1, "nothing after the last visit");
  assert.equal(newSinceIndex(rows, null), -1, "a first visit");
  assert.equal(newSinceIndex(rows, "2026-12-06T19:00:00.000Z"), 1, "the first reply, never above the first row");
  assert.equal(newSinceIndex([{ kind: "reply", at: "2026-12-06T20:10:00.000Z" }], "2026-12-06T19:00:00.000Z"), -1);
  assert.equal(newSinceIndex(rows, "not a time"), -1);
});
