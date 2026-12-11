// The one search source of the All chats page and the ⌘K dialog (delivery 5). It is T3's own search, called from
// the browser: titles are matched in memory, message text by `orchestration.searchThreads` (one call for every bot),
// and files by `projects.searchEntries` / `projects.searchContents` (one call per bot, a few at a time). A source that
// fails is reported and never hides the others. docs/internals.md ("Chat search") records why there is no gateway endpoint.

import { withoutChatRefMarkup } from "./chatRefs.ts";
import { roomSnippetWords } from "../../../../server/room-preamble.mts";
import { t } from "../i18n.ts";

/** What T3 answers for a message hit. `source`: whose message it is. */
export type MessageMatch = {
  threadId: string;
  projectId: string;
  snippet: string;
  messageId?: string;
  source?: "user" | "assistant";
};
/** All the message hits of one chat, in T3's order. */
export type ChatHit = { threadId: string; projectId: string; count: number; matches: MessageMatch[] };
export type FileHit = { botSlug: string; path: string; line: { number: number; text: string } | null };
export type SearchFailure = { source: "messages" | "files"; botSlug?: string; message: string };
export type SearchCall = (tag: string, payload: unknown, options?: { timeoutMs?: number }) => Promise<unknown>;
export type SearchWorkspace = { slug: string; name: string; workspaceRoot: string };

export const MIN_QUERY = 2;
export const MAX_QUERY = 200;
/** T3 caps the message hits it returns; a chat count that reaches this is a lower bound. */
export const MESSAGE_LIMIT = 50;
const FILE_LIMIT = 20;
const CONTENT_LIMIT = 5;
const DEADLINE_MS = 8_000;
const FILE_POOL = 3;

/** A query worth searching: trimmed, cut to the length T3 takes, and long enough. Null otherwise. */
export function searchQuery(text: string) {
  const query = text.trim().slice(0, MAX_QUERY).trim();
  return query.length >= MIN_QUERY ? query : null;
}

type Folded = { text: string; starts: number[]; ends: number[] };

/** Lowercase and accent-blind, remembering where each folded character came from so a match maps back to the original. */
export function fold(text: string): Folded {
  let folded = "";
  const starts: number[] = [];
  const ends: number[] = [];
  for (let at = 0; at < text.length;) {
    const char = String.fromCodePoint(text.codePointAt(at)!);
    const next = at + char.length;
    const piece = char.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
    for (let i = 0; i < piece.length; i++) {
      starts.push(at);
      ends.push(next);
    }
    folded += piece;
    at = next;
  }
  return { text: folded, starts, ends };
}

const squash = (text: string) => text.replace(/\s+/g, " ").trim();

/** The words of a query, folded and without repeats. */
export function queryTerms(query: string) {
  return [...new Set(fold(squash(query)).text.split(" ").filter(Boolean))];
}

function occurrences(haystack: string, needle: string): [number, number][] {
  const found: [number, number][] = [];
  if (!needle) return found;
  for (let at = haystack.indexOf(needle); at >= 0; at = haystack.indexOf(needle, at + needle.length)) {
    found.push([at, at + needle.length]);
  }
  return found;
}

/**
 * The ranges of `text` the query matches: the whole phrase when it occurs, else every word of it. Offsets are in the
 * original text, sorted, without overlaps.
 */
export function matchRanges(text: string, query: string): [number, number][] {
  const source = fold(text);
  const phrase = occurrences(source.text, fold(squash(query)).text);
  const found = phrase.length ? phrase : queryTerms(query).flatMap((term) => occurrences(source.text, term));
  const merged: [number, number][] = [];
  for (const [from, to] of found
    .map(([a, b]) => [source.starts[a]!, source.ends[b - 1]!] as [number, number])
    .toSorted((a, b) => a[0] - b[0])) {
    const last = merged.at(-1);
    if (last && from <= last[1]) last[1] = Math.max(last[1], to);
    else merged.push([from, to]);
  }
  return merged;
}

export type Segment = { text: string; match: boolean };

/** The text cut into plain and matching pieces, for a `<mark>`. */
export function highlight(text: string, query: string): Segment[] {
  const segments: Segment[] = [];
  let at = 0;
  for (const [from, to] of matchRanges(text, query)) {
    if (from > at) segments.push({ text: text.slice(at, from), match: false });
    segments.push({ text: text.slice(from, to), match: true });
    at = to;
  }
  if (at < text.length) segments.push({ text: text.slice(at), match: false });
  return segments.length ? segments : [{ text, match: false }];
}

/** One line around the first match: whitespace squashed, cut at word edges, with an ellipsis where text was dropped. */
export function excerpt(text: string, query: string, radius = 60) {
  const line = squash(text);
  const first = matchRanges(line, query)[0];
  if (!first) return line.length > radius * 2 ? `${line.slice(0, radius * 2).trimEnd()}…` : line;
  let from = Math.max(0, first[0] - radius);
  let to = Math.min(line.length, first[1] + radius);
  if (from > 0) {
    const space = line.indexOf(" ", from);
    if (space >= 0 && space < first[0]) from = space + 1;
  }
  if (to < line.length) {
    const space = line.lastIndexOf(" ", to);
    if (space > first[1]) to = space;
  }
  return `${from > 0 ? "…" : ""}${line.slice(from, to)}${to < line.length ? "…" : ""}`;
}

