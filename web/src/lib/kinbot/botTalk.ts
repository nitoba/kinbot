// "who works with whom", the data shape (delivery 7). Everything the map says about two bots talking comes from
// one list of `Exchange`s, and `talkEdges` turns that list into lines and counts over a time range. No store and no
// network, so the rules are testable on their own; the calls are in `botTalkApi.ts` and the hook in `useBotTalk.ts`.
//
// What counts as bot-to-bot work today, and what does not:
//
//  counted
//   message     a bot's agent sent a message into another bot's main conversation (`t3_thread_send`). The gateway reads
//               it from the receiver's thread and keeps its time (`server/bot-talk.mts`, GET /api/bot-talk). This is
//               also how one bot delegates a task to another. The title is the sending thread's, when it has a real one.
//   discussion  a bot opened a discussion in a room and brought other bots in (`DiscussionSummary.openedBy` and
//               `members`): one exchange from the opener to each other participant, at the time it opened.
//   roundtable  two bots both replied to the same user message in a roundtable room, where each reply is read by the
//               bots after it: one exchange per pair per message. A panel room answers in parallel, nobody reads anyone,
//               so it is not an exchange.
//
//  not counted, because nothing records it as bot-to-bot
//   - Panel rooms: members answer the user side by side.
//   - A discussion the user opened, or the replies inside any discussion (the discussion's own record doesn't say who
//     answered whom).
//   - A bot's own subagents, worktrees and delegated threads: the same bot, not another one.
//   - A message sent into another bot's side chat or a chat that isn't its main conversation (the gateway reads each
//     bot's main thread only), and links to another bot's chat inside a message.
import type { DiscussionSummary } from "./roomDiscussions.ts";
import { t } from "../i18n.ts";

export type ExchangeSource = "message" | "discussion" | "roundtable";

/** One bot-to-bot exchange. `from` and `to` are bot slugs; `title` is what it was about, when something real says so. */
export type Exchange = {
  id: string;
  from: string;
  to: string;
  at: string;
  source: ExchangeSource;
  title: string | null;
};

/** What the line and the panel call each kind when an exchange has no title of its own. */
export const SOURCE_LABEL: Record<ExchangeSource, string> = {
  get message() {
    return t("botTalk.direct");
  },
  get discussion() {
    return t("words.discussion");
  },
  get roundtable() {
    return t("words.roundtable");
  },
};

const HOUR = 60 * 60 * 1000;
export type TalkRange = "24h" | "7d" | "30d";
export const TALK_RANGES: { id: TalkRange; label: string; ms: number; phrase: string }[] = [
  {
    id: "24h",
    label: "24 h",
    ms: 24 * HOUR,
    get phrase() {
      return t("botTalk.last24");
    },
  },
  {
    id: "7d",
    get label() {
      return t("botTalk.days7");
    },
    ms: 7 * 24 * HOUR,
    get phrase() {
      return t("botTalk.last7");
    },
  },
  {
    id: "30d",
    get label() {
      return t("botTalk.days30");
    },
    ms: 30 * 24 * HOUR,
    get phrase() {
      return t("botTalk.last30");
    },
  },
];
export const rangeOf = (id: TalkRange) => TALK_RANGES.find((range) => range.id === id) ?? TALK_RANGES[0];

/** A pair of bots that talked. The line is one pair ("⇆"), so `from` and `to` are in slug order, not a direction. */
export type TalkEdge = {
  from: string;
  to: string;
  count: number;
  /** The latest exchange's time. */
  lastAt: string;
  /** "a-lot" when the pair is among the range's busiest, else "talked". */
  kind: "a-lot" | "talked";
  /** What the latest exchange was about: its title, or null when nothing real names it. */
  lastTitle: string | null;
  /** The latest exchange's source, for the label when it has no title. */
  lastSource: ExchangeSource;
};

/** "Talked a lot" is at least this many exchanges and at least half of the busiest pair's count. */
export const A_LOT_MIN = 3;

const time = (at: string) => {
  const ms = Date.parse(at);
  return Number.isFinite(ms) ? ms : NaN;
};
const pairKey = (a: string, b: string) => (a < b ? `${a}\u0000${b}` : `${b}\u0000${a}`);

/**
 * The pairs that talked in the range ending at `now`, busiest first. An exchange counts once (by id), only inside
 * [now - range, now], only between two different bots both in `known` (when given). A pair with no exchange has no
 * edge: "no data" is an empty list, never a zero-count line.
 */
