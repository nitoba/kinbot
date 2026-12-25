// Settings › Log (organizations stage 4): an entry as a sentence, its days, and the filters as the gateway takes them. Nothing here
// knows React.
import {
  BUILT_IN_ROLES,
  LOG_KINDS,
  type LogCategory,
  type LogEntryView,
  type LogPage,
} from "../../../../../shared/action-log.mts";
import type { MessageKey, Params } from "../../../../../shared/i18n/index.mts";
import { fmt, t } from "../../i18n.ts";
import { accessLabel } from "../accessWords.ts";
import { formatUsd } from "../spend.ts";

export const PERIODS = ["7", "30", "90", "all"] as const;
export type Period = (typeof PERIODS)[number];
export const DEFAULT_PERIOD: Period = "30";

export type LogFilter = { person: string; kind: LogCategory | ""; period: Period };
export const NO_FILTER: LogFilter = { person: "", kind: "", period: DEFAULT_PERIOD };
export const isFiltered = (filter: LogFilter) =>
  Boolean(filter.person || filter.kind || filter.period !== DEFAULT_PERIOD);

/** The start of the period's first day, in this device's time: "7" is today and the six days before. */
export function periodStart(period: Period, now: Date): Date | null {
  if (period === "all") return null;
  return new Date(now.getFullYear(), now.getMonth(), now.getDate() - Number(period) + 1);
}

export function logQuery(filter: LogFilter, now: Date, cursor?: string | null): string {
  const query = new URLSearchParams();
  if (filter.person) query.set("person", filter.person);
  if (filter.kind) query.set("kind", filter.kind);
  const from = periodStart(filter.period, now);
  if (from) query.set("from", from.toISOString());
  if (cursor) query.set("cursor", cursor);
  return query.size ? `?${query}` : "";
}

const BUILT_IN = new Set<string>(BUILT_IN_ROLES);
/**
 * A role as it is called: a built-in one (kept as `{ builtIn }`) in this language, a custom one (`{ name }`) by its own name,
 * never translated: a custom role called "admin" is not the built-in one.
 */
export function roleText(role: unknown): string {
  if (!role || typeof role !== "object") return t("orgLog.aRole");
  const { builtIn, name } = role as { builtIn?: unknown; name?: unknown };
  if (typeof builtIn === "string" && BUILT_IN.has(builtIn)) return t(`people.role.${builtIn}` as "people.role.member");
  return typeof name === "string" && name ? name : t("orgLog.aRole");
}

export const actorName = (entry: LogEntryView) =>
  entry.actor.name ||
  t(entry.actor.bot ? "orgLog.someBot" : entry.actor.serverOwner ? "orgLog.serverOwner" : "orgLog.someone");

const money = (value: unknown) => (typeof value === "number" ? formatUsd(value) : "");

/** A piece of a line: the app's own words, or a name someone gave (shown isolated, so its direction can't turn the line). */
export type SentencePart = string | { value: string };

const OPEN = "\uE000";
const CLOSE = "\uE001";
const MARK = /\uE000(\d+)\uE001/u;

/** An entry as a sentence, in pieces: what someone named (a person, a bot, a room, an item, a role) apart from the words around it. */
export function sentence(entry: LogEntryView): SentencePart[] {
  const values: string[] = [];
  /** A name someone gave, as a mark the pieces are cut at. Never read as words: a mark in it is no mark. */
  const given = (value: string) => {
    values.push(value);
    return `${OPEN}${values.length - 1}${CLOSE}`;
  };
  const words = line(entry, given);
  const parts: SentencePart[] = [];
  words.split(MARK).forEach((piece, index) => {
    if (index % 2 === 0) {
      if (piece) parts.push(piece);
    } else parts.push({ value: values[Number(piece)] ?? "" });
  });
  if (entry.count && entry.count > 1) parts.push(t("orgLog.repeats", { count: entry.count }));
  return parts;
}

/** An entry as plain text. */
export const sentenceText = (entry: LogEntryView): string =>
  sentence(entry)
    .map((part) => (typeof part === "string" ? part : part.value))
    .join("");