/** Whether every word of the query is in the title. */
export function titleMatches(title: string, query: string) {
  const folded = fold(title).text;
  const terms = queryTerms(query);
  return terms.length > 0 && terms.every((term) => folded.includes(term));
}

/** T3's message hits folded per chat, in the order each chat first appeared. */
export function foldHits(matches: readonly MessageMatch[]): ChatHit[] {
  const byThread = new Map<string, ChatHit>();
  for (const match of matches) {
    const hit = byThread.get(match.threadId) ?? {
      threadId: match.threadId,
      projectId: match.projectId,
      count: 0,
      matches: [],
    };
    hit.count++;
    hit.matches.push(match);
    byThread.set(match.threadId, hit);
  }
  return [...byThread.values()];
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null;
const failure = (error: unknown) =>
  error instanceof Error && error.message ? error.message : t("words.searchUnavailable");

/**
 * The threads whose user messages are a room's framed prompts, from the room list: `RoomSummary.threadIds`, plus the
 * current members' threads, which a summary patch can update before `threadIds` is fetched again.
 */
export function roomThreadsOf(
  rooms: Readonly<Record<string, { threadIds?: string[]; members?: readonly { threadId: string | null }[] }>>,
): ReadonlySet<string> {
  return new Set(
    Object.values(rooms).flatMap((room) => [
      ...(room.threadIds ?? []),
      ...(room.members ?? []).flatMap((member) => (member.threadId ? [member.threadId] : [])),
    ]),
  );
}

/**
 * Message text, across every bot. Never throws: a failure comes back in `failures`. `roomThreads`: the room member
 * threads, whose user messages show only the person's words.
 */
export async function searchMessages(call: SearchCall, query: string, roomThreads: ReadonlySet<string> = new Set()) {
  try {
    const answer = await call(
      "orchestration.searchThreads",
      { query, limit: MESSAGE_LIMIT },
      { timeoutMs: DEADLINE_MS },
    );
    const rows = isRecord(answer) && Array.isArray(answer.matches) ? answer.matches : [];
    const matches = rows.filter(
      (row): row is MessageMatch =>
        isRecord(row) &&
        typeof row.threadId === "string" &&
        typeof row.projectId === "string" &&
        typeof row.snippet === "string",
    );
    // A snippet can land inside a room member's framed prompt or an @conversation block: show the person's words, and
    // drop a hit that has none left.
    const shown = matches.map((match) => {
      const framed = match.source === "user" && roomThreads.has(match.threadId);
      return { ...match, snippet: withoutChatRefMarkup(framed ? roomSnippetWords(match.snippet) : match.snippet) };
    });
    return { matches: shown.filter((match) => match.snippet.trim() !== ""), failures: [] as SearchFailure[] };
  } catch (error) {
    return {
      matches: [] as MessageMatch[],
      failures: [{ source: "messages", message: failure(error) }] as SearchFailure[],
    };
  }
}

async function botFiles(call: SearchCall, bot: SearchWorkspace, query: string) {
  const [names, contents] = await Promise.allSettled([
    call(
      "projects.searchEntries",
      { cwd: bot.workspaceRoot, query, limit: FILE_LIMIT, kind: "file" },
      { timeoutMs: DEADLINE_MS },
    ),
    call(
      "projects.searchContents",
      { cwd: bot.workspaceRoot, query, limit: CONTENT_LIMIT, caseSensitive: false, wholeWord: false, useRegex: false },
      { timeoutMs: DEADLINE_MS },
    ),
  ]);
  const hits = new Map<string, FileHit>();
  if (names.status === "fulfilled" && isRecord(names.value) && Array.isArray(names.value.entries)) {
    for (const entry of names.value.entries) {
      if (isRecord(entry) && typeof entry.path === "string" && entry.kind === "file") {
        hits.set(entry.path, { botSlug: bot.slug, path: entry.path, line: null });
      }
    }
  }
  if (contents.status === "fulfilled" && isRecord(contents.value) && Array.isArray(contents.value.matches)) {
    for (const match of contents.value.matches) {
      if (!isRecord(match) || typeof match.path !== "string" || typeof match.lineNumber !== "number") continue;
      const line = { number: match.lineNumber, text: squash(String(match.lineContent ?? "")) };
      const known = hits.get(match.path);
      if (known) known.line ??= line;
      else hits.set(match.path, { botSlug: bot.slug, path: match.path, line });
    }
  }
  // Both reads failing is the bot's failure; one of them failing leaves the other's answer.
  if (names.status === "rejected" && contents.status === "rejected") throw names.reason;
  return [...hits.values()];
}

/** File names and the lines inside files, a few bots at a time. Never throws: a bot that fails is named in `failures`. */
export async function searchFiles(call: SearchCall, bots: readonly SearchWorkspace[], query: string) {
  const files: FileHit[] = [];
  const failures: SearchFailure[] = [];
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(FILE_POOL, bots.length) }, async () => {
      while (next < bots.length) {
        const bot = bots[next++]!;
        try {
          files.push(...(await botFiles(call, bot, query)));
        } catch (error) {
          failures.push({ source: "files", botSlug: bot.slug, message: failure(error) });
        }
      }
    }),
  );
  return { files, failures };
}
