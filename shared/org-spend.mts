// What the team's use is called and shown as (organizations stage 3: Settings › Team usage, and a person's own use). For the
// server and the web app. Nothing here carries a message, a title or a chat id: only money, tokens and whose they were.
// The rules are in docs/internals.md, "Team usage and limits".
import type { Role } from "./people.mts";
import type { SpendRefusalReason } from "./room-people.mts";
import type { SpendDisplay } from "./spend.mts";

/** The month a limit counts: `2026-12`, in the install's time zone (the one the spend caps use). */
export const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;

/** `none`: nothing spent. `ok`. `warn`: at or past where the limit warns (80% by default). `limit`: at the limit, and the bots stop. */
export type UsageState = "none" | "ok" | "warn" | "limit";

/** The most a limit may be, in dollars (the same ceiling the bot caps have). */
export const MAX_ORG_LIMIT_USD = 1_000_000;

/** A limit's standing against what was spent. A limit of 0 or less is no limit. */
export function usageState(usd: number, tokens: number, limitUsd: number | null, warnAt: number): UsageState {
  if (limitUsd !== null && limitUsd > 0) {
    const ratio = usd / limitUsd;
    if (ratio >= 1) return "limit";
    if (ratio >= warnAt) return "warn";
    return tokens > 0 || usd > 0 ? "ok" : "none";
  }
  return tokens > 0 || usd > 0 ? "ok" : "none";
}

/** One line of the screen: an organization, a room or a person. Money is in priced dollars; `unpricedTokens` is what had no price. */
export type UsageLine = {
  usd: number;
  tokens: number;
  unpricedTokens: number;
  /** The limit for the month, in dollars, or null. */
  limitUsd: number | null;
  /** `usd` over the limit, or null without one. */
  ratio: number | null;
  state: UsageState;
  /** Dollars here are an estimate: a subscription's API-equivalent price, or some tokens had no price. */
  estimate: boolean;
};

export type RoomUsage = UsageLine & { roomId: string; name: string };
export type PersonUsage = UsageLine & {
  personId: string;
  name: string;
  /** Null for someone who left but spent this month. */
  role: Role | null;
  /** (stage 4) A custom role's name; `role` is then `visitor`. */
  roleName?: string;
  removed: boolean;
};

/** `GET /api/organizations/<org>/usage?month=YYYY-MM` (an admin or the owner). No content, no chat ids, no private-chat split. */
export type OrgUsageView = {
  orgId: string;
  month: string;
  /** The months that have use, newest first, and this one. */
  months: string[];
  /** The month is the current one: its limits are live. */
  current: boolean;
  zone: string;
  /** When the current month ends and the counts start over (ISO). */
  resetsAt: string;
  /** Where a limit warns, 0 to 1. */
  warnAt: number;
  /** How the person counts money in Settings › Usage and limits; null when it can't be read (dollars). */
  display: SpendDisplay | null;
  /**
   * The limits file couldn't be read and nobody has saved this organization's limits since: its people's turns are refused
   * (`not-checked`) until an admin saves a limit here (that is the organization's limits from then on) or the owner restores
   * the file.
   */
  limitsUnknown: boolean;
  org: UsageLine;
  /** What no person is behind: the server owner's own turns and the routines. Part of `org`. */
  other: Pick<UsageLine, "usd" | "tokens" | "unpricedTokens" | "estimate">;
  rooms: RoomUsage[];
  /**
   * (stage 4) For a role that reads only some rooms: the rest of the rooms' use, summed in one line with no name, id or count
   * ("Other rooms"), so the totals stay right. Absent when it reads them all or they spent nothing.
   */
  otherRooms?: Pick<UsageLine, "usd" | "tokens" | "unpricedTokens" | "estimate">;
  /** (stage 4) For a custom role: what it may set a limit on. Absent: everything (an admin, the owner). */
  limitable?: { org: boolean; rooms: string[]; people: string[] };
  people: PersonUsage[];
};

export type LimitScope = "org" | "room" | "person";
/** `PUT /api/organizations/<org>/usage/limits` */
export type LimitInput = { scope: LimitScope; id?: string; limitUsd: number | null };

/** One organization in a person's own use (`GET /api/account/usage`). Only theirs: never the organization's or anyone else's. */
export type OwnUsageOrg = {
  orgId: string;
  name: string;
  usd: number;
  tokens: number;
  unpricedTokens: number;
  limitUsd: number | null;
  ratio: number | null;
  state: UsageState;
  estimate: boolean;
  /** Which limit stops them now, if one does (their own, their room's, the organization's). */
  blockedBy: SpendRefusalReason | null;
};
export type OwnUsageView = {
  month: string;
  zone: string;
  resetsAt: string;
  warnAt: number;
  display: SpendDisplay | null;
  orgs: OwnUsageOrg[];
};
