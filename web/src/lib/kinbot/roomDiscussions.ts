// Rooms with discussions (delivery 6), the web half's data shape.
//
// A discussion is a child room. The channel list (`GET /api/rooms`) nests each channel's discussions and the joins
// ("You added Pesquisa to #infra · Undo") that can still be taken back, so one list feeds the room panel, the cards in
// the channel and Needs you. Everything here is a pure function of that list and of what T3's shell says about the
// participants' threads: no store, no network, so the rules are testable on their own. The calls are in
// `roomDiscussionsApi.ts` and the hook that loads one discussion is `useDiscussion.ts`.
//
// "Needs you" is never stored. A discussion needs you when a participant's thread has a pending request, the same rule
// the gateway uses (`discussionGroup` in server/room-discussions.mts); it pulls a muted or resolved one up too.
import type { RunningWork } from "../../../../shared/long-work.mts";
import { requestKindOf } from "./needsYou.ts";
import { clockTime } from "../messageTime.ts";
import { mentionSuggestions, type MentionBot } from "../mentionMenu.ts";
import type { ThreadShell } from "../types.ts";
import { t, fmt, getLocale } from "../i18n.ts";
import { mentionsInText } from "../../../../server/mention-rules.mts";

export type Actor = { kind: "user" } | { kind: "bot"; slug: string };

export type DiscussionState =
  { state: "active"; reopenedAt: string | null } | { state: "resolved"; by: Actor; at: string; summary: string };

export const FOLLOW_LEVELS = ["following", "mentions", "muted"] as const;
export type FollowLevel = (typeof FOLLOW_LEVELS)[number];

/** What the menu says about each level (the state sheet's copy). */
export const FOLLOW_COPY: Record<FollowLevel, { label: string; detail: string }> = {
  following: {
    get label() {
      return t("discuss.following");
    },
    get detail() {
      return t("discuss.followingDetail");
    },
  },
  mentions: {
    get label() {
      return t("discuss.onlyMentions");
    },
    get detail() {
      return t("discuss.mentionsDetail");
    },
  },
  muted: {
    get label() {
      return t("discuss.mutedLabel");
    },
    get detail() {
      return t("discuss.mutedDetail");
    },
  },
};

/** What the channel list carries about a discussion (`DiscussionSummary` on the gateway). */
export type DiscussionSummary = {
  id: string;
  title: string;
  state: DiscussionState;
  follow: FollowLevel;
  /** The channel reply the card hangs under; null when the user opened it with "New discussion". */
  anchor: { turnId: string; slug: string } | null;
  openedBy: Actor;
  openedAt: string;
  /** Participants and their threads, so Needs you can watch them. */
  members: { slug: string; threadId: string | null }[];
  replies: number;
  lastActivityAt: string | null;
  lastAttentionAt?: string | null;
  running: boolean;
  /** The commands its bots left running; absent in an older copy. */
  work?: RunningWork[];
};

/** "You added X to #room": a bot a message brought in from outside. */
export type JoinSummary = {
  id: string;
  roomId: string;
  slug: string;
  at: string;
  turnId: string;
  undoneAt: string | null;
  canUndo: boolean;
};

// ---- Groups ----

export type DiscussionGroup = "needs-you" | "working" | "stopped";
export const GROUP_LABEL: Record<DiscussionGroup, string> = {
  get "needs-you"() {
    return t("words.needsYou");
  },
  get working() {
    return t("discuss.active");
  },
  get stopped() {
    return t("discuss.stopped");
  },
};
export const GROUP_ORDER: readonly DiscussionGroup[] = ["needs-you", "working", "stopped"];

type PendingShell = Pick<ThreadShell, "pendingRuntimeRequest">;
type Shells = Readonly<Record<string, PendingShell | undefined>>;
/** What T3's list says of a participant's conversation; a copy kept on the device may say less. */
type WorkShells = Readonly<Record<string, (PendingShell & Partial<ActivityShell>) | undefined>>;

export const isResolved = (discussion: Pick<DiscussionSummary, "state">) => discussion.state.state === "resolved";

/** The pending request of the first participant that has one. */
export function pendingRequest(discussion: Pick<DiscussionSummary, "members">, shells: Shells) {
  for (const member of discussion.members) {
    const request = member.threadId ? shells[member.threadId]?.pendingRuntimeRequest : null;
    if (request) return { slug: member.slug, request };
  }
  return null;
}