export function talkEdges(
  exchanges: readonly Exchange[],
  range: TalkRange,
  now: number,
  known?: ReadonlySet<string>,
): TalkEdge[] {
  const since = now - rangeOf(range).ms;
  const seen = new Set<string>();
  const pairs = new Map<string, { exchanges: Exchange[]; ms: number }>();
  for (const exchange of exchanges) {
    const ms = time(exchange.at);
    if (!(ms >= since && ms <= now) || exchange.from === exchange.to || seen.has(exchange.id)) continue;
    if (known && !(known.has(exchange.from) && known.has(exchange.to))) continue;
    seen.add(exchange.id);
    const key = pairKey(exchange.from, exchange.to);
    const pair = pairs.get(key) ?? { exchanges: [], ms: 0 };
    pair.exchanges.push(exchange);
    pair.ms = Math.max(pair.ms, ms);
    pairs.set(key, pair);
  }
  const busiest = Math.max(0, ...[...pairs.values()].map((pair) => pair.exchanges.length));
  return [...pairs.values()]
    .map(({ exchanges: list, ms }) => {
      const latest = list
        .filter((exchange) => time(exchange.at) === ms)
        .toSorted((a, b) => a.id.localeCompare(b.id))
        .at(-1)!;
      const [from, to] = [latest.from, latest.to].toSorted();
      return {
        from,
        to,
        count: list.length,
        lastAt: new Date(ms).toISOString(),
        kind: list.length >= A_LOT_MIN && list.length * 2 >= busiest ? ("a-lot" as const) : ("talked" as const),
        lastTitle: latest.title,
        lastSource: latest.source,
      };
    })
    .toSorted(
      (a, b) =>
        b.count - a.count || b.lastAt.localeCompare(a.lastAt) || `${a.from}${a.to}`.localeCompare(`${b.from}${b.to}`),
    );
}

/** The edges that touch one bot, busiest first, each with the bot on the other end. */
export function edgesOf(edges: readonly TalkEdge[], slug: string): (TalkEdge & { other: string })[] {
  return edges.flatMap((edge) =>
    edge.from === slug ? [{ ...edge, other: edge.to }] : edge.to === slug ? [{ ...edge, other: edge.from }] : [],
  );
}

// ---- Sources → exchanges ----

/** What `GET /api/bot-talk` lists (`BotMessage` on the gateway). */
export type BotTalkMessage = { id: string; from: string; to: string; at: string; threadId: string };

/**
 * A message's exchange. Its title is the sending thread's title, unless that thread is a bot's main conversation (its
 * title is the bot's own name, not a topic) or the app doesn't know it.
 */
export function messageExchanges(
  messages: readonly BotTalkMessage[],
  titleOf: (threadId: string) => string | null | undefined,
  mainThreads: ReadonlySet<string>,
): Exchange[] {
  return messages.map((message) => ({
    id: `message:${message.id}`,
    from: message.from,
    to: message.to,
    at: message.at,
    source: "message" as const,
    title: mainThreads.has(message.threadId) ? null : titleOf(message.threadId)?.trim() || null,
  }));
}

/** A discussion a bot opened: the opener brought each other participant in. A discussion the user opened has no pair. */
export function discussionExchanges(rooms: readonly { discussions?: readonly DiscussionSummary[] }[]): Exchange[] {
  const out: Exchange[] = [];
  for (const room of rooms) {
    for (const discussion of room.discussions ?? []) {
      if (discussion.openedBy.kind !== "bot") continue;
      const opener = discussion.openedBy.slug;
      for (const member of discussion.members) {
        if (member.slug === opener) continue;
        out.push({
          id: `discussion:${discussion.id}:${member.slug}`,
          from: opener,
          to: member.slug,
          at: discussion.openedAt,
          source: "discussion",
          title: discussion.title.trim() || null,
        });
      }
    }
  }
  return out;
}

/** The part of a room (`RoomView`) the roundtable reads: its mode and, per user message, how each member's part ended. */
export type RoundtableRoom = {
  id: string;
  name: string;
  settings: { mode: string };
  turns: readonly { id: string; at: string; runs: readonly { slug: string; status?: string; at?: string }[] }[];
};

/** Roundtable rooms only: every pair of members that replied to the same user message, once per message. */
export function roundtableExchanges(rooms: readonly RoundtableRoom[]): Exchange[] {
  const out: Exchange[] = [];
  for (const room of rooms) {
    if (room.settings.mode !== "roundtable") continue;
    for (const turn of room.turns) {
      const replied = turn.runs.filter((run) => run.status === "replied");
      const speakers = [...new Set(replied.map((run) => run.slug))];
      const at = (slug: string) =>
        replied
          .filter((run) => run.slug === slug)
          .map((run) => run.at ?? turn.at)
          .toSorted()
          .at(-1) ?? turn.at;
      for (let first = 0; first < speakers.length; first += 1) {
        for (let second = first + 1; second < speakers.length; second += 1) {
          const [a, b] = [speakers[first], speakers[second]];
          out.push({
            id: `roundtable:${room.id}:${turn.id}:${pairKey(a, b)}`,
            from: a,
            to: b,
            at: [at(a), at(b)].toSorted().at(-1)!,
            source: "roundtable",
            title: `#${room.name}`,
          });
        }
      }
    }
  }
  return out;
}
