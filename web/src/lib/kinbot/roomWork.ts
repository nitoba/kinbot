// What a room shows of the commands its bots left running, and of a turn that was cut (shared/long-work.mts), and what is asked of the
// gateway about them (server/room-work.mts).
import {
  SKIPPED_FOLDER,
  SKIPPED_KEY,
  SKIPPED_LEVEL,
  workOf,
  type LongWork,
  type WorkOutput,
} from "../../../../shared/long-work.mts";
import { SKIPPED_PAUSED } from "../../../../shared/bot-pause.mts";
import { apiRequest } from "../api.ts";
import type { RoomTurn } from "../rooms.ts";
import { fmt, t } from "../i18n.ts";

export type RoomLongWork = LongWork & { slug: string };

/** One that ended is where it ended; those that go on are under everything else. */
export function workRows(turns: readonly RoomTurn[]): { over: RoomLongWork[]; going: RoomLongWork[] } {
  const all = workOf(turns).toSorted((a, b) => a.startedAt.localeCompare(b.startedAt));
  return { over: all.filter((work) => work.end), going: all.filter((work) => !work.end) };
}

/** The turns that can still go on from where they were cut: nobody wrote anything after them. */
export const cutTurns = (turns: readonly RoomTurn[]): RoomTurn[] =>
  turns
    .slice(turns.findLastIndex((turn) => !turn.woke && !(turn.cut && turn.status !== "running")) + 1)
    .filter((turn) => turn.cut && turn.status !== "running");

/** Why a bot didn't answer, or didn't go on by itself, when the room has words for it. */
export function heldLine(
  { slug, reasons }: { slug: string; reasons: readonly string[] },
  nameOf: (slug: string) => string,
): string | null {
  const name = nameOf(slug);
  if (reasons.includes(SKIPPED_PAUSED)) return `${t("pause.others", { name })}. ${t("pause.roomKept")}`;
  if (reasons.includes(SKIPPED_FOLDER)) return t("roomWork.otherFolder", { name });
  if (reasons.includes(SKIPPED_LEVEL)) return t("roomWork.lessAccess", { name });
  return reasons.includes(SKIPPED_KEY) ? t("roomWork.fromKey", { name }) : null;
}

const two = (value: number) => String(value).padStart(2, "0");
/** "12:40", "1:02:40": the time counting. */
export function clock(ms: number): string {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor(seconds / 60) % 60;
  return hours ? `${hours}:${two(minutes)}:${two(seconds % 60)}` : `${minutes}:${two(seconds % 60)}`;
}
/** "38 min", "1 hr 5 min", in the reader's words. */
export function lasted(ms: number): string {
  const seconds = Math.max(1, Math.round(ms / 1000));
  if (seconds < 60) return fmt.number(seconds, { style: "unit", unit: "second", unitDisplay: "short" });
  return limitWords(Math.round(seconds / 60));
}
const of = (value: number, unit: "hour" | "minute", unitDisplay: "long" | "short") =>
  fmt.number(value, { style: "unit", unit, unitDisplay });
/** A room's limit in minutes: "20 min", "2 hours". */
export function limitWords(minutes: number): string {
  const hours = Math.floor(minutes / 60);
  if (!hours) return of(minutes, "minute", "short");
  if (minutes % 60 === 0) return of(hours, "hour", "long");
  return `${of(hours, "hour", "short")} ${of(minutes % 60, "minute", "short")}`;
}

const at = (roomId: string, rest: string) => `/api/rooms/${encodeURIComponent(roomId)}/${rest}`;
const post = (path: string) => apiRequest(path, { method: "POST", body: "{}" });
export const readWork = (roomId: string, id: string) =>
  apiRequest<WorkOutput>(at(roomId, `work/${encodeURIComponent(id)}`));
export const stopWork = (roomId: string, id: string) => post(at(roomId, `work/${encodeURIComponent(id)}/stop`));
export const goOnTurn = (roomId: string, turnId: string) =>
  post(at(roomId, `turns/${encodeURIComponent(turnId)}/resume`));