export type DiscussionRow = {
  discussion: DiscussionSummary;
  group: DiscussionGroup;
  /** What it waits for, when it needs you. */
  waiting: { slug: string; kind: "approval" | "question" } | null;
  /** Who is at work in it, the longest first. */
  working: { slug: string; since: string | null }[];
  /** The commands left running in it, the oldest first. */
  left: readonly RunningWork[];
  /** Whose face it shows: who waits, who works, else who answered last. */
  face: string | null;
};

const time = (at: string | null | undefined) => {
  const ms = at ? Date.parse(at) : NaN;
  return Number.isFinite(ms) ? ms : 0;
};
/** When the row last moved: the resolution for a resolved discussion, the last reply for the others. */
export const rowTime = (discussion: DiscussionSummary) =>
  discussion.state.state === "resolved" ? discussion.state.at : (discussion.lastActivityAt ?? discussion.openedAt);

/** How a discussion stands: the group it is in, and who is waiting or working in it. */
export function discussionRow(discussion: DiscussionSummary, shells: WorkShells): DiscussionRow {
  const pending = pendingRequest(discussion, shells);
  const working = activityRows({ members: [], discussions: [discussion], shells })
    .filter((row) => row.state === "working")
    .map(({ slug, since }) => ({ slug, since }))
    .toSorted((a, b) => (time(a.since) || Infinity) - (time(b.since) || Infinity));
  const left = (discussion.work ?? []).toSorted((a, b) => time(a.startedAt) - time(b.startedAt));
  const answered = (member: DiscussionSummary["members"][number]) =>
    time(member.threadId ? shells[member.threadId]?.latestRunCompletedAt : null);
  const last = discussion.members.toSorted((a, b) => answered(b) - answered(a))[0];
  return {
    discussion,
    group: pending
      ? "needs-you"
      : left.length || (!isResolved(discussion) && (discussion.running || working.length))
        ? "working"
        : "stopped",
    waiting: pending ? { slug: pending.slug, kind: requestKindOf(pending.request.kind) } : null,
    working,
    left,
    face: pending?.slug ?? working[0]?.slug ?? left[0]?.slug ?? last?.slug ?? null,
  };
}

/** The line that says how a discussion stands: who waits for the person or works, how it ended, or how much was said. */
export function discussionStatus(
  { discussion, group, waiting, working, left }: DiscussionRow,
  nameOf: (slug: string) => string,
): string {
  if (waiting)
    return t(waiting.kind === "approval" ? "discuss.waitsApproval" : "discuss.waitsAnswer", {
      name: nameOf(waiting.slug),
    });
  if (working.length)
    return t("discuss.atWork", { count: working.length, names: joinNames(working.map(({ slug }) => nameOf(slug))) });
  if (left.length && !(discussion.running && !isResolved(discussion)))
    return t("discuss.leftRunning", {
      count: left.length,
      name: nameOf(left[0]!.slug),
      time: clockTime(new Date(left[0]!.startedAt)),
    });
  if (group === "working") return t("discuss.someAtWork");
  if (discussion.state.state === "resolved")
    return discussion.state.summary
      ? t("discuss.resolvedAs", { summary: discussion.state.summary })
      : repliesLabel(discussion.replies);
  return repliesLabel(discussion.replies);
}

/** Every discussion in its group, newest first, the resolved after the others. A group with nothing in it is absent. */
export function groupDiscussions(
  discussions: readonly DiscussionSummary[],
  shells: WorkShells,
): { group: DiscussionGroup; rows: DiscussionRow[] }[] {
  const rows = discussions.map((discussion) => discussionRow(discussion, shells));
  return GROUP_ORDER.map((group) => ({
    group,
    rows: rows
      .filter((row) => row.group === group)
      .toSorted(
        (a, b) =>
          Number(isResolved(a.discussion)) - Number(isResolved(b.discussion)) ||
          time(rowTime(b.discussion)) - time(rowTime(a.discussion)),
      ),
  })).filter((entry) => entry.rows.length > 0);
}

