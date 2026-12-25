// The plain alerts (#291, board 41 section 1): the plan's limit with the time it comes back, no internet with the message
// kept and "Back" when it is, a connected app that paused; and on Home, the quiet hours while they hold (#289). The same
// sentence the gateway pushes to the phone (shared/limit-alert.mts), never a provider's or an app's error.
import { useEffect, useRef, useState, type ReactNode } from "react";
import { HourglassIcon, MailIcon, MoonIcon, WifiIcon, WifiOffIcon } from "../../icons";
import { getLocale, t } from "../../lib/i18n";
import { useOutbox, useOutboxTotal } from "../../lib/kinbot/offline";
import { openNeeds, openSettings, useApp } from "../../store";
import { resumeGatewayEvents } from "../../store/events";
import type { Bot, Provider, ThreadShell } from "../../lib/types";
import { appQuotaOf } from "../../../../shared/app-quota.mts";
import {
  knownProvider,
  limitChatLine,
  limitHomeLine,
  limitedRun,
  limitOf,
  limitTitle,
  providerName,
} from "../../../../shared/limit-alert.mts";
import { quietUntil, readNotifyRules } from "../../../../shared/notify-rules.mts";
import { spokenTime, spokenWhen } from "../../../../shared/spoken-time.mts";
import { Pill } from "../ui";
import { Card, Tile, type CardTone } from "./finish";
import type { ReserveView } from "../../../../shared/reserve.mts";
import { useReserve } from "../../lib/kinbot/reserve";
import { limitTaken } from "../../lib/kinbot/reserveWaits";

/** One alert: what happened, one line, one action. The chat's sits in the conversation; Home's leads the page. */
export function Alert({
  tone,
  tint: own,
  icon,
  title,
  action,
  compact,
  children,
  ...rest
}: {
  tone: CardTone | "info";
  /** A colour of its own for an alert that is no state (the quiet hours' night). */
  tint?: string;
  icon: ReactNode;
  title: ReactNode;
  action?: ReactNode;
  compact?: boolean;
  children?: ReactNode;
} & Omit<React.HTMLAttributes<HTMLDivElement>, "title">) {
  const tint = own ?? (tone === "info" ? undefined : tone);
  return (
    <Card
      {...rest}
      tint={own}
      role={tone === "danger" ? "alert" : "status"}
      tone={tone === "info" ? undefined : tone}
      className="kin-alert kin-swap"
      data-compact={compact || undefined}
      data-alert={tone}
    >
      <Tile size={compact ? 30 : 40} tint={tint}>
        {icon}
      </Tile>
      <div className="kin-alert-copy">
        <strong>{title}</strong>
        {children && <span>{children}</span>}
      </div>
      {action}
    </Card>
  );
}

const zoneOf = (settings: { timezone?: string } | null | undefined) => settings?.timezone?.trim() || undefined;

/** The plan's name ("Claude") for a provider Kinbot knows, else the provider's own name, else what its instance is called. */
const nameOf = (providers: readonly Provider[], instanceId: string | null | undefined) => {
  const provider = providers.find((entry) => entry.instanceId === instanceId);
  return (
    knownProvider(instanceId) ??
    knownProvider(provider?.driver) ??
    (provider?.displayName?.trim() || providerName(instanceId))
  );
};

/** Ticks once a minute while it is shown, so "in a few minutes" and the quiet window follow the clock. */
export function useMinute(): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 60_000);
    return () => window.clearInterval(timer);
  }, []);
  return now;
}

/** In a conversation its provider stopped for the plan's limit: who answers when, and that the message is kept. */
export function LimitNotice({ bot, threadId }: { bot: Bot; threadId: string }) {
  const thread = useApp((state) => state.threads[threadId]);
  const providers = useApp((state) => state.providers);
  const zone = useApp((state) => zoneOf(state.settings));
  const now = useMinute();
  const taken = useReserve((state) => !!thread && limitTaken(state.view, threadId, limitedRun(thread)));
  const limit = limitOf(thread);
  if (!thread || !limit || taken) return null; // (#423) the reserve's card says what happens
  const locale = getLocale();
  return (
    <Alert
      compact
      tone="warn"
      icon={<HourglassIcon size={16} />}
      title={limitTitle(locale, nameOf(providers, thread.modelSelection?.instanceId))}
      action={
        <Pill variant="soft" onClick={() => openSettings("usage-stats")}>
          {t("alert.seeUsage")}
        </Pill>
      }
      data-limit={bot.slug}
    >
      {limitChatLine(locale, bot.name, limit.resetAt, now, zone)}
    </Alert>
  );
}

/** "Back · Message sent.", for a few seconds after the connection returns. */
export function BackNotice({ threadId }: { threadId: string | null | undefined }) {
  const offline = useApp((state) => state.offline);
  const waiting = useOutbox(threadId).length;
  const before = useRef({ offline, waiting });
  const [back, setBack] = useState<{ count: number } | null>(null);
  useEffect(() => {
    const was = before.current;
    before.current = { offline, waiting };
    if (was.offline && !offline) setBack({ count: was.waiting });
    if (offline) setBack(null);
  }, [offline, waiting]);
  useEffect(() => {
    if (!back) return;
    const timer = window.setTimeout(() => setBack(null), 4000);
    return () => window.clearTimeout(timer);
  }, [back]);
  if (!back) return null;
  return (
    <div role="status" className="kin-back-bar flex min-h-12 shrink-0 items-center gap-3 px-4 py-2 text-[13px]">
      <WifiIcon size={15} aria-hidden="true" className="shrink-0 text-success-text" />
      <p className="min-w-0 flex-1">
        <strong className="font-semibold">{t("alert.back.title")}</strong>
        <span className="text-muted">
          {" · "}
          {back.count > 0 ? t("alert.back.sent", { count: back.count }) : t("alert.back.text")}
        </span>
      </p>
    </div>
  );
}

