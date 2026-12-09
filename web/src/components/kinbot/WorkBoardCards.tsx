// The Work board's cards and columns ("31 · Work" in docs/design). A card is a link: it opens where the work lives
// today (its thread in the app, or T3 Code when it only exists on another machine). The three columns carry different
// weight: what needs you is a short card with its one button, what is working is a large card in the bot's colour with
// its step and its clock, and what is done is a compact row, the failures first. The cards wear the rich card's tokens
// (rich.css) and the styles are in routines-work.css.
import { useEffect, useMemo, useState, type MouseEvent, type ReactNode } from "react";
import { clsx } from "clsx";
import { ArrowUpRightIcon, CircleCheckIcon, MonitorIcon, MonitorOffIcon, TriangleAlertIcon } from "../../icons";
import { t } from "../../lib/i18n";
import { botReferenceKey, selectThread, useApp } from "../../store";
import { workingPhrases } from "../../lib/transcript";
import {
  ageText,
  ASK_LABEL,
  lastSeenText,
  elapsedText,
  finishedText,
  type BoardColumn,
  type BoardItem,
  type BoardMachine,
  type DoneCard,
  type NeedsCard,
  type WorkingCard,
} from "../../lib/kinbot/workBoard";
import { botTokens } from "../../lib/kinbot/botTokens";
import { labels } from "../../lib/kinbot/labels";
import { threadTarget } from "../../lib/t3";
import { Avatar } from "../Avatar";
import { enterOnce } from "../../lib/kinbot/enter";
import { DismissFailure, RetryRoutine } from "./RetryRoutine";
import { ShimmerText, Skeleton } from "./Shimmer";
import { StuckChip } from "./StuckNotice";

function href(item: BoardItem, handoff = false) {
  const target = threadTarget(item.id);
  if (item.inApp) {
    const route = new URLSearchParams({ bot: botReferenceKey(item.bot), thread: target.threadId });
    if (target.environmentId) route.set("environment", target.environmentId);
    return `?${route}`;
  }
  // i18n-ok: an address, not words
  const query = `environmentId=${encodeURIComponent(target.environmentId ?? "")}&threadId=${encodeURIComponent(target.threadId)}`;
  return `/api/thread-link?${query}${handoff ? "&handoff=t3" : ""}`;
}

/** How a card opens: a plain click goes to its thread in the app; a modified click or one for another machine opens as a link. */
function openProps(item: BoardItem) {
  return {
    href: href(item),
    target: item.inApp ? undefined : "_blank",
    rel: item.inApp ? undefined : "noreferrer",
    onClick: (event: MouseEvent<HTMLAnchorElement>) => {
      if (item.inApp && event.button === 0 && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey) {
        event.preventDefault();
        selectThread(item.bot, item.id);
      }
    },
  };
}

/** The card, as a link, in the rich card's skin. */
function CardLink({
  item,
  tone,
  className,
  children,
}: {
  item: BoardItem;
  tone?: "warn" | "danger";
  className?: string;
  children: ReactNode;
}) {
  return (
    <a
      {...openProps(item)}
      ref={enterOnce}
      data-board-card={item.id}
      data-column={item.column}
      data-tone={tone ?? "bot"}
      data-waiting={tone === "warn" ? "" : undefined}
      style={botTokens(item.bot.color)}
      className={clsx("rich-card work-card group", className)}
    >
      {children}
    </a>
  );
}

/** The face, the name and the line under it: the bot (in its colour), then what it is and where it runs. */
function Top({
  item,
  state,
  size = 40,
  aside,
  metaClass,
}: {
  item: BoardItem;
  state: "waiting" | "working" | "happy" | "failed";
  size?: number;
  aside?: ReactNode;
  metaClass?: string;
}) {
  const { bot } = item;
  return (
    <span className="rich-head work-head">
      <Avatar
        shape={bot.shape}
        color={bot.color}
        material={bot.material}
        picture={bot.avatarImage}
        size={size}
        state={state}
        badge
      />
      <span className="rich-head-text">
        <span className="rich-title block">{item.title}</span>
        <span className="rich-sub flex min-w-0 items-baseline gap-1.5">
          <span className="font-display shrink-0 font-semibold text-bot-text">{bot.name}</span>
          <span className={clsx("min-w-0 truncate", metaClass)}>· {item.meta}</span>
        </span>
      </span>
      {aside}
    </span>
  );
}

/** Every card that opens somewhere ends in the same mark: it nudges up and right under the pointer. */
function OpenMark() {
  return (
    <ArrowUpRightIcon
      size={14}
      aria-hidden="true"
      className="kin-open-mark shrink-0 text-muted group-hover:text-fg group-focus-visible:text-fg"
    />
  );
}

const ACTION = { approval: "work.action.viewRequest", question: "work.action.answer" } as const;

/**
 * A failed run: its own red state, apart from the amber of approvals and questions (DESIGN 2026-12-07). The card's
 * face is a link; "Try again" runs the routine that opened it again, and "Open" goes to the thread. It stays on top of
 * the column until it is seen or dismissed.
 */
