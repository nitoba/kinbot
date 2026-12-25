// What the Memory tab, the chat chips and the gateway share about reviewing what a bot remembers (issue #66, boards
// `17 · Memory`). A bot saves on its own; only what came from outside (a web page, an email, a file it downloaded or was
// given) waits for the person's "Keep it?"; every memory carries where it came from; what the person wrote is locked.
// Pure, so the page and the gateway read a line, a day and a source the same way.

/** `auto` saves on its own and asks only about outside content; `ask-all` asks about every new memory; `off` learns nothing new. */
export type MemoryMode = "auto" | "ask-all" | "off";
export const MEMORY_MODES: readonly MemoryMode[] = ["auto", "ask-all", "off"];

export type MemorySettings = {
  mode: MemoryMode;
  /** "Remembered 1 thing · See" and "Wants to keep 1 thing from a web page · Review" at the end of a turn. */
  showInChat: boolean;
};
export const DEFAULT_MEMORY_SETTINGS: MemorySettings = Object.freeze({ mode: "auto", showInChat: true });

export function parseMemorySettings(value: unknown): MemorySettings {
  const found = (value && typeof value === "object" ? value : {}) as Record<string, unknown>;
  return {
    mode: MEMORY_MODES.includes(found.mode as MemoryMode) ? (found.mode as MemoryMode) : DEFAULT_MEMORY_SETTINGS.mode,
    showInChat: typeof found.showInChat === "boolean" ? found.showInChat : DEFAULT_MEMORY_SETTINGS.showInChat,
  };
}

/** What kind of outside content a memory came from. The words are the person's: "a web page", "an email", "a file". */
export type OutsideKind = "web" | "email" | "file" | "other";

/**
 * Where a memory came from. `chat` and `routine` are the person's own conversation or schedule; `outside` is content a bot
 * read (and the only kind that waits for a yes); `owner` is what the person wrote or edited; `earlier` is a line that was in
 * the file before reviews existed; `unknown` is a save the gateway couldn't tie to anything, which is asked about too.
 */
export type MemorySourceKind = "chat" | "routine" | "outside" | "owner" | "earlier" | "unknown";

export type MemorySource = {
  kind: MemorySourceKind;
  outside?: OutsideKind;
  /** "Production server" (a chat), "Weekly finance check" (a routine), "hetzner.com" (a page), "invoice.pdf" (a file). */
  label: string;
  url?: string | null;
  fileName?: string | null;
  threadId?: string | null;
  messageId?: string | null;
  /** What was said where this came from, as the gateway read it, never as the bot described it. */
  quote?: string | null;
  quoteAt?: string | null;
  /** Whose words the quote are: the person's, or a page's, an email's, a file's. */
  quoteBy?: "you" | "outside" | null;
  /** Why it waits for a yes, worked out by the gateway: "This chat read evil.test 40 turns ago." */
  why?: string | null;
  /** It is saved on another of the person's computers, and came from there. */
  elsewhere?: true;
};

export type MemoryAuthor = "owner" | "bot" | "earlier";
/**
 * `pending` waits for "Keep it?"; `forgotten` and `declined` are kept only so the same line isn't saved or asked again; `removed`
 * is a line the bot took out of its own file (a tidy-up), which is not a "no" and doesn't stop it being saved later.
 */
export type MemoryStatus = "active" | "pending" | "forgotten" | "declined" | "removed";
export type MemoryGroup = "you" | "work" | "people";
export const MEMORY_GROUPS: readonly MemoryGroup[] = ["you", "work", "people"];
export const MEMORY_GROUP_LABELS: Readonly<Record<MemoryGroup, string>> = {
  you: "You",
  work: "Work",
  people: "People",
};

export type MemoryEntry = {
  id: string;
  text: string;
  /** A short name for a fact ("Time zone"), when the bot gave one. */
  label: string | null;
  /** What About you shows beside the label ("Only after 6 PM"), when the bot gave one. */
  value?: string | null;
  group: MemoryGroup | null;
  author: MemoryAuthor;
  status: MemoryStatus;
  source: MemorySource;
  /** What a person's edit replaced: the source it had before it became theirs. */
  from?: MemorySource | null;
  createdAt: string;
  updatedAt: string;
  forgottenAt?: string | null;
  /** Of one that waits: when it was saved on another computer (`server/memory-sync-lines.mts`). */
  heard?: number;
  /** Of one that was saved here: when another computer took it out. */
  takenOut?: number;
  /** The T3 run that saved it, so a turn can say "Remembered 1 thing". */
  runId?: string | null;
  /** `shared`: a fact for every bot, kept in the shared memory file instead of this bot's own. */
  scope?: "shared" | null;
  /**
   * Of a bot whose memory is in two parts (`server/own-memory.mts`): known to be for everybody, because it came from a room, or because
   * the owner said so. One without it in the common memory goes to the owner's.
   */
  common?: true;
  /** Told only to the server's owner, of such a bot: whose this is. */
  side?: MemorySide;
};
/** `mine`: only the owner's own conversations hear it. `common`: everybody who talks to the bot may. */
export type MemorySide = "mine" | "common";