function line(entry: LogEntryView, given: (value: string) => string): string {
  const { details, kind } = entry;
  const actor = entry.actor.name ? given(entry.actor.name) : actorName(entry);
  const say = (key: MessageKey, params: Params = {}) => t(key, { actor, ...params });
  const named = (value: string | undefined, otherwise: MessageKey) => (value ? given(value) : t(otherwise));
  const person = named(entry.subject?.name, "orgLog.someone");
  const bot = named(details.bot, "orgLog.aBot");
  const name = entry.subject?.name;
  /** A room by its name, or "a room" for one the gateway didn't name (the reader's role doesn't read it). */
  const roomNamed = (value: string | undefined) => (value ? given(`#${value}`) : t("orgLog.aRoom"));
  const rooms = fmt.list((details.rooms ?? []).map(roomNamed));
  const role = (value: unknown) => {
    const text = roleText(value);
    return value && typeof value === "object" && "name" in value ? given(text) : text;
  };
  const channel = roomNamed(name);
  const item = named(name, details.item === "contact" ? "orgLog.aContact" : "orgLog.aLogin");
  const subjectBot = named(name, "orgLog.aBot");
  /** A custom role's own name: the subject of a role's line is never a built-in one. */
  const roleName = named(name, "orgLog.aRole");
  switch (kind) {
    case "invite.created":
      return say(rooms ? "orgLog.invite.createdRooms" : "orgLog.invite.created", {
        role: role(details.role),
        rooms,
        uses: details.uses ?? 1,
      });
    case "invite.cancelled":
      return say("orgLog.invite.cancelled", { role: role(details.role) });
    case "invite.renewed":
      return say("orgLog.invite.renewed", { role: role(details.role) });
    case "invite.accepted":
      return say("orgLog.invite.accepted", { role: role(details.role) });
    case "person.removed":
      return say("orgLog.person.removed", { person });
    case "person.left":
      return say("orgLog.person.left");
    case "person.rooms":
      return say(rooms ? "orgLog.person.rooms" : "orgLog.person.noRooms", { person, rooms });
    case "person.password-link":
      return say("orgLog.person.passwordLink", { person });
    case "role.assigned":
      return say(details.from ? "orgLog.role.assigned" : "orgLog.role.given", {
        person,
        from: role(details.from),
        to: role(details.to ?? details.role),
      });
    case "role.created":
    case "role.changed":
      return say(kind === "role.created" ? "orgLog.role.created" : "orgLog.role.changed", { role: roleName });
    case "role.deleted":
      return say(details.to ? "orgLog.role.deletedMoved" : "orgLog.role.deleted", {
        role: roleName,
        to: role(details.to),
      });
    case "approval.approved":
    case "approval.denied": {
      const room = details.room !== undefined;
      const key =
        kind === "approval.denied"
          ? room
            ? "orgLog.approval.deniedRoom"
            : "orgLog.approval.denied"
          : details.always
            ? room
              ? "orgLog.approval.alwaysRoom"
              : "orgLog.approval.always"
            : room
              ? "orgLog.approval.approvedRoom"
              : "orgLog.approval.approved";
      return say(key, {
        what: t("orgLog.what", { what: details.what ?? "other" }),
        bot,
        room: room ? roomNamed(details.room) : "",
      });
    }
    case "vault.use-approved":
    case "vault.use-denied":
      return say(kind === "vault.use-approved" ? "orgLog.vault.useApproved" : "orgLog.vault.useDenied", {
        item,
        bot,
        site: details.site ?? "",
      });
    case "vault.ask":
      return say(details.on ? "orgLog.vault.askOn" : "orgLog.vault.askOff", { item });
    case "vault.asks-reset":
      return say("orgLog.vault.asksReset");
    case "tool.reset":
      return say("orgLog.tool.reset");
    case "tool.no-limits":
      return say(details.on ? "orgLog.tool.noLimitsOn" : "orgLog.tool.noLimitsOff", { bot });
    case "tool.always-removed":
      return say("orgLog.tool.alwaysRemoved", { app: details.app ?? "", tool: details.tool ?? "", bot });
    case "tool.undone":
      return say("orgLog.tool.undone", { app: details.app ?? "", tool: details.tool ?? "", bot });
    case "tool.approved":
    case "tool.denied":
    case "tool.level": {
      const about = { app: details.app ?? "", tool: details.tool ?? "", bot };
      if (kind === "tool.level") return say(details.tool ? "orgLog.tool.levelTool" : "orgLog.tool.level", about);
      if (kind === "tool.denied") return say("orgLog.tool.denied", about);
      return say(details.always ? "orgLog.tool.always" : "orgLog.tool.approved", about);
    }
    case "approval.private":
      return say(details.approved ? "orgLog.approval.privateApproved" : "orgLog.approval.privateDenied", {
        what: t("orgLog.what", { what: details.what ?? "other" }),
        bot,
      });
    case "limit.set": {
      const target =
        details.scope === "org"
          ? t("orgLog.limit.org")
          : details.scope === "room"
            ? t("orgLog.limit.room", { name: channel })
            : t("orgLog.limit.person", { name: person });
      const { from, to } = details;
      const key =
        from === undefined && to === undefined
          ? "orgLog.limit.changed"
          : typeof to !== "number"
            ? "orgLog.limit.removed"
            : typeof from !== "number"
              ? "orgLog.limit.added"
              : to > from
                ? "orgLog.limit.raised"
                : "orgLog.limit.lowered";
      return say(key, { target, from: money(from), to: money(to) });
    }
    case "privacy.bot":
      return say(details.on ? "orgLog.privacy.botOn" : "orgLog.privacy.botOff", { bot: subjectBot });
    case "privacy.room":
      return say(details.on ? "orgLog.privacy.roomOn" : "orgLog.privacy.roomOff", { room: channel });
    case "privacy.members-approve":
      return say(details.on ? "orgLog.privacy.approveOn" : "orgLog.privacy.approveOff", { room: channel });
    case "room.created":
      return say("orgLog.room.created", { room: channel });
    case "room.changed":
      return say("orgLog.room.changed", { room: channel });
    case "room.deleted":
      return say("orgLog.room.deleted", { room: channel });
    case "privacy.chat-opened":
      return say("orgLog.privacy.opened", { bot: subjectBot });
    case "vault.added":
      return say("orgLog.vault.added", { item });
    case "vault.changed":
      return say("orgLog.vault.changed", { item });
    case "vault.removed":
      return say("orgLog.vault.removed", { item });
    case "vault.imported":
      return say("orgLog.vault.imported", { count: details.count ?? 0 });
    case "vault.exported":
      return say("orgLog.vault.exported");
    case "vault.granted":
      return details.all
        ? say("orgLog.vault.grantedAll", { bot: subjectBot })
        : say("orgLog.vault.granted", { bot: subjectBot, count: details.count ?? 0 });
    case "connection.connected":
    case "connection.disconnected": {
      const state = kind === "connection.connected" ? "On" : "Off";
      const connection = details.connection ?? "app";
      return say(`orgLog.connection.${connection}${state}` as "orgLog.connection.appOn", {
        name: named(name, "orgLog.anApp"),
      });
    }
    case "bot.changed":
      return say(details.field === "name" ? "orgLog.bot.words" : "orgLog.bot.changed", { bot });
    case "bot.rules":
      return say("orgLog.bot.rules", { bot });
    case "bot.deleted":
      return say("orgLog.bot.deleted", { bot });
    case "bot.level":
      return !details.access || details.access === "default"
        ? say("orgLog.bot.levelDefault", { bot })
        : say("orgLog.bot.level", { bot, level: accessLabel(details.access) });
    case "routine.taken-over":
      return say("orgLog.routine.takenOver", { bot });
    case "routine.created":
    case "routine.changed":
    case "routine.deleted": {
      const change =
        kind === "routine.created"
          ? "created"
          : kind === "routine.deleted"
            ? "deleted"
            : details.on === undefined
              ? "changed"
              : details.on
                ? "resumed"
                : "paused";
      const own = `own${change[0]!.toUpperCase()}${change.slice(1)}`;
      return say(`orgLog.routine.${entry.actor.bot ? own : change}` as "orgLog.routine.created", { bot });
    }
    case "org.created":
      return say("orgLog.org.created");
    case "org.changed":
      return say(details.field ? (`orgLog.org.${details.field}` as "orgLog.org.name") : "orgLog.org.changed");
    default:
      return actor;
  }
}

