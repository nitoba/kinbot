// The cards of "What <bot> knows about you" (issue #66, boards `17 · Memory`): the hero, the amber "Keep it?" card, About you
// and How <bot> remembers. The timeline is MemoryRecent.tsx, the sheet MemorySettingsSheet.tsx, the page that holds them MemoryView.tsx.
import { clsx } from "clsx";
import {
  CheckIcon,
  ChevronRightIcon,
  FileTextIcon,
  GlobeIcon,
  Link2Icon,
  LockIcon,
  MailIcon,
  Settings2Icon,
  ShieldCheckIcon,
  SparklesIcon,
  XIcon,
  ZapIcon,
} from "../../icons";
import { useEffect, useState } from "react";
import {
  agoWords,
  factValue,
  keepItShort,
  keepItTitle,
  MEMORY_GROUP_LABELS,
  MEMORY_GROUPS,
  shortUrl,
  type MemoryEntry,
  type MemoryGroup,
  type MemoryMode,
  type MemoryStats,
  type OutsideKind,
} from "../../../../shared/memory-review.mts";
import { faceStatusOf } from "../../lib/kinbot/faceBadge";
import { MaskedText } from "./SecretMark";
import { botStatus, useApp } from "../../store";
import type { Bot } from "../../lib/types";
import { Pill } from "../ui";
import { StatusFace } from "./StatusFace";
import { t } from "../../lib/i18n";

/** The one green button of the page: Keep, and Save on what you write. The bot's own colour, as New chat wears it. */
export function KeepButton({ children, className, ...rest }: React.ButtonHTMLAttributes<HTMLButtonElement>) {
  return (
    <button
      type="button"
      {...rest}
      className={clsx(
        "inline-flex h-9 items-center justify-center gap-1.5 rounded-lg bg-success px-4 text-[13.5px] font-semibold text-[var(--on-success,#0b0d10)] hover:opacity-90 disabled:opacity-50",
        className,
      )}
    >
      {children}
    </button>
  );
}

/** A number that rolls like an odometer when it changes: each digit is its own column, keyed on the digit. */
export function RollNumber({ value, className }: { value: number; className?: string }) {
  const text = String(Math.max(0, Math.trunc(value)));
  return (
    <span className={clsx("kin-mr-roll inline-flex tabular-nums", className)} aria-label={text} role="text">
      {text.split("").map((digit, index) => (
        <span key={`${text.length - index}:${digit}`} aria-hidden="true" className="kin-mr-digit inline-block">
          {digit}
        </span>
      ))}
    </span>
  );
}

const MODE_PILL: Record<MemoryMode, { label: string; tone: string; icon: typeof ZapIcon }> = {
  auto: {
    get label() {
      return t("memCards.savesOwn");
    },
    tone: "bg-success-bg text-success-text",
    icon: SparklesIcon,
  },
  "ask-all": {
    get label() {
      return t("memCards.asksFirst");
    },
    tone: "bg-warn-bg text-warn-text",
    icon: ShieldCheckIcon,
  },
  off: {
    get label() {
      return t("words.off");
    },
    tone: "bg-fill-2 text-muted",
    icon: XIcon,
  },
};

/** Re-renders every half minute, so "2 min since the last one" stays true while the page is open. */
function useNow(everyMs = 30_000) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), everyMs);
    return () => clearInterval(timer);
  }, [everyMs]);
  return now;
}

