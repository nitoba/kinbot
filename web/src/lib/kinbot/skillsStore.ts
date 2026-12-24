// (#120) The skills store as the app sees it: the gateway's routes (server/skills-routes.mts), their shapes,
// and the few words the screens share ("48k installs", "4 days ago", the five steps of an add).
import { plainText } from "../../../../shared/plain-text.mts";
import { fmt, getLocale, t } from "../i18n.ts";

export type Hit = {
  repo: string;
  skill: string;
  installs: number;
  official: boolean;
  description: string | null;
  scripts: number | null;
};
export type SearchOutcome = { hits: Hit[]; stale: { at: string; why: "offline" | "down" } | null };
/** The store can't be reached and has nothing saved: `offline` (no internet) or `down` (skills.sh isn't answering). */
export type StoreFailure = "offline" | "down" | "other";

export type Audit = {
  verdict: "passed" | "low" | "medium" | "high" | "pending";
  partners: { name: string; risk: string }[];
  analyzedAt: string | null;
};

export type Runs = {
  scripts: {
    count: number;
    language: string | null;
    examples: string[];
    names: string[];
  };
  /** Texts that run a command as they are opened; a gateway from before this says nothing. */
  inline?: string[];
  hooks: boolean;
  allowedTools: string | null;
  network: boolean;
  /** Kinbot couldn't read all of it; a gateway from before this says nothing. */
  partial?: boolean;
  /** What wasn't read; a gateway from before this only says that something wasn't. */
  unread?: { files: string[]; many: boolean };
};

export type Detail = {
  repo: string;
  skill: string;
  sha: string;
  shortSha: string;
  committedAt: string | null;
  description: string;
  official: boolean;
  installs: number | null;
  license: string | null;
  readme: string;
  files: { path: string; size: number }[];
  filesTruncated: boolean;
  runs: Runs;
  audit: Audit | null;
};

export type WhereBot = {
  slug: string;
  remote: boolean;
  driver: "claude" | "codex" | "other";
  has: boolean;
  commit: string | null;
  upToDate: boolean;
};

export type StepName = "fetched" | "checked" | "copying" | "recording" | "telling";
export type StepState = "waiting" | "active" | "done" | "failed";
export type BotOutcome = {
  slug: string;
  state: "waiting" | "active" | "added" | "failed" | "skipped";
  message: string | null;
  folders: string[];
};
export type Job = {
  id: string;
  repo: string;
  skill: string;
  sha: string;
  status: "running" | "done" | "failed" | "cancelled";
  steps: Record<StepName, StepState>;
  at: number;
  bots: BotOutcome[];
  error: string | null;
};

export type InstalledSkill = {
  name: string;
  description: string;
  /** `computer`: copied from the owner's own skills of Claude Code or Codex. */
  origin: "store" | "hand" | "computer";
  modified: boolean;
  repo: string | null;
  commit: string | null;
  folders: string[];
  /** The tools its header pre-approves, or null. */
  allowedTools?: string | null;
  /** The bot has a "Never" rule, made after this skill was added, that these pre-approved tools go around. */
  bypassesNever?: boolean;
};
export type SkillUpdate = { name: string; to: string; toShort: string };
export type FileChange = {
  path: string;
  change: "added" | "removed" | "changed";
  added: number;
  removed: number;
  script: boolean;
};
export type Diff = {
  from: string | null;
  to: string | null;
  shortFrom: string | null;
  shortTo: string | null;
  files: FileChange[];
  notes: string[];
  audit: Audit | null;
};

export type Confirmation = { kind: "codex" | "risk" | "permissions" | "unread"; slug?: string; verdict?: string };
export class StoreError extends Error {
  status: number;
  code: string | null;
  reasons: Confirmation[];
  constructor(message: string, status: number, code: string | null, reasons: Confirmation[] = []) {
    super(message);
    this.status = status;
    this.code = code;
    this.reasons = reasons;
  }
}

/** An answer with no hidden or reordering characters in any of its words: a skill's are its author's. */
function readable(value: unknown): unknown {
  if (typeof value === "string") return plainText(value);
  if (Array.isArray(value)) return value.map(readable);
  if (value && typeof value === "object")
    return Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, readable(entry)]));
  return value;
}