export const categoryOf = (entry: LogEntryView): LogCategory => LOG_KINDS[entry.kind]?.category ?? "organization";

const sameDay = (a: Date, b: Date) =>
  a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();

/** "Hoje", "Ontem", else the date (with the year only when it isn't this one). */
export function dayLabel(at: Date, now: Date): string {
  if (sameDay(at, now)) return t("orgLog.today");
  if (sameDay(at, new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1))) return t("orgLog.yesterday");
  return fmt.date(at, "date");
}

export const timeLabel = (at: Date) => fmt.date(at, "time");

export type LogDay = { key: string; at: Date; entries: LogEntryView[] };
/** Entries, newest first, under the day each happened on in this device's time. */
export function byDay(entries: readonly LogEntryView[]): LogDay[] {
  const days: LogDay[] = [];
  for (const entry of entries) {
    const at = new Date(entry.at);
    const key = `${at.getFullYear()}-${at.getMonth()}-${at.getDate()}`;
    const last = days.at(-1);
    if (last?.key === key) last.entries.push(entry);
    else days.push({ key, at, entries: [entry] });
  }
  return days;
}

/** Older entries after the ones there are: one that came in meanwhile is never listed twice. */
export function appendPage(current: LogPage, next: LogPage): LogPage {
  const seen = new Set(current.entries.map((entry) => entry.id));
  return { ...next, entries: [...current.entries, ...next.entries.filter((entry) => !seen.has(entry.id))] };
}