export function MemoryHero({
  bot,
  stats,
  mode,
  onSettings,
}: {
  bot: Bot;
  stats: MemoryStats;
  mode: MemoryMode;
  onSettings: () => void;
}) {
  const status = useApp((state) => faceStatusOf(botStatus(bot, state)));
  const now = useNow();
  const pill = MODE_PILL[mode];
  const Icon = pill.icon;
  const since = agoWords(stats.lastAt, now);
  return (
    <section
      aria-label={t("memCards.aboutYou", { name: bot.name })}
      className="kin-mr-hero flex flex-wrap items-center gap-x-4 gap-y-3 rounded-2xl border border-line bg-card px-4 py-3.5"
    >
      <StatusFace bot={bot} status={status} size={56} threadId={bot.mainThreadId} />
      <div className="min-w-0 flex-1 basis-[220px]">
        <h2 className="font-display text-[20px] leading-6 font-semibold">
          {t("memCards.aboutYou", { name: bot.name })}
        </h2>
        <p className="mt-1 flex flex-wrap items-baseline gap-x-3 text-[13px] text-muted">
          <span>
            <RollNumber value={stats.remembered} className="text-[15px] font-semibold text-fg" />{" "}
            {t("memCards.remembered")}
          </span>
          <span>
            <RollNumber value={stats.writtenByYou} className="text-[15px] font-semibold text-fg" />{" "}
            {t("memCards.written")}
          </span>
          {since && (
            <span>
              <span className="text-[15px] font-semibold text-fg tabular-nums">{since}</span> {t("memCards.sinceLast")}
            </span>
          )}
        </p>
      </div>
      <button
        type="button"
        onClick={onSettings}
        aria-label={t("memCards.settings", { label: pill.label })}
        className={clsx(
          "kin-mr-pill inline-flex min-h-8 items-center gap-1.5 rounded-full px-3 text-[12.5px] font-medium",
          pill.tone,
        )}
      >
        <Icon size={13} aria-hidden="true" />
        {pill.label}
      </button>
    </section>
  );
}

const OUTSIDE_ICON: Record<OutsideKind, typeof GlobeIcon> = {
  web: GlobeIcon,
  email: MailIcon,
  file: FileTextIcon,
  other: Link2Icon,
};

/** The disc a memory wears: where it came from, in a colour. Outside content is amber; what you wrote is plain with a pen. */
export function SourceIcon({ source }: { source: MemoryEntry["source"] }) {
  const Outside = OUTSIDE_ICON[source.outside ?? "other"];
  return <Outside size={15} aria-hidden="true" />;
}

export function KeepCard({
  name,
  entry,
  busy,
  leaving,
  onKeep,
  onDecline,
}: {
  name: string;
  entry: MemoryEntry;
  busy: boolean;
  leaving: boolean;
  onKeep: () => void;
  onDecline: () => void;
}) {
  const kind = entry.source.outside ?? null;
  const Icon = OUTSIDE_ICON[kind ?? "other"];
  const link = entry.source.url ? shortUrl(entry.source.url) : (entry.source.fileName ?? entry.source.label);
  return (
    <section
      aria-label={t("memCards.waitingYes")}
      data-leaving={leaving ? "" : undefined}
      className="kin-mr-keep overflow-hidden rounded-2xl border border-warn bg-card"
    >
      <div className="flex items-start gap-3 bg-warn-bg px-4 py-2.5">
        <span className="mt-0.5 grid size-8 shrink-0 place-items-center rounded-full bg-fill-2 text-warn-text">
          <Icon size={16} aria-hidden="true" />
        </span>
        <div className="min-w-0">
          <h3 className="text-[14px] font-semibold text-warn-text max-[640px]:hidden">{keepItTitle(name, kind)}</h3>
          <h3 className="hidden text-[13.5px] font-semibold text-warn-text max-[640px]:block">{keepItShort(kind)}</h3>
          <p className="text-[12.5px] text-muted max-[640px]:hidden">{t("memCards.outside")}</p>
        </div>
      </div>
      <div className="px-4 pt-3 pb-3.5">
        <p className="text-[15.5px] leading-6 font-medium [overflow-wrap:anywhere]">
          <MaskedText text={entry.text} />
        </p>
        <p className="mt-1 flex items-center gap-1.5 text-[12.5px] text-muted">
          <Link2Icon size={12} aria-hidden="true" className="shrink-0" />
          <span className="min-w-0 truncate">
            {link}
            {entry.source.quote ? ` · ${entry.source.quote}` : ""}
          </span>
        </p>
        {entry.source.why && <p className="kin-mr-why mt-0.5 text-[12.5px] text-muted">{entry.source.why}</p>}
        <div className="mt-3 flex justify-end gap-2 max-[640px]:grid max-[640px]:grid-cols-[1.2fr_1fr]">
          <Pill
            variant="soft"
            className="h-9 px-4 max-[640px]:order-2 max-[640px]:h-11"
            disabled={busy}
            onClick={onDecline}
          >
            {t("memCards.dontKeep")}
          </Pill>
          <KeepButton className="max-[640px]:order-1 max-[640px]:h-11" disabled={busy} onClick={onKeep}>
            <CheckIcon size={15} aria-hidden="true" /> {t("words.keep")}
          </KeepButton>
        </div>
      </div>
    </section>
  );
}