/** Needs you's count for the room: discussions that wait for the user. */
export const needsYouCount = (discussions: readonly DiscussionSummary[], shells: Shells) =>
  discussions.filter((discussion) => !!pendingRequest(discussion, shells)).length;

// ---- Copy ----

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** "now", "8:58 PM", "Mon", "Nov 28": the time column of a discussion row. */
export function rowStamp(at: string | null | undefined, now: number): string {
  const ms = time(at);
  if (!ms) return "";
  const date = new Date(ms);
  const today = new Date(now);
  if (now - ms < MINUTE && now >= ms - MINUTE) return t("words.now");
  if (date.toDateString() === today.toDateString()) return fmt.date(date, "time");
  if (now - ms < 6 * DAY) return date.toLocaleDateString(getLocale(), { weekday: "short" });
  return fmt.date(date, "monthDay");
}

/** "just now", "4 min ago", "3 h ago", "2 d ago". */
export function ago(at: string | null | undefined, now: number): string {
  const ms = time(at);
  if (!ms) return "";
  const gap = Math.max(0, now - ms);
  if (gap < MINUTE) return t("discuss.justNow");
  if (gap < HOUR) return t("discuss.minAgo", { n: Math.floor(gap / MINUTE) });
  if (gap < DAY) return t("discuss.hAgo", { n: Math.floor(gap / HOUR) });
  return t("discuss.dAgo", { n: Math.floor(gap / DAY) });
}

/** "3 min", "20 s": how long a bot has been at it. */
export function elapsed(since: string | null | undefined, now: number): string {
  const ms = time(since);
  if (!ms) return "";
  const gap = Math.max(0, now - ms);
  if (gap < MINUTE) return `${Math.floor(gap / 1000)} s`;
  if (gap < HOUR) return t("discuss.minShort", { n: Math.floor(gap / MINUTE) });
  return `${Math.floor(gap / HOUR)} h`;
}

export const repliesLabel = (count: number) => t("discuss.replies", { count });

/** The line under the title in the channel's card: "12 replies · last 4 min ago", "3 replies · muted". */
export function cardMeta(discussion: DiscussionSummary, now: number): string {
  if (discussion.follow === "muted") return t("discuss.muted", { replies: repliesLabel(discussion.replies) });
  const last = ago(discussion.lastActivityAt, now);
  return last && discussion.replies > 0
    ? t("discuss.last", { replies: repliesLabel(discussion.replies), last })
    : repliesLabel(discussion.replies);
}

/** "Atlas and Dev", "Atlas, Dev and Pesquisa". */
export function joinNames(names: readonly string[]): string {
  if (names.length <= 1) return names[0] ?? "";
  // "A, B and C" ("A, B e C" in Portuguese): the English has no comma before the "and".
  return getLocale() === "en" ? `${names.slice(0, -1).join(", ")} and ${names.at(-1)}` : fmt.list(names);
}

/** "Resolved by Atlas · Mon 4:20 PM". */
export function resolvedHeadline(
  state: Extract<DiscussionState, { state: "resolved" }>,
  nameOf: (slug: string) => string,
): string {
  const who = state.by.kind === "bot" ? nameOf(state.by.slug) : t("discuss.you");
  const when = new Date(Date.parse(state.at));
  const stamp = Number.isNaN(when.getTime())
    ? ""
    : ` · ${when.toLocaleDateString(getLocale(), { weekday: "short" })} ${when.toLocaleTimeString(getLocale(), { hour: "numeric", minute: "2-digit" })}`;
  return t("discuss.resolvedBy", { who, stamp });
}

// ---- The channel's timeline ----

type TurnLike = { id: string; at: string; runs: readonly { slug: string; runId: string | null }[] };
type LineLike = { runId: string };

/**
 * Where each discussion's card goes: under the reply the discussion hangs from (`anchor`), found by the run that turn
 * gave that bot. A discussion with no anchor, or whose reply is not on screen (not loaded yet, or it passed), is a
 * card of its own at the time it was opened.
 */