async function call<T>(path: string, init: RequestInit = {}): Promise<T> {
  let response: Response;
  try {
    response = await fetch(path, { ...init, headers: init.body ? { "content-type": "application/json" } : undefined });
  } catch (error) {
    if ((error as { name?: string })?.name === "AbortError") throw error;
    throw new StoreError(t("skills.error.offline"), 0, "offline");
  }
  const body = readable(await response.json().catch(() => ({}))) as {
    error?: string;
    code?: string;
    reasons?: Confirmation[];
  };
  if (!response.ok)
    throw new StoreError(
      body.error ?? `HTTP ${response.status}`,
      response.status,
      typeof body.code === "string" ? body.code : null,
      Array.isArray(body.reasons) ? body.reasons : [],
    );
  return body as T;
}

const q = (params: Record<string, string | undefined>) =>
  Object.entries(params)
    .filter(([, value]) => value)
    .map(([key, value]) => `${key}=${encodeURIComponent(value!)}`)
    .join("&");

export const searchStore = (
  params: { q: string; tab: "popular" | "official"; category: string },
  signal?: AbortSignal,
) =>
  // i18n-ok (a route)
  call<SearchOutcome>(`/api/skills/search?${q({ q: params.q, tab: params.tab, category: params.category })}`, {
    signal,
  });
export const getDetail = (repo: string, skill: string, sha?: string) =>
  // i18n-ok (a route)
  call<Detail>(`/api/skills/detail?${q({ repo, skill, sha })}`);
export const getRepoSkills = (link: string) =>
  call<{ repo: string; sha: string; skill: string | null; skills: { name: string; description: string }[] }>(
    `/api/skills/repo?${q({ link })}`, // i18n-ok (a route)
  );
export const getWhere = (repo: string, skill: string, sha: string) =>
  // i18n-ok (a route)
  call<{ bots: WhereBot[] }>(`/api/skills/where?${q({ repo, skill, sha })}`).then((answer) => answer.bots);
export const startInstall = (body: { repo: string; skill: string; sha: string; bots: string[]; confirm?: boolean }) =>
  call<{ job: Job }>("/api/skills/install", { method: "POST", body: JSON.stringify(body) }).then(
    (answer) => answer.job,
  );
export const getJob = (id: string) =>
  call<{ job: Job }>(`/api/skills/jobs/${encodeURIComponent(id)}`).then((answer) => answer.job);
export const cancelJob = (id: string) =>
  call<{ cancelled: boolean }>(`/api/skills/jobs/${encodeURIComponent(id)}/cancel`, { method: "POST" });
const bot = (slug: string) => `/api/bots/${encodeURIComponent(slug)}/skills`;
export const getInstalled = (slug: string) =>
  call<{ skills: InstalledSkill[] }>(bot(slug)).then((answer) => answer.skills);
export const getUpdates = (slug: string) =>
  call<{ updates: SkillUpdate[] }>(`${bot(slug)}/updates`).then((answer) => answer.updates);
export const getDiff = (slug: string, name: string, to?: string) =>
  call<Diff>(`${bot(slug)}/${encodeURIComponent(name)}/diff${to ? `?to=${to}` : ""}`);
export const removeInstalled = (slug: string, name: string) =>
  call<{ removed: boolean }>(`${bot(slug)}/${encodeURIComponent(name)}`, { method: "DELETE" });

/** `48k`, `1.2k`, `9.8k`, `312`: a card's installs, short. */
export function compactInstalls(count: number): string {
  // Portuguese has its own short form ("22 mil"); English keeps the 48k the cards were drawn with.
  if (getLocale() !== "en") return new Intl.NumberFormat(getLocale(), { notation: "compact" }).format(count);
  if (count < 1000) return String(count);
  const value = count < 10_000 ? Math.round(count / 100) / 10 : Math.round(count / 1000);
  if (count >= 1_000_000) return `${Math.round(count / 100_000) / 10}M`;
  return `${value}k`;
}

/** `4 days ago`, `2 hours ago`, `just now`: in the browser's language. */
export function agoText(iso: string | null | undefined, now = Date.now()): string | null {
  const then = iso ? Date.parse(iso) : NaN;
  if (!Number.isFinite(then)) return null;
  const seconds = Math.round((then - now) / 1000);
  if (Math.abs(seconds) < 60) return t("skills.ago.now");
  const formatter = new Intl.RelativeTimeFormat(getLocale(), { numeric: "auto" });
  for (const [unit, size] of [
    ["year", 31_536_000],
    ["month", 2_592_000],
    ["day", 86_400],
    ["hour", 3600],
    ["minute", 60],
  ] as const) {
    if (Math.abs(seconds) >= size) return formatter.format(Math.round(seconds / size), unit);
  }
  return t("skills.ago.now");
}