function FailedCardView({ item, now }: { item: NeedsCard; now: number }) {
  return (
    <div
      ref={enterOnce}
      data-board-card={item.id}
      data-column="needs"
      data-ask="failed"
      data-tone="danger"
      style={botTokens(item.bot.color)}
      className="rich-card work-card"
    >
      <a {...openProps(item)} className="work-card-face group focus-visible:outline-2 focus-visible:outline-focus">
        <Top item={item} state="failed" metaClass="text-danger-text" />
      </a>
      <span className="work-foot">
        <span data-ask="failed" className="rich-chip work-ask" data-tone="danger">
          <TriangleAlertIcon size={12} aria-hidden="true" />
          {ASK_LABEL.failed}
        </span>
        <time dateTime={item.at} className="tabular text-[11.5px] text-muted">
          {ageText(item.at, now)}
        </time>
      </span>
      <span className="work-foot work-foot-actions">
        {item.taskId && <RetryRoutine taskId={item.taskId} botName={item.bot.name} className="work-btn" />}
        <a {...openProps(item)} className="work-btn work-btn-quiet">
          {t("work.action.open")}
          <ArrowUpRightIcon size={12} aria-hidden="true" />
        </a>
        {/* Dismissed, the run leaves Needs you and shows in Done with its red badge. */}
        <DismissFailure id={item.id} at={item.at} className="work-btn work-btn-quiet" />
      </span>
    </div>
  );
}

export function NeedsCardView({ item, now }: { item: NeedsCard; now: number }) {
  if (item.ask === "failed") return <FailedCardView item={item} now={now} />;
  const action = t(item.ask === "approval" || item.ask === "question" ? ACTION[item.ask] : "work.action.open");
  return (
    <CardLink item={item} tone="warn">
      <Top item={item} state="waiting" />
      <span className="work-foot">
        <span key={item.ask} data-ask={item.ask} className="sr-only">
          {ASK_LABEL[item.ask]}.{" "}
        </span>
        <time dateTime={item.at} className="tabular text-[12px] text-muted">
          {ageText(item.at, now)}
        </time>
        <span className="flex-1" />
        <span className="work-btn rich-primary">{action}</span>
      </span>
    </CardLink>
  );
}

/** The running clock. It ticks each second, and stops where it was when the machine went away. */
function Elapsed({ since, until, frozen = false }: { since: string | null; until?: number; frozen?: boolean }) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (frozen) return;
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [frozen]);
  const start = since ? Date.parse(since) : NaN;
  if (!Number.isFinite(start)) return null;
  return (
    <span className="work-elapsed">
      <span className="tabular">{elapsedText((until ?? now) - start)}</span>
      <span className="work-elapsed-label">{frozen ? t("work.stopped") : t("work.working")}</span>
    </span>
  );
}

/** What a working item with no progress of its own says it is doing: the same phrases its chat shows. */
function useLiveLine(id: string) {
  const data = useApp((state) => state.threadData[id]);
  return useMemo(() => {
    const runs = Object.values(data?.runs ?? {});
    const active = runs
      .filter((run) => ["preparing", "starting", "running"].includes(run.status))
      .toSorted((a, b) => b.ordinal - a.ordinal)[0];
    if (!active) return t("work.live.working");
    return t("work.live.phrase", {
      phrase: workingPhrases(Object.values(data?.items ?? {}), active.id)[0] ?? t("work.live.working"),
    });
  }, [data]);
}

/**
 * The bar under a working card. With a count in the item's own words ("6 of ~10") it fills to that fraction; with none it
 * is a band that goes back and forth: never a percentage nobody said. A machine that went away freezes it.
 */
function Bar({ fraction, label, frozen }: { fraction: number | null; label: string; frozen: boolean }) {
  const percent = fraction === null ? null : Math.round(fraction * 100);
  return (
    <span
      role="progressbar"
      aria-label={label}
      aria-valuemin={percent === null ? undefined : 0}
      aria-valuemax={percent === null ? undefined : 100}
      aria-valuenow={percent ?? undefined}
      aria-valuetext={percent === null ? label : undefined}
      data-indeterminate={percent === null ? "" : undefined}
      data-frozen={frozen ? "" : undefined}
      className="work-bar"
    >
      <span className="work-bar-fill" style={percent === null ? undefined : { width: `${percent}%` }} />
    </span>
  );
}

function MachineChip({ machine }: { machine: BoardMachine }) {
  const Icon = machine.offline ? MonitorOffIcon : MonitorIcon;
  return (
    <span className="rich-chip work-machine" data-tone={machine.offline ? "warn" : undefined}>
      <Icon size={12} aria-hidden="true" />
      {machine.offline ? t("work.machineOffline", { label: machine.label }) : machine.label}
    </span>
  );
}