/** Whether the device itself has no network, as the browser says it. */
export function useBrowserOffline(): boolean {
  const [down, setDown] = useState(() => typeof navigator !== "undefined" && navigator.onLine === false);
  useEffect(() => {
    const update = () => setDown(navigator.onLine === false);
    window.addEventListener("online", update);
    window.addEventListener("offline", update);
    return () => {
      window.removeEventListener("online", update);
      window.removeEventListener("offline", update);
    };
  }, []);
  return down;
}

/** A connected app's quota, in the place of its error under a call: who paused what, until when, and that the bot retries. */
export function AppQuotaNote({ error, where, bot }: { error: string; where: string | null; bot?: string }) {
  const zone = useApp((state) => zoneOf(state.settings));
  const now = useMinute();
  const quota = appQuotaOf(error, where, now);
  if (!quota) return null;
  const locale = getLocale();
  const when = quota.until === null ? t("when.soon") : spokenWhen(locale, quota.until, now, zone);
  return (
    <Alert
      compact
      tone="warn"
      icon={<MailIcon size={15} />}
      title={t(quota.daily ? "alert.app.pausedToday" : "alert.app.paused", { vendor: quota.vendor, app: quota.app })}
      data-app-quota={quota.app}
    >
      {bot ? t("alert.app.why", { when, bot }) : t("alert.app.whyNoBot", { when })}
    </Alert>
  );
}

/** Whether `error` under a call is a known app's quota, so the call shows the sentence instead. */
export const isAppQuota = (error: string | null, where: string | null) => !!appQuotaOf(error, where, Date.now());

/** The bots whose conversations wait for a plan, grouped by provider, soonest back first. */
function limits(threads: Record<string, ThreadShell>, bots: Record<string, Bot>, reserve: ReserveView | null) {
  const byThread = new Map<string, Bot>();
  for (const bot of Object.values(bots)) if (bot.mainThreadId && !bot.hidden) byThread.set(bot.mainThreadId, bot);
  const groups = new Map<string, { instanceId: string; resetAt: number | null; bots: string[] }>();
  for (const thread of Object.values(threads)) {
    const limit = limitOf(thread);
    const bot = byThread.get(thread.id);
    if (!limit || !bot || thread.archivedAt || limitTaken(reserve, thread.id, limitedRun(thread))) continue;
    const instanceId = thread.modelSelection?.instanceId ?? "";
    const group = groups.get(instanceId) ?? { instanceId, resetAt: limit.resetAt, bots: [] };
    if (limit.resetAt !== null && (group.resetAt === null || limit.resetAt > group.resetAt))
      group.resetAt = limit.resetAt;
    if (!group.bots.includes(bot.name)) group.bots.push(bot.name);
    groups.set(instanceId, group);
  }
  return [...groups.values()].toSorted((a, b) => (a.resetAt ?? Infinity) - (b.resetAt ?? Infinity));
}

/** What Home says before everything else: no connection, a plan at its limit, the quiet hours holding. */
export function HomeAlerts({ needs }: { needs: number }) {
  const offline = useApp((state) => state.offline);
  const threads = useApp((state) => state.threads);
  const bots = useApp((state) => state.bots);
  const providers = useApp((state) => state.providers);
  const settings = useApp((state) => state.settings);
  const deviceDown = useBrowserOffline();
  const waiting = useOutboxTotal();
  const now = useMinute();
  const locale = getLocale();
  const zone = zoneOf(settings);
  const quiet = quietUntil(readNotifyRules(settings?.notify), now, zone);
  const reserve = useReserve((state) => state.view);
  const stopped = limits(threads, bots, reserve);
  if (!offline && !stopped.length && quiet === null) return null;
  return (
    <div className="kin-alerts flex flex-col gap-3">
      {offline && (
        <Alert
          tone="danger"
          icon={<WifiOffIcon size={18} />}
          title={deviceDown ? t("alert.offline.title") : t("alert.offline.homeTitle")}
          data-home-alert="offline"
          action={
            <Pill variant="soft" onClick={() => resumeGatewayEvents()}>
              {t("needs.retry")}
            </Pill>
          }
        >
          {waiting > 0 ? t("alert.offline.home", { count: waiting }) : t("alert.offline.homeNone")}
        </Alert>
      )}
      {stopped.map((group) => (
        <Alert
          key={group.instanceId}
          tone="warn"
          icon={<HourglassIcon size={18} />}
          title={limitTitle(locale, nameOf(providers, group.instanceId))}
          data-home-alert="limit"
          action={
            <Pill variant="soft" onClick={() => openSettings("usage-stats")}>
              {t("alert.seeUsage")}
            </Pill>
          }
        >
          {limitHomeLine(locale, group.bots, group.resetAt, now, zone)}
        </Alert>
      ))}
      {quiet !== null && (
        <Alert
          tone="info"
          tint="var(--info)"
          icon={<MoonIcon size={18} />}
          title={t("alert.quiet.title", { time: spokenTime(locale, quiet, zone) })}
          data-home-alert="quiet"
          action={
            needs > 0 && (
              <Pill variant="soft" onClick={() => openNeeds()}>
                {t("alert.see")}
              </Pill>
            )
          }
        >
          {needs > 0 ? t("alert.quiet.waiting", { count: needs }) : t("alert.quiet.none")}
        </Alert>
      )}
    </div>
  );
}