/** The clock time an old answer was saved ("10:12"), in the browser's locale. */
export const clockOf = (iso: string) =>
  new Date(iso).toLocaleTimeString(getLocale(), { hour: "numeric", minute: "2-digit" });

export const verdictWords = (verdict: Audit["verdict"]): string => t(`skills.verdict.${verdict}`);

/** The five steps of an add, in a person's words, each with the line of detail the design shows under it. */
export function stepsOf(
  job: Job,
  view: { botName: string; repo: string; shortSha: string; files: number | null; folders: string[] },
) {
  const own = view.folders.length ? view.folders.join(" · ") : ".claude/skills · .agents/skills";
  return [
    { id: "fetched" as const, title: t("skills.step.fetched"), detail: `${view.repo} @ ${view.shortSha}` },
    {
      id: "checked" as const,
      title: t("skills.step.checked"),
      detail: view.files ? t("skills.step.checkedFiles", { count: view.files }) : t("skills.step.checkedNone"),
    },
    { id: "copying" as const, title: t("skills.step.copying", { name: view.botName }), detail: own },
    { id: "recording" as const, title: t("skills.step.recording"), detail: "skills-lock.json" },
    {
      id: "telling" as const,
      title: t("skills.step.telling"),
      detail: t("skills.step.tellingDetail", { name: view.botName }),
    },
  ].map((step) => ({ ...step, state: job.steps[step.id] }));
}

/** What a skill does without the bot, or its owner, being asked first: each needs a yes of its own before it is added or updated. */
export const powersOf = (runs: Runs): string[] => [
  ...(runs.inline?.length ? [t("skills.add.power.inline")] : []),
  ...(runs.hooks ? [t("skills.add.power.hooks")] : []),
  ...(runs.allowedTools ? [t("skills.add.power.tools", { tools: runs.allowedTools })] : []),
];

/** What of a skill nobody read, in words, or null when all of it was: a command may be there, so it needs a yes of its own. */
export function unreadOf({ partial, unread }: Pick<Runs, "partial" | "unread">): string | null {
  if (!partial) return null;
  const files = (unread?.files ?? []).map(plainText);
  const more = files.length - 3;
  const said = [
    ...files.slice(0, 3),
    ...(more > 0 ? [t("skills.unread.more", { count: more })] : []),
    ...(unread?.many ? [t("skills.unread.many")] : []),
  ];
  return said.length ? fmt.list(said) : t("skills.unread.some");
}

/** A skill's name as an icon: the few the design shows, then a plain puzzle piece. */
export function iconKey(
  name: string,
): "file" | "table" | "palette" | "mail" | "bulb" | "money" | "code" | "globe" | "pen" | "puzzle" {
  const n = name.toLowerCase();
  if (/pdf|doc|word|report|markdown|text|contrat|relat[oó]rio/.test(n)) return "file";
  if (/xls|sheet|table|csv|excel|data|planilha|tabela/.test(n)) return "table";
  if (/design|frontend|ui|css|art|canvas|theme/.test(n)) return "palette";
  if (/mail|inbox|triage|gmail/.test(n)) return "mail";
  if (/brain|idea|plan|think|research/.test(n)) return "bulb";
  if (/nfse|invoice|finance|tax|nota|fiscal|money|budget/.test(n)) return "money";
  if (/code|git|test|debug|review|dev|build/.test(n)) return "code";
  if (/web|browser|http|site|scrape|search/.test(n)) return "globe";
  if (/write|blog|copy|edit|slide|ppt|escrev|traduz/.test(n)) return "pen";
  return "puzzle";
}

/** What the failure of a search means to a person, from the gateway's answer. */
export function failureOf(error: unknown): StoreFailure {
  const code = (error as { code?: string | null })?.code;
  return code === "offline" ? "offline" : code === "down" ? "down" : "other";
}

/** A link that opens a prefilled issue for a skill that couldn't be added: only what the person already saw, nothing of their machine. */
export function reportUrl(skill: string, repo: string, sha: string, message: string): string {
  // The issue goes to a repository written in English: its words stay English whatever the app speaks.
  const title = `Skills store: couldn't add "${skill}"`; // i18n-ok
  const body = `Skill: ${skill}\nSource: ${repo}\nCommit: ${sha}\n\nWhat Kinbot said: ${message}\n`;
  return `https://github.com/nitoba/kinbot/issues/new?${q({ title, body })}`; // i18n-ok
}