export function WorkingCardView({ item, now }: { item: WorkingCard; now: number }) {
  const live = useLiveLine(item.id);
  const { progress, machine } = item;
  const offline = machine?.offline === true;
  const lastSeen = machine?.lastSeenAt ? Date.parse(machine.lastSeenAt) : undefined;
  const away =
    machine &&
    (machine.lastSeenAt
      ? lastSeenText(machine.lastSeenAt, machine.label, now)
      : t("work.machineAway", { label: machine.label }));
  const line = offline ? away : (progress?.text ?? live);
  return (
    <CardLink item={item} className="work-card-working">
      <Top
        item={item}
        state="working"
        size={46}
        metaClass={offline ? "text-warn-text" : undefined}
        aside={<Elapsed since={item.at} frozen={offline} until={offline ? lastSeen : undefined} />}
      />
      <span className="work-body">
        <span className="flex items-center gap-2">
          {offline ? (
            <span className="min-w-0 flex-1 truncate text-[13px] text-muted">{line}</span>
          ) : (
            <ShimmerText className="block min-w-0 flex-1 truncate text-[13px] text-muted">{line}</ShimmerText>
          )}
          {machine && <MachineChip machine={machine} />}
          {!machine && <OpenMark />}
        </span>
        <Bar fraction={progress?.fraction ?? null} label={progress?.text ?? live} frozen={offline} />
        <span className="empty:hidden flex">
          <StuckChip threadId={item.id} />
        </span>
      </span>
    </CardLink>
  );
}

/** A finished run: one compact row. A failure is tinted and says how it ended; the others say where and for how long. */
export function DoneCardView({ item, now }: { item: DoneCard; now: number }) {
  const failed = item.outcome === "failed";
  const { bot } = item;
  return (
    <a
      {...openProps(item)}
      ref={enterOnce}
      data-board-card={item.id}
      data-column="done"
      data-outcome={item.outcome}
      style={botTokens(bot.color)}
      className="work-done-row group"
    >
      <Avatar
        shape={bot.shape}
        color={bot.color}
        material={bot.material}
        picture={bot.avatarImage}
        size={34}
        state={failed ? "failed" : "happy"}
        badge={failed ? true : undefined}
      />
      <span className="min-w-0 flex-1">
        <span className="font-display block truncate text-[13.5px] leading-[18px] font-semibold">{item.title}</span>
        <span className="flex min-w-0 items-baseline gap-1.5 text-[12px] leading-4">
          <span className="font-display shrink-0 font-semibold text-bot-text">{bot.name}</span>
          <span className={clsx("min-w-0 truncate", failed ? "text-danger-text" : "text-muted")}>· {item.meta}</span>
        </span>
      </span>
      <time dateTime={item.at} className="tabular shrink-0 text-[12px] text-muted">
        {finishedText(item.at, now)}
      </time>
    </a>
  );
}

export const COLUMN_LABEL = labels(["needs", "working", "done"] as const, (column) => `work.column.${column}`);
/** The phone's tabs are shorter: "Espera", "Prontos". */
export const TAB_LABEL = labels(["needs", "working", "done"] as const, (column) => `work.tab.${column}`);

/** A column: a coloured dot, its name and count, then its cards. An empty one is a single short line. */
export function Column({
  column,
  count,
  children,
  empty,
}: {
  column: BoardColumn;
  count: number;
  children: ReactNode;
  empty: ReactNode;
}) {
  return (
    <section aria-labelledby={`work-${column}`} data-column-section={column} className="work-column">
      <h2 className="work-column-head">
        <span
          aria-hidden="true"
          className={clsx(
            "size-2 rounded-full",
            column === "needs" ? "bg-warn" : column === "working" ? "bg-success" : "bg-text-subtle",
          )}
        />
        <span id={`work-${column}`}>{COLUMN_LABEL[column]}</span>
        <span className="tabular text-[13px] font-normal text-muted">{count}</span>
      </h2>
      {count === 0 ? <EmptyLine>{empty}</EmptyLine> : <div className="work-column-body">{children}</div>}
    </section>
  );
}

/** What stands where a column has nothing: a quiet line with a check, not a blank. */
export function EmptyLine({ children }: { children: ReactNode }) {
  return (
    <p className="work-empty">
      <CircleCheckIcon size={15} aria-hidden="true" />
      <span>{children}</span>
    </p>
  );
}

/** Placeholders in the cards' final layout, sharing one sweep. */
export function BoardSkeleton() {
  return (
    <div role="status" aria-label={t("work.loading")} className="shimmer-container flex flex-col gap-3">
      {[0, 1].map((index) => (
        <div key={index} className="flex flex-col gap-3 rounded-[20px] bg-card p-4">
          <div className="flex items-center gap-3">
            <Skeleton width={40} height={40} radius={20} />
            <div className="flex flex-col gap-1.5">
              <Skeleton width={180} height={10} radius={5} />
              <Skeleton width={120} height={8} radius={4} />
            </div>
          </div>
          <Skeleton width="100%" height={5} radius={3} />
        </div>
      ))}
    </div>
  );
}