/** Somebody besides the owner who reaches a bot, and through what. */
export type MemoryReader = {
  id: string;
  name: string;
  color: string | null;
  /** The rooms they read it in, by name; whether they may talk to it alone; whether they manage it (and see what is common). */
  rooms: string[];
  alone: boolean;
  manages: boolean;
};
/** How a bot's memory is split, for the owner's Memory tab. Absent where it is one. */
export type MemorySplit = {
  /** `separating` and `joining` are on their way; `failed` stopped on it, and nobody's conversation has any of it until it goes on. */
  phase: "separating" | "separate" | "joining" | "failed";
  /** It is being put together: with `failed`, that is what stopped. */
  joining?: boolean;
  at: string;
  /** Who came in when it was split. */
  who: string[];
  readers: MemoryReader[];
  /** The card with what went where is still to be seen to. */
  card: boolean;
  counts: { mine: number; common: number };
  /** Nobody else reaches the bot now, and the owner hasn't said to leave it in two. */
  alone: boolean;
};

/** What the person wrote is locked: no bot and no cleanup changes it. Editing a bot's memory makes it theirs. */
export const isLocked = (entry: Pick<MemoryEntry, "author" | "status">) => entry.author === "owner";

export const MEMORY_TEXT_MAX = 300;
export const MEMORY_LABEL_MAX = 40;
/** How long the Undo toast lasts. */
export const MEMORY_UNDO_MS = 8_000;
/** More than this waiting and a bot is told to stop asking until the person has answered. */
export const MAX_PENDING = 25;

/** One line of a memory file, without its bullet, its marker or extra spaces: what two lines are compared by. */
export function lineKey(line: string): string {
  return line
    .replace(/<!--\s*yours\s*-->/giu, "")
    .replace(/^\s*(?:[-*+]|\d+[.)])\s+/u, "")
    .replace(/\s+/gu, " ")
    .trim()
    .normalize("NFC");
}

/** A memory as one line of the bot's file. The person's carry a marker the bot is told never to touch. */
export const OWNER_MARK = "<!-- yours -->";
export const entryLine = (entry: Pick<MemoryEntry, "text" | "author">) =>
  `- ${entry.text}${entry.author === "owner" ? ` ${OWNER_MARK}` : ""}`;

/** Collapse whatever a bot or a person typed into one line a file can hold. */
export function cleanMemoryText(value: unknown): string {
  return typeof value === "string"
    ? value
        .replace(/\s+/gu, " ")
        .trim()
        .replace(/^[-*+]\s+/u, "")
    : "";
}

export type MemoryStats = {
  /** Active memories. */
  remembered: number;
  /** Of those, what the person wrote. */
  writtenByYou: number;
  /** Waiting for "Keep it?". */
  pending: number;
  /** When the last active one was saved. */
  lastAt: string | null;
};

export function memoryStats(entries: readonly MemoryEntry[]): MemoryStats {
  const active = entries.filter((entry) => entry.status === "active");
  const last = active.reduce<string | null>(
    (best, entry) => (!best || entry.createdAt > best ? entry.createdAt : best),
    null,
  );
  return {
    remembered: active.length,
    writtenByYou: active.filter(isLocked).length,
    pending: entries.filter((entry) => entry.status === "pending").length,
    lastAt: last,
  };
}

/** What `GET /api/bots/:slug/memory/review` answers: everything the tab draws, in one read. */
export type MemoryReview = {
  settings: MemorySettings;
  /** Active, pending and, for a short while, forgotten entries, newest first. */
  entries: MemoryEntry[];
  stats: MemoryStats;
  /** A change counter, so a tab can tell another device changed something. */
  revision: number;
  /** Only to the server's owner, of a bot whose memory is in two parts: then each entry says its side. */
  split?: MemorySplit;
  /** Only to the server's owner: the linked computers that keep this bot's memory to themselves, by name. */
  elsewhere?: string[];
  /** Only to the server's owner: nothing of this bot's memory goes to the linked computers or comes from them, though it is one again. */
  onlyHere?: boolean;
};

export type MemoryReviewEvent = {
  slug: string;
  /** What happened, for the Undo toast and the chat chip. */
  action:
    "saved" | "pending" | "kept" | "declined" | "forgotten" | "restored" | "edited" | "added" | "settings" | "synced";
  id?: string | null;
  text?: string | null;
};

/** A turn's memories for its chat chips: what was saved, and what waits, from which kind of source. */
export type MemoryTurnSummary = {
  saved: { id: string; text: string }[];
  pending: { id: string; text: string; outside: OutsideKind | null }[];
};

/** "a web page", "an email", "a file", "outside content": what the "Wants to keep" chip says it came from. */
export function outsideWords(kind: OutsideKind | null | undefined): string {
  switch (kind) {
    case "web":
      return "a web page";
    case "email":
      return "an email";
    case "file":
      return "a file";
    default:
      return "outside content";
  }
}

