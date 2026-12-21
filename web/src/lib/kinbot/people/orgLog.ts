// Settings › Log (organizations stage 4): an entry as a sentence, its days, and the filters as the gateway takes them. Nothing here
// knows React.
import { LOG_KINDS, type LogCategory, type LogEntryView, type LogPage } from "../../../../../shared/action-log.mts";
import type { MessageKey, Params } from "../../../../../shared/i18n/index.mts";
import { fmt, t } from "../../i18n.ts";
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

const BUILT_IN = new Set(["visitor", "member", "admin", "owner"]);
/** A role as it is called: a built-in one in this language, a custom one by its own name. */
export function roleText(role: unknown): string {
  if (typeof role !== "string" || !role) return t("orgLog.aRole");
  return BUILT_IN.has(role) ? t(`people.role.${role}` as "people.role.member") : role;
}

export const actorName = (entry: LogEntryView) =>
  entry.actor.name || t(entry.actor.serverOwner ? "orgLog.serverOwner" : "orgLog.someone");

const money = (value: unknown) => (typeof value === "number" ? formatUsd(value) : "");

/** An entry as a sentence. */
export function sentence(entry: LogEntryView): string {
  const { details, kind } = entry;
  const actor = actorName(entry);
  const say = (key: MessageKey, params: Params = {}) => t(key, { actor, ...params });
  const person = entry.subject?.name || t("orgLog.someone");
  const bot = details.bot || t("orgLog.aBot");
  const name = entry.subject?.name;
  const rooms = fmt.list((details.rooms ?? []).map((room) => `#${room}`));
  const role = roleText(details.role);
  const channel = name || t("orgLog.aRoom");
  switch (kind) {
    case "invite.created":
      return say(rooms ? "orgLog.invite.createdRooms" : "orgLog.invite.created", {
        role,
        rooms,
        uses: details.uses ?? 1,
      });
    case "invite.cancelled":
      return say("orgLog.invite.cancelled", { role });
    case "invite.renewed":
      return say("orgLog.invite.renewed", { role });
    case "invite.accepted":
      return say("orgLog.invite.accepted", { role });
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
        from: roleText(details.from),
        to: roleText(details.to ?? details.role),
      });
    case "role.created":
    case "role.changed":
      return say(kind === "role.created" ? "orgLog.role.created" : "orgLog.role.changed", { role: roleText(name) });
    case "role.deleted":
      return say(details.to ? "orgLog.role.deletedMoved" : "orgLog.role.deleted", {
        role: roleText(name),
        to: roleText(details.to),
      });
    case "approval.approved":
    case "approval.denied": {
      const room = details.room;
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
      return say(key, { what: t("orgLog.what", { what: details.what ?? "other" }), bot, room: room ?? "" });
    }
    case "limit.set": {
      const target =
        details.scope === "org"
          ? t("orgLog.limit.org")
          : details.scope === "room"
            ? t("orgLog.limit.room", { name: channel })
            : t("orgLog.limit.person", { name: person });
      const { from, to } = details;
      const key =
        typeof to !== "number"
          ? "orgLog.limit.removed"
          : typeof from !== "number"
            ? "orgLog.limit.added"
            : to > from
              ? "orgLog.limit.raised"
              : "orgLog.limit.lowered";
      return say(key, { target, from: money(from), to: money(to) });
    }
    case "privacy.bot":
      return say(details.on ? "orgLog.privacy.botOn" : "orgLog.privacy.botOff", { bot: name || t("orgLog.aBot") });
    case "privacy.room":
      return say(details.on ? "orgLog.privacy.roomOn" : "orgLog.privacy.roomOff", { room: channel });
    case "privacy.members-approve":
      return say(details.on ? "orgLog.privacy.approveOn" : "orgLog.privacy.approveOff", { room: channel });
    case "privacy.chat-opened":
      return say("orgLog.privacy.opened", { bot: name || t("orgLog.aBot") });
    case "vault.added":
      return say("orgLog.vault.added", { item: name || t("orgLog.anItem") });
    case "vault.changed":
      return say("orgLog.vault.changed", { item: name || t("orgLog.anItem") });
    case "vault.removed":
      return say("orgLog.vault.removed", { item: name || t("orgLog.anItem") });
    case "vault.imported":
      return say("orgLog.vault.imported", { count: details.count ?? 0 });
    case "vault.exported":
      return say("orgLog.vault.exported");
    case "vault.granted":
      return details.all
        ? say("orgLog.vault.grantedAll", { bot: name || t("orgLog.aBot") })
        : say("orgLog.vault.granted", { bot: name || t("orgLog.aBot"), count: details.count ?? 0 });
    case "connection.connected":
    case "connection.disconnected": {
      const state = kind === "connection.connected" ? "On" : "Off";
      const connection = details.connection ?? "app";
      return say(`orgLog.connection.${connection}${state}` as "orgLog.connection.appOn", {
        name: name || t("orgLog.anApp"),
      });
    }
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
