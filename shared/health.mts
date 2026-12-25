// The Health page's model (issues #69 and #70), shared by the gateway that runs the checks and the page that draws
// them. A check is one row: a state, one plain sentence and at most one action. The numbers that decide a state (how big
// is too big) live here too, so the page's meters and the gateway's verdicts can never disagree.

import { translate, type Locale, type MessageKey } from "./i18n/index.mts";

/**
 * ok: works. warn and problem: something to look at, and always with something to do. optional: a feature that is off, and off
 * is a fine choice (remote access): a muted mark, a sentence, maybe a "Set up", and never counted anywhere.
 */
export type HealthState = "ok" | "optional" | "warn" | "problem";
export type HealthGroup = "kinbot" | "providers" | "reach" | "data";

/**
 * What the one button of a row does. The first four only move around the app (the page opens the place); the rest ask the
 * gateway to do something (`POST /api/health/actions/:id`). `guide` shows the steps of the row's `guide` list.
 */
export type HealthActionId =
  | "open-providers"
  | "sign-in"
  | "install"
  | "open-notifications"
  | "open-remote"
  /** (#299) The Routines page, at "Keep the computer awake near routines". */
  | "open-keep-awake"
  | "fix-path"
  | "checkpoint-kinbot"
  | "backup-kinbot"
  | "trim-kinbot"
  | "restart-service"
  /** Stops and deletes the conversations a deleted room left working. */
  | "clear-left"
  /** (#279) Accepts what a repository in a bot's folder would run, as the row showed it. */
  | "accept-repo"
  | "guide"
  /** Asks the gateway about this row again. */
  | "recheck";

export type HealthAction = {
  id: HealthActionId;
  label: string;
  /** A provider's id (sign-in, install) or the folder `fix-path` adds, or what `clear-left` and `accept-repo` were shown for. */
  param?: string;
  /** Asked before the action runs: what it will do, in a sentence. Only an action that changes something has one. */
  confirm?: string;
};

export type HealthMeter = {
  value: number;
  warn: number;
  problem: number;
  unit: "bytes";
  /** What the figure says when it isn't the value itself (the disk's bar fills with what is used, its words say what is free). */
  text?: string;
};

export type HealthCheck = {
  /** `service`, `t3`, `provider:<id>`, `push`, `remote`, `data-t3`, `data-kinbot`, `data-wal`, `memory`, `disk`. */
  id: string;
  group: HealthGroup;
  title: string;
  state: HealthState;
  /** One plain sentence: what is true and, when it isn't fine, what it means for the person. */
  message: string;
  /** The technical part (a path, a version, a number), under "Details". */
  detail?: string;
  /** A folder the row is about, on a line of its own: its name may be anybody's words. */
  place?: string;
  /** Files and what each one says, apart from the row's own sentences for the same reason. */
  files?: { file: string; says: string[] }[];
  /** The steps of a `guide` action, or the way out when no button can do it. */
  guide?: string[];
  action?: HealthAction;
  /** A second button, under the row's steps: what the person may do once they have read them. */
  also?: HealthAction;
  meter?: HealthMeter;
  /** Above its limit: it also waits on the person in Needs you (issue #70). */
  needsYou?: boolean;
  /** Rows with one cause (T3's database, its log and a full disk) share a key and make one card in Needs you: the worst. */
  needsKey?: string;
};

/** One WAL checkpoint the gateway ran (or tried to), kept so the page can say when it last happened. */
export type CheckpointEntry = {
  at: string;
  db: "kinbot" | "t3";
  by: "schedule" | "person";
  ok: boolean;
  /** The WAL file before and after, in bytes. */
  before: number;
  after: number;
  error?: string;
};

export type HealthReport = { at: string; checks: HealthCheck[]; checkpoints: CheckpointEntry[] };

const KiB = 1024;
const MiB = KiB * 1024;
const GiB = MiB * 1024;

/** `warn` and `problem` are the sizes where a row turns amber and red; the disk's are the free space left (smaller is worse). */
export type HealthLimits = {
  t3Db: { warn: number; problem: number };
  kinbotDb: { warn: number; problem: number };
  wal: { warn: number; problem: number };
  memory: { warn: number; problem: number };
  diskFree: { warn: number; problem: number };
};

/**
 * T3's database grew to 33 GB in seven weeks for someone (t3code#28903); Kinbot's own is small. A WAL that is not folded back
 * stays small when all is well, and a few hundred MB means the checkpoint is not getting through (OpenClaw's 2.8 GB WAL
 * blocked its start). A gateway that holds more than a few GB of memory is leaking.
 */
export const DEFAULT_LIMITS: HealthLimits = {
  t3Db: { warn: 5 * GiB, problem: 15 * GiB },
  kinbotDb: { warn: 1 * GiB, problem: 4 * GiB },
  wal: { warn: 256 * MiB, problem: 1 * GiB },
  memory: { warn: 1.5 * GiB, problem: 3 * GiB },
  diskFree: { warn: 10 * GiB, problem: 2 * GiB },
};