/** "Waiting for you 3": more than one thing waits (or "Ask me first" is on): a compact row each, with its own Keep. */
export function WaitingList({
  entries,
  busy,
  onKeep,
  onDecline,
}: {
  entries: MemoryEntry[];
  busy: ReadonlySet<string>;
  onKeep: (entry: MemoryEntry) => void;
  onDecline: (entry: MemoryEntry) => void;
}) {
  return (
    <section aria-label={t("words.waitingForYou")}>
      <h3 className="mb-2 flex items-center gap-2 text-[15px] font-semibold">
        {t("words.waitingForYou")}{" "}
        <span className="kin-mr-count grid min-w-5 place-items-center rounded-full bg-warn-bg px-1.5 text-[11.5px] text-warn-text">
          {entries.length}
        </span>
      </h3>
      <ul className="flex flex-col gap-2">
        {entries.map((entry) => {
          const Icon = entry.source.kind === "outside" ? OUTSIDE_ICON[entry.source.outside ?? "other"] : Link2Icon;
          return (
            <li
              key={entry.id}
              data-leaving={busy.has(entry.id) ? "" : undefined}
              className="kin-mr-keep kin-mr-wait flex flex-wrap items-center gap-x-3 gap-y-2 rounded-xl border border-line bg-card px-3 py-2.5"
            >
              <span
                className={clsx(
                  "grid size-8 shrink-0 place-items-center rounded-full",
                  entry.source.kind === "outside" ? "bg-warn-bg text-warn-text" : "bg-success-bg text-success-text",
                )}
              >
                <Icon size={15} aria-hidden="true" />
              </span>
              <div className="min-w-0 flex-1 basis-[200px]">
                <p className="text-[14px] font-medium [overflow-wrap:anywhere]">
                  <MaskedText text={entry.text} />
                </p>
                <p className="truncate text-[12px] text-muted">
                  {entry.source.kind === "outside"
                    ? `${entry.source.url ? shortUrl(entry.source.url) : entry.source.label}`
                    : `${entry.source.kind === "routine" ? t("words.routine") : t("words.chat")} · ${entry.source.label}`}
                </p>
              </div>
              <div className="flex gap-2">
                <KeepButton
                  className="h-8 px-3.5 text-[12.5px]"
                  disabled={busy.has(entry.id)}
                  onClick={() => onKeep(entry)}
                >
                  <CheckIcon size={14} aria-hidden="true" /> {t("words.keep")}
                </KeepButton>
                <Pill
                  variant="soft"
                  className="h-8 px-3 text-[12.5px]"
                  disabled={busy.has(entry.id)}
                  onClick={() => onDecline(entry)}
                >
                  {t("memCards.dontKeep")}
                </Pill>
              </div>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

/** The facts the bot (or you) gave a short name to, grouped; what you wrote has a lock. Everything else is one plain line. */
export function AboutYou({
  entries,
  total,
  onSeeAll,
  expanded,
  collapsed,
}: {
  entries: MemoryEntry[];
  total: number;
  onSeeAll: () => void;
  expanded: boolean;
  collapsed?: boolean;
}) {
  const groups = MEMORY_GROUPS.map((group) => ({
    group,
    // What you wrote first (Name, Time zone), then what it learned, newest first: the board's order.
    items: entries
      .filter((entry) => entry.group === group)
      .toSorted((a, b) => Number(b.author === "owner") - Number(a.author === "owner")),
  })).filter((entry) => entry.items.length > 0);
  const ungrouped = entries.filter((entry) => !entry.group);
  const fits = (items: MemoryEntry[]) => (expanded ? items : items.slice(0, 5));
  return (
    <section
      aria-label={t("words.aboutYouTitle")}
      className="rounded-2xl border border-line bg-card px-4 pt-3.5 pb-3"
      hidden={collapsed}
    >
      <header className="flex items-baseline justify-between">
        <h3 className="text-[15px] font-semibold">{t("words.aboutYouTitle")}</h3>
        <span className="text-[12.5px] text-muted">{t("memCards.things", { count: total })}</span>
      </header>
      {entries.length === 0 && <p className="py-4 text-[13px] text-muted">{t("memCards.factsHint")}</p>}
      {groups.map(({ group, items }) => (
        <FactGroup key={group} title={MEMORY_GROUP_LABELS[group as MemoryGroup]} items={fits(items)} />
      ))}
      {ungrouped.length > 0 && <FactGroup title={groups.length ? t("words.more") : null} items={fits(ungrouped)} />}
      <footer className="mt-2 flex items-center justify-between border-t border-line pt-2.5 text-[12.5px]">
        <button
          type="button"
          onClick={onSeeAll}
          className="inline-flex min-h-8 items-center gap-1 text-success-text hover:underline"
        >
          {expanded ? t("memCards.showFewer") : t("memCards.seeAll", { total })}{" "}
          <ChevronRightIcon size={14} aria-hidden="true" className={expanded ? "-rotate-90" : undefined} />
        </button>
        <span className="inline-flex items-center gap-1.5 text-muted">
          <LockIcon size={12} aria-hidden="true" /> {t("memCards.youWrote")}
        </span>
      </footer>
    </section>
  );
}

function FactGroup({ title, items }: { title: string | null; items: MemoryEntry[] }) {
  return (
    <div className="mt-2">
      {title && (
        <h4 className="pt-1.5 pb-0.5 text-[11.5px] font-medium tracking-wide text-text-subtle uppercase">{title}</h4>
      )}
      <ul className="divide-y divide-line">
        {items.map((entry) => (
          <li key={entry.id} className="kin-mr-fact flex min-h-11 items-center gap-3 py-2 text-[13.5px]">
            {entry.label && <span className="w-[34%] shrink-0 text-muted">{entry.label}</span>}
            <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">{factValue(entry)}</span>
            {entry.author === "owner" ? (
              <LockIcon size={14} className="shrink-0 text-muted" aria-label={t("memCards.youWroteTitle")} />
            ) : (
              <SparklesIcon size={13} className="shrink-0 text-text-subtle" aria-label={t("memCards.learned")} />
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}

export function HowItWorks({ name, onSettings }: { name: string; onSettings: () => void }) {
  const rows = [
    { icon: ZapIcon, title: t("memCards.savesOwn"), body: t("memCards.fromChats") },
    { icon: ShieldCheckIcon, title: t("memCards.asksYouFirst"), body: t("memCards.anything") },
    { icon: LockIcon, title: t("memCards.neverTouches"), body: t("memCards.cleanupSkips") },
  ];
  return (
    <section
      aria-label={t("memCards.how", { name })}
      className="rounded-2xl border border-line bg-card px-4 pt-3.5 pb-3.5"
    >
      <h3 className="mb-2 text-[15px] font-semibold">{t("memCards.how", { name })}</h3>
      <ul className="flex flex-col gap-2.5">
        {rows.map(({ icon: Icon, title, body }) => (
          <li key={title} className="flex items-start gap-3">
            <span className="grid size-8 shrink-0 place-items-center rounded-lg bg-fill-2 text-muted">
              <Icon size={15} aria-hidden="true" />
            </span>
            <div className="min-w-0">
              <p className="text-[14px] font-medium">{title}</p>
              <p className="text-[12.5px] text-muted">{body}</p>
            </div>
          </li>
        ))}
      </ul>
      <button
        type="button"
        onClick={onSettings}
        className="mt-3 flex min-h-10 w-full items-center gap-2 rounded-lg bg-fill-2 px-3 text-left text-[13.5px] hover:bg-hover"
      >
        <Settings2Icon size={14} aria-hidden="true" className="text-muted" />
        <span className="flex-1">{t("words.memorySettings")}</span>
        <ChevronRightIcon size={14} aria-hidden="true" className="text-muted" />
      </button>
    </section>
  );
}