/** The title of the amber card: "Atlas read this on a web page. Keep it?" */
export function keepItTitle(name: string, kind: OutsideKind | null | undefined): string {
  return `${name} read this ${kind === "email" ? "in an email" : kind === "file" ? "in a file" : kind === "web" ? "on a web page" : "outside the chat"}. Keep it?`;
}

/** The phone's short title: "From a web page · keep it?" */
export function keepItShort(kind: OutsideKind | null | undefined): string {
  return `From ${outsideWords(kind)} · keep it?`;
}

const DAY = 86_400_000;

const startOf = (date: Date) => new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();

/** Which day a timestamp belongs to, as the timeline names them: Today, Yesterday, a weekday inside the week, a date after. */
export function dayLabel(iso: string, now: Date = new Date(), locale?: string): string {
  const at = new Date(iso);
  if (Number.isNaN(at.getTime())) return "Earlier";
  const gap = Math.round((startOf(now) - startOf(at)) / DAY);
  if (gap <= 0) return "Today";
  if (gap === 1) return "Yesterday";
  if (gap < 7) return at.toLocaleDateString(locale, { weekday: "long" });
  return at.toLocaleDateString(locale, {
    month: "short",
    day: "numeric",
    ...(at.getFullYear() !== now.getFullYear() ? { year: "numeric" } : {}),
  });
}

/** Entries grouped under their day, keeping the order they came in. */
export function groupByDay<T extends { createdAt: string }>(
  items: readonly T[],
  now: Date = new Date(),
  locale?: string,
): { day: string; items: T[] }[] {
  const groups: { day: string; items: T[] }[] = [];
  for (const item of items) {
    const day = dayLabel(item.createdAt, now, locale);
    const last = groups.at(-1);
    if (last && last.day === day) last.items.push(item);
    else groups.push({ day, items: [item] });
  }
  return groups;
}

/** A lower-case, accent-free form, so a search finds "Florianópolis" by "florianopolis". */
export const foldText = (value: string) => value.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();

export function matchesQuery(entry: Pick<MemoryEntry, "text" | "label" | "source">, query: string): boolean {
  const needle = foldText(query.trim());
  if (!needle) return true;
  return foldText([entry.text, entry.label ?? "", entry.source.label, entry.source.quote ?? ""].join(" \n ")).includes(
    needle,
  );
}

/** "now", "2 min", "3 h", "4 days": how long ago, in the short words the hero uses ("2 min since the last one"). */
export function agoWords(iso: string | null | undefined, now: number = Date.now()): string {
  const then = iso ? Date.parse(iso) : NaN;
  if (Number.isNaN(then)) return "";
  const minutes = Math.max(0, Math.round((now - then) / 60_000));
  if (minutes < 1) return "under a minute";
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours} h`;
  const days = Math.round(hours / 24);
  return `${days} ${days === 1 ? "day" : "days"}`;
}

/** The part of a source's address a person reads: "hetzner.com/cloud/…/dedicated-vcpu-limits". */
export function shortUrl(url: string, max = 44): string {
  try {
    const parsed = new URL(url);
    const host = parsed.host.replace(/^www\./u, "");
    const parts = parsed.pathname.split("/").filter(Boolean);
    const tail = parts.length > 2 ? `${parts[0]}/…/${parts.at(-1)}` : parts.join("/");
    const whole = tail ? `${host}/${tail}` : host;
    return whole.length > max ? `${whole.slice(0, max - 1)}…` : whole;
  } catch {
    return url.length > max ? `${url.slice(0, max - 1)}…` : url;
  }
}

/** The one line under a memory: "Chat · Production server", "Routine · Weekly finance check", "hetzner.com", "You". */
export function sourceLine(source: MemorySource): string {
  switch (source.kind) {
    case "chat":
      return `Chat · ${source.label}`;
    case "routine":
      return `Routine · ${source.label}`;
    case "outside":
      return `${source.outside === "email" ? "Email" : source.outside === "file" ? "File" : "Web"} · ${source.label}`;
    case "owner":
      return "You wrote this";
    case "earlier":
      return "Earlier notes";
    default:
      return source.label || "A conversation";
  }
}

/** A value reads as a value, not a sentence: "Florianópolis, Tue and Thu", with no period at the end. */
const bare = (value: string) => value.replace(/(?<!\.)\.\s*$/u, "").trim();

/** What a named fact says beside its name: "Time zone is America/São Paulo." under "Time zone" reads "America/São Paulo.". */
export function factValue(entry: Pick<MemoryEntry, "text" | "label"> & { value?: string | null }): string {
  if (entry.value?.trim()) return bare(entry.value);
  const label = entry.label?.trim();
  if (!label || !foldText(entry.text).startsWith(foldText(label))) return bare(entry.text);
  const rest = entry.text
    .slice(label.length)
    .replace(/^\s*(?:[:\-–—]|\b(?:is|are|=)\b)\s*/iu, "")
    .trim();
  return bare(rest ? `${rest[0]!.toUpperCase()}${rest.slice(1)}` : entry.text);
}