export function placeDiscussions(
  discussions: readonly DiscussionSummary[],
  turns: readonly TurnLike[],
  lines: readonly LineLike[],
): { byRun: Map<string, DiscussionSummary[]>; loose: DiscussionSummary[] } {
  const shown = new Set(lines.map((line) => line.runId));
  const byRun = new Map<string, DiscussionSummary[]>();
  const loose: DiscussionSummary[] = [];
  for (const discussion of discussions.toSorted((a, b) => time(a.openedAt) - time(b.openedAt))) {
    const runId = discussion.anchor
      ? turns
          .find((turn) => turn.id === discussion.anchor!.turnId)
          ?.runs.find((run) => run.slug === discussion.anchor!.slug)?.runId
      : null;
    if (runId && shown.has(runId)) byRun.set(runId, [...(byRun.get(runId) ?? []), discussion]);
    else loose.push(discussion);
  }
  return { byRun, loose };
}

/** A join the channel still shows: one that was taken back leaves no line. Placed just before the message that brought the bot. */
export function visibleJoins(
  joins: readonly JoinSummary[],
  turns: readonly { id: string; at: string }[],
): (JoinSummary & { at: string })[] {
  return joins
    .filter((join) => join.undoneAt === null)
    .map((join) => {
      const turn = turns.find((candidate) => candidate.id === join.turnId);
      // The line reads before the message that brought the bot in: join it a tick earlier.
      const at = turn ? new Date(Math.max(0, time(turn.at) - 1)).toISOString() : join.at;
      return { ...join, at };
    });
}

// ---- From one bot to another ----

type Named = { slug: string; name: string };
/** Where one bot's @mention brought another in: `from` said it, at `at`, and `to` answered or is answering. */
export type Handoff<Member extends Named> = { id: string; at: string; from: Member; to: Member };

/** The passes from one bot to another, from the runs a reply's @mention started and the reply that names who runs. */
export function handoffs<Member extends Named>(
  members: readonly Member[],
  turns: readonly { id: string; runs?: readonly { slug: string; runId: string | null; viaBot?: boolean }[] }[],
  lines: readonly { runId: string; member: Member; text: string; at: string }[],
): Handoff<Member>[] {
  const byRun = new Map(lines.map((line) => [line.runId, line]));
  const names = [...members.map((member) => member.name), "everyone"];
  return turns.flatMap(({ id, runs = [] }) =>
    runs.flatMap((run, index) => {
      const to = run.viaBot && run.runId ? members.find((member) => member.slug === run.slug) : undefined;
      if (!to) return [];
      const said = runs
        .slice(0, index)
        .flatMap((earlier) => (earlier.runId && earlier.slug !== run.slug ? (byRun.get(earlier.runId) ?? []) : []))
        .findLast((line) => {
          const named = mentionsInText(line.text, names, "anywhere");
          return [to.name, "all", "everyone"].some((name) => named.includes(name));
        });
      return said ? [{ id: `handoff:${id}:${run.runId}`, at: said.at, from: said.member, to }] : [];
    }),
  );
}

// ---- The composer's activity strip ----

export type ActivityRow = {
  key: string;
  slug: string;
  /** Where it works: "#infra" for the channel, the title for a discussion. */
  place: { kind: "channel" } | { kind: "discussion"; id: string; title: string };
  state: "working" | "waiting";
  since: string | null;
  joined: boolean;
};

const RUNNING = new Set(["preparing", "queued", "starting", "running"]);

type ActivityShell = Pick<
  ThreadShell,
  | "pendingRuntimeRequest"
  | "activityRunStatus"
  | "status"
  | "activityRunStartedAt"
  | "latestRunStartedAt"
  | "latestRunCompletedAt"
>;

/**
 * Every bot that is at work: in the channel or in one of its discussions. One row per bot and place, so a bot at work
 * in two places shows twice. A bot that waits for the user is "waiting", not "working".
 */
export function activityRows({
  members,
  discussions,
  shells,
  joinedSlugs = [],
}: {
  members: readonly { slug: string; threadId: string | null }[];
  discussions: readonly Pick<DiscussionSummary, "id" | "title" | "members" | "state">[];
  shells: WorkShells;
  joinedSlugs?: readonly string[];
}): ActivityRow[] {
  const rows: ActivityRow[] = [];
  const read = (slug: string, threadId: string | null, place: ActivityRow["place"]) => {
    const shell = threadId ? shells[threadId] : undefined;
    if (!shell) return;
    const status = shell.activityRunStatus ?? shell.status;
    const waiting = !!shell.pendingRuntimeRequest || status === "waiting";
    if (!waiting && !(status && RUNNING.has(status))) return;
    rows.push({
      key: `${slug}:${place.kind === "channel" ? "channel" : place.id}`,
      slug,
      place,
      state: waiting ? "waiting" : "working",
      since: shell.activityRunStartedAt ?? shell.latestRunStartedAt ?? null,
      joined: joinedSlugs.includes(slug),
    });
  };
  for (const member of members) read(member.slug, member.threadId, { kind: "channel" });
  for (const discussion of discussions) {
    if (isResolved(discussion)) continue;
    for (const member of discussion.members)
      read(member.slug, member.threadId, { kind: "discussion", id: discussion.id, title: discussion.title });
  }
  return rows;
}

