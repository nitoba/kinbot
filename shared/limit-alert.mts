// The plan's limit, in one sentence (#291): "Claude hit its 5-hour limit. Atlas answers at 18h40." T3 marks a conversation whose
// provider refused for its plan's limit with `limitRecovery` (the run it stopped, when the plan is back, whether it resumes on
// its own). The chat, Home and the push all build their sentence here.
import { translate, type Locale } from "./i18n/index.mts";
import { spokenWhen } from "./spoken-time.mts";

export type LimitWindow = "fiveHour" | "weekly";

/** When a conversation waits for its plan, or null when it doesn't. `resetAt` null: T3 gave no time it could read. */
export function limitOf(thread: { limitRecovery?: unknown } | null | undefined): { resetAt: number | null } | null {
  const recovery = thread?.limitRecovery;
  if (!recovery || typeof recovery !== "object") return null;
  const at = Date.parse(String((recovery as { resetAt?: unknown }).resetAt ?? ""));
  return { resetAt: Number.isFinite(at) ? at : null };
}

/** The run a plan's limit stopped, as T3 says it. */
export function limitedRun(thread: { limitRecovery?: unknown; latestRunId?: string | null }): string | null {
  const { runId } = (thread.limitRecovery ?? {}) as { runId?: unknown };
  return typeof runId === "string" && runId ? runId : (thread.latestRunId ?? null);
}

const NAMES: Readonly<Record<string, string>> = {
  claudeAgent: "Claude",
  codex: "Codex",
  cursor: "Cursor",
  opencode: "OpenCode",
  kiro: "Kiro",
  antigravity: "Gemini",
  gemini: "Gemini",
  grok: "Grok",
};

/** The plan's name for a provider Kinbot knows ("Claude", not "Claude Code"), or null. */
export function knownProvider(instanceId: string | null | undefined): string | null {
  const id = instanceId ?? "";
  return NAMES[id] ?? NAMES[id.split(/[-_:]/u)[0] ?? ""] ?? null;
}

/** A provider instance as a person names it, when nothing better is known (the page has the provider's own name). */
export function providerName(instanceId: string | null | undefined): string {
  const id = instanceId ?? "";
  return knownProvider(id) ?? (id ? id[0]!.toUpperCase() + id.slice(1) : "AI");
}

export function limitTitle(locale: Locale, provider: string, window: LimitWindow | null = null): string {
  return window
    ? translate(locale, "alert.limit.titleWindow", { provider, window: translate(locale, `alert.window.${window}`) })
    : translate(locale, "alert.limit.title", { provider });
}

/** "Atlas answers at 18h40. Your message is kept." */
export function limitChatLine(
  locale: Locale,
  bot: string,
  resetAt: number | null,
  now: number,
  timeZone?: string,
): string {
  return resetAt === null
    ? translate(locale, "alert.limit.chatLater", { bot })
    : translate(locale, "alert.limit.chat", { bot, when: spokenWhen(locale, resetAt, now, timeZone) });
}

/** "Atlas and Dev are back at 18h40. Requests and approvals keep working." */
export function limitHomeLine(
  locale: Locale,
  bots: readonly string[],
  resetAt: number | null,
  now: number,
  timeZone?: string,
): string {
  const names = new Intl.ListFormat(locale, { type: "conjunction" }).format(bots);
  return resetAt === null
    ? translate(locale, "alert.limit.homeLater", { bots: names, count: bots.length })
    : translate(locale, "alert.limit.home", {
        bots: names,
        count: bots.length,
        when: spokenWhen(locale, resetAt, now, timeZone),
      });
}

/** "Atlas is back at 18h40. Nothing was lost." */
export function limitPushLine(
  locale: Locale,
  bot: string,
  resetAt: number | null,
  now: number,
  timeZone?: string,
): string {
  return resetAt === null
    ? translate(locale, "alert.limit.pushLater", { bot })
    : translate(locale, "alert.limit.push", { bot, when: spokenWhen(locale, resetAt, now, timeZone) });
}
