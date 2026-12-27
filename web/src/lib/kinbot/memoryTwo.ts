// A bot's memory in two parts, as the owner's page holds it (docs/design/MEMORY-ORIGIN.md, part 1): what only they hear and what everybody
// may. The gateway says each memory's side (`split` in the review, server/own-memory-wire.mts); this has what the page sends and the words
// it works out, with no React.
import type { MemoryEntry, MemoryReader, MemorySide, MemorySplit } from "../../../../shared/memory-review.mts";
import { fmt, t } from "../i18n.ts";
import { memoryRequest } from "./memoryReview.ts";

export type { MemoryReader, MemorySide, MemorySplit };
/** What a bot didn't know in a room and knows with the owner alone; only the owner's page is ever told. */
export type MemoryHint = {
  slug: string;
  turnId: string;
  entry: Pick<MemoryEntry, "id" | "text">;
  readers: MemoryReader[];
};
export type SideFilter = "all" | MemorySide;

const at = (slug: string, what: string) => `/api/own-memory/${encodeURIComponent(slug)}/${what}`;
const post = (body: unknown): RequestInit => ({ method: "POST", body: JSON.stringify(body) });

export const memoryTwoApi = {
  move: (slug: string, ids: string[], to: MemorySide) =>
    memoryRequest<{ moved: string[]; already: string[] }>(at(slug, "sides"), post({ ids, to })),
  split: (slug: string, what: "seen" | "keep" | "again" | "join") =>
    memoryRequest<{ split: MemorySplit | null }>(at(slug, "split"), post({ do: what })),
  missed: (slug: string, thread: string) =>
    memoryRequest<{ missed: boolean }>(`${at(slug, "start")}?thread=${encodeURIComponent(thread)}`).then(
      (answer) => answer.missed,
    ),
  hint: (room: string) =>
    memoryRequest<{ hint: MemoryHint | null }>(`/api/own-memory-hints/${encodeURIComponent(room)}`).then(
      (answer) => answer.hint,
    ),
  notNow: (room: string, { slug, entry }: MemoryHint) =>
    memoryRequest<{ ok: true }>(`/api/own-memory-hints/${encodeURIComponent(room)}`, post({ slug, id: entry.id })),
  readAgain: (slug: string, thread: string) => memoryRequest<{ ok: true }>(at(slug, "start"), post({ thread })),
};

/** Where a memory came from, in one line. `room`: the room of its conversation, by name, when it is one. */
export function originLine(entry: MemoryEntry, room: string | null): string {
  const { kind, outside, label } = entry.source;
  if (kind === "owner") return t("memTwo.from.you");
  if (entry.source.elsewhere) return t("memTwo.from.elsewhere");
  if (room !== null) return t("memTwo.from.room", { label: room });
  if (kind === "chat") return t("memTwo.from.chat", { label });
  if (kind === "routine") return t("memTwo.from.routine", { label });
  if (kind === "outside")
    return t(
      outside === "web"
        ? "memTwo.from.web"
        : outside === "email"
          ? "memTwo.from.email"
          : outside === "file"
            ? "memTwo.from.file"
            : "memTwo.from.other",
      { label },
    );
  return t("memTwo.from.unknown");
}

/** What somebody reaches the bot through: "Financeiro and private chat", "Manages this bot". */
export function reachLine({ rooms, alone, manages }: MemoryReader): string {
  const ways = [...rooms, ...(alone && (rooms.length || !manages) ? [t("memTwo.readers.alone")] : [])];
  if (!ways.length) return t("memTwo.readers.manages");
  const line = fmt.list(ways);
  return `${line[0]!.toUpperCase()}${line.slice(1)}`;
}

/** The first names, for a line with little room. */
export const firstNames = (readers: readonly MemoryReader[]) => fmt.list(readers.map(({ name }) => name));

/** How many of a search's results are on the other side of the one shown. */
export const onOtherSide = (found: readonly MemoryEntry[], filter: SideFilter) =>
  filter === "all" ? 0 : found.filter((entry) => entry.side !== filter).length;

/** "e-mail" stays whole at the end of a line. */
export const whole = (text: string) => text.replaceAll(/\b(e-)(?=mail)/giu, "$1\u2060");

export const quoted = (text: string) => `“${text.length > 60 ? `${text.slice(0, 58).trimEnd()}…` : text}”`;