/** What a row says a bot is doing: "answering in #infra", "working in “Server update”", "waiting for you". */
export function activityText(row: Pick<ActivityRow, "place" | "state">, channelName: string): string {
  if (row.state === "waiting") return t("discuss.waiting");
  return row.place.kind === "channel"
    ? t("discuss.answering", { channel: channelName })
    : t("discuss.working", { title: row.place.title });
}

/** The member line of the room panel and the picker: what it is doing, else Ready, Not ready or Unavailable. */
export function memberStatus(
  member: { slug: string; status: "pending" | "ready" | "unavailable" },
  rows: readonly ActivityRow[],
  channelName: string,
): { text: string; live: boolean } {
  if (member.status === "unavailable") return { text: t("words.unavailable"), live: false };
  // Waiting for the user outranks working: it is what the person has to act on.
  const mine = rows
    .filter((row) => row.slug === member.slug)
    .toSorted((a, b) => Number(b.state === "waiting") - Number(a.state === "waiting"));
  if (mine[0]) return { text: capital(activityText(mine[0], channelName)), live: true };
  return { text: member.status === "pending" ? t("words.notReady") : t("words.ready"), live: false };
}

/** What a member's face acts out in the room panel: waiting outranks working, like the line beside it. */
export function memberFaceStatus(slug: string, rows: readonly ActivityRow[]): "waiting" | "working" | "idle" {
  const mine = rows.filter((row) => row.slug === slug);
  return mine.some((row) => row.state === "waiting") ? "waiting" : mine.length ? "working" : "idle";
}

const capital = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

/**
 * The strip above the composer. With two or more bots at work it is one row each; otherwise one sentence about
 * everybody: "Atlas is answering in #infra · Dev is idle", "Atlas and Dev are here and ready".
 */
export function presenceLine(
  members: readonly { slug: string; name: string }[],
  rows: readonly ActivityRow[],
  channelName: string,
): string {
  if (members.length === 0) return "";
  if (rows.length === 0)
    return members.length === 1
      ? t("discuss.oneHere", { name: members[0].name })
      : t("discuss.manyHere", { names: joinNames(members.map((member) => member.name)) });
  return members
    .map((member) => {
      const row = rows.find((candidate) => candidate.slug === member.slug);
      return t("discuss.isDoing", {
        name: member.name,
        activity: row ? activityText(row, channelName) : t("discuss.idle"),
      });
    })
    .join(" · ");
}

// ---- The @ picker ----

export type RoomMentionBot = MentionBot & { outside?: boolean };

/** The picker's two sections, in the order they are shown and walked with the arrow keys. */
export function sectionedSuggestions(
  query: string,
  inRoom: readonly RoomMentionBot[],
  outside: readonly RoomMentionBot[],
): { inRoom: RoomMentionBot[]; outside: RoomMentionBot[]; all: RoomMentionBot[] } {
  const members = mentionSuggestions(query, [...inRoom]) as RoomMentionBot[];
  const others = mentionSuggestions(query, [...outside]) as RoomMentionBot[];
  return { inRoom: members, outside: others, all: [...members, ...others] };
}

/** Bots that can be @-mentioned into the room: not in it, not hidden, and not an adopted project (those cannot join a room). */
export function outsideBots(
  bots: readonly (MentionBot & { adopted?: boolean })[],
  memberSlugs: readonly string[],
): RoomMentionBot[] {
  const inside = new Set(memberSlugs);
  return bots
    .filter((bot) => !bot.adopted && !bot.hidden && !inside.has(bot.slug))
    .map((bot) => ({ ...bot, outside: true }));
}