/** `KINBOT_HEALTH_LIMITS` (JSON, any of the keys above with `warn` and `problem`) over the defaults; anything unusable is ignored. */
export function limitsFrom(raw: string | undefined, base: HealthLimits = DEFAULT_LIMITS): HealthLimits {
  if (!raw) return base;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return base;
  }
  if (!parsed || typeof parsed !== "object") return base;
  const next: HealthLimits = structuredClone(base);
  for (const key of Object.keys(next) as (keyof HealthLimits)[]) {
    const value = (parsed as Record<string, { warn?: unknown; problem?: unknown }>)[key];
    for (const level of ["warn", "problem"] as const) {
      const number = value?.[level];
      if (typeof number === "number" && Number.isFinite(number) && number > 0) next[key][level] = number;
    }
  }
  return next;
}

/** How a size reads: "2.1 GB", "340 MB", "12 KB". Binary units, the way a file manager shows them. */
export function formatBytes(bytes: number, locale: Locale = "en"): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  if (bytes < KiB) return `${Math.round(bytes)} B`;
  const units = ["KB", "MB", "GB", "TB"];
  let value = bytes / KiB;
  let unit = 0;
  while (value >= 1000 && unit < units.length - 1) {
    value /= KiB;
    unit += 1;
  }
  return `${new Intl.NumberFormat(locale).format(value >= 100 ? Math.round(value) : Math.round(value * 10) / 10)} ${units[unit]}`;
}

/** The state of a size that grows: ok below `warn`, a warning from it, a problem from `problem`. */
export function stateOfSize(bytes: number, limit: { warn: number; problem: number }): HealthState {
  return bytes >= limit.problem ? "problem" : bytes >= limit.warn ? "warn" : "ok";
}

/** The state of free space: the other way round, a problem at or below `problem`. */
export function stateOfFree(freeBytes: number, limit: { warn: number; problem: number }): HealthState {
  return freeBytes <= limit.problem ? "problem" : freeBytes <= limit.warn ? "warn" : "ok";
}

const RANK: Record<HealthState, number> = { ok: 0, optional: 0, warn: 1, problem: 2 };

/** Whether a row is something to look at: a warning or a problem. An optional row never is. */
export const needsLook = (check: Pick<HealthCheck, "state">): boolean =>
  check.state === "warn" || check.state === "problem";

/** The worst state of a list; ok for none. */
export function worstState(checks: readonly Pick<HealthCheck, "state">[]): HealthState {
  return checks.reduce<HealthState>((worst, check) => (RANK[check.state] > RANK[worst] ? check.state : worst), "ok");
}

/** What Needs you lists from the report: the rows above their limit (issue #70), worst first. */
export function healthNeeds(report: Pick<HealthReport, "checks"> | null | undefined): HealthCheck[] {
  const worst = new Map<string, HealthCheck>();
  for (const check of report?.checks ?? []) {
    if (!check.needsYou || !needsLook(check)) continue;
    const key = check.needsKey ?? check.id;
    const held = worst.get(key);
    if (!held || RANK[check.state] > RANK[held.state]) worst.set(key, check);
  }
  return [...worst.values()].toSorted((a, b) => RANK[b.state] - RANK[a.state]);
}

/** How many rows are not fine, for the brand's link. */
export const issueCount = (report: Pick<HealthReport, "checks"> | null | undefined): number =>
  (report?.checks ?? []).filter(needsLook).length;

/** The page's one line under its title. */
export function summaryLine(report: Pick<HealthReport, "checks"> | null | undefined, locale: Locale = "en"): string {
  if (!report) return translate(locale, "words.checkingMore");
  const problems = report.checks.filter((check) => check.state === "problem").length;
  const warnings = report.checks.filter((check) => check.state === "warn").length;
  if (!problems && !warnings) return translate(locale, "hl.allFine");
  const parts = [
    problems ? translate(locale, "hl.problems", { count: problems }) : null,
    warnings ? translate(locale, "needsMenu.toLook", { count: warnings }) : null,
  ].filter(Boolean);
  return parts.join(" · ");
}

/** The groups of the page, in order. */
export const GROUPS: { id: HealthGroup; title: string }[] = [
  { id: "kinbot", title: "Kinbot and T3 Code" }, // i18n-ok: the English; the page says it with groupTitle
  { id: "providers", title: "AI providers" }, // i18n-ok
  { id: "reach", title: "Notifications and access" }, // i18n-ok
  { id: "data", title: "Space and memory" }, // i18n-ok
];

/** A group's name in a language. */
export const groupTitle = (id: HealthGroup, locale: Locale = "en"): string =>
  translate(locale, id === "providers" ? "healthPage.providers" : (`hl.g.${id}` as MessageKey));

/** A check id the gateway answers for: `provider:<T3's instance id>` or one of the fixed ones. */
export const isCheckId = (id: unknown): id is string =>
  typeof id === "string" && /^[a-z0-9][a-z0-9:._-]{0,80}$/i.test(id);
