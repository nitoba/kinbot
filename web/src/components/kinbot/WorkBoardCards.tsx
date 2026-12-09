// The Work board's cards and columns ("06 · Work" in docs/design). A card is a link: it opens where the work
// lives today (its thread in the app, or T3 Code when it only exists on another machine), like Kinbot's own Work list.
import { useEffect, useMemo, useState, type MouseEvent, type ReactNode } from "react";
import { clsx } from "clsx";
import { ArrowUpRightIcon, HandIcon, TriangleAlertIcon } from "../../icons";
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

/** The card, as a link. */
function CardLink({ item, className, children }: { item: BoardItem; className: string; children: ReactNode }) {
  return (
    <a
      {...openProps(item)}
      ref={enterOnce}
      data-board-card={item.id}
      data-column={item.column}
      style={botTokens(item.bot.color)}
      className={clsx(
        "group block min-w-0 rounded-xl border bg-card p-3 text-left transition-colors hover:bg-hover focus-visible:outline-2 focus-visible:outline-focus",
        className,
      )}
    >
      {children}
    </a>
  );
}

function Top({
  item,
  state,
  metaClass,
}: {
  item: BoardItem;
  state: "waiting" | "working" | "happy" | "failed";
  metaClass?: string;
}) {
  const { bot } = item;
  return (
    <span className="flex min-w-0 items-start gap-2.5">
      <Avatar
        shape={bot.shape}
        color={bot.color}
        material={bot.material}
        picture={bot.avatarImage}
        size={28}
        state={state}
        badge
      />
      <span className="min-w-0 flex-1">
        <span className="font-display block break-words text-[13.5px] leading-[18px] font-semibold">{item.title}</span>
        <span className="flex min-w-0 items-baseline gap-1.5 text-[12px] leading-4">
          <span className="font-display shrink-0 font-semibold text-bot-text">{bot.name}</span>
          <span className={clsx("min-w-0 truncate", metaClass ?? "text-muted")}>· {item.meta}</span>
        </span>
      </span>
    </span>
  );
}

/** Every card ends in the same mark: it opens where the work lives (it nudges up and right under the pointer). */
function OpenMark() {
  return (
    <ArrowUpRightIcon
      size={14}
      aria-hidden="true"
      className="kin-open-mark shrink-0 text-muted group-hover:text-fg group-focus-visible:text-fg"
    />
  );
}

const chip = "tabular inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-[11.5px] font-medium";

/**
 * A failed run: its own red state, apart from the amber of approvals and questions (DESIGN 2026-12-07). The card's
 * face is a link; "Try again" runs the routine that opened it again, and "Open" goes to the thread.
 */
function FailedCardView({ item, now }: { item: NeedsCard; now: number }) {
  const button =
    "kin-state-btn inline-flex h-7 items-center gap-1.5 rounded-lg border px-2.5 text-[12px] font-medium focus-visible:outline-2 focus-visible:outline-focus";
  return (
    <div
      ref={enterOnce}
      data-board-card={item.id}
      data-column="needs"
      data-ask="failed"
      style={botTokens(item.bot.color)}
      className="min-w-0 rounded-xl border border-danger bg-card p-3 text-left"
    >
      <a {...openProps(item)} className="group block rounded-md focus-visible:outline-2 focus-visible:outline-focus">
        <Top item={item} state="failed" metaClass="text-danger-text" />
      </a>
      <span className="mt-2.5 flex flex-wrap items-center gap-1.5">
        <span key="failed" data-ask="failed" className={clsx(chip, "kin-tag bg-danger-bg text-danger-text")}>
          <TriangleAlertIcon size={12} aria-hidden="true" />
          {ASK_LABEL.failed}
        </span>
        <span className="flex-1" />
        <time dateTime={item.at} className="tabular text-[11.5px] text-muted">
          {ageText(item.at, now)}
        </time>
      </span>
      <span className="mt-2.5 flex items-center gap-1.5">
        {item.taskId && (
          <RetryRoutine taskId={item.taskId} botName={item.bot.name} className="h-7 px-2.5 text-[12px]" />
        )}
        <a {...openProps(item)} className={clsx(button, "border-line-strong bg-fill-1 text-fg hover:bg-hover")}>
          Open
          <ArrowUpRightIcon size={12} aria-hidden="true" />
        </a>
        {/* Dismissed, the run leaves Needs you and shows in Done with its red badge. */}
        <DismissFailure id={item.id} at={item.at} className="h-7 px-2 text-[12px]" />
      </span>
    </div>
  );
}

export function NeedsCardView({ item, now }: { item: NeedsCard; now: number }) {
  if (item.ask === "failed") return <FailedCardView item={item} now={now} />;
  return (
    <CardLink item={item} className="border-warn">
      <Top item={item} state="waiting" />
      <span className="mt-2.5 flex items-center gap-1.5">
        <span key={item.ask} data-ask={item.ask} className={clsx(chip, "kin-tag bg-warn-bg text-warn-text")}>
          <HandIcon size={12} aria-hidden="true" />
          {ASK_LABEL[item.ask]}
        </span>
        <span className="flex-1" />
        <time dateTime={item.at} className="tabular text-[11.5px] text-muted">
          {ageText(item.at, now)}
        </time>
        <OpenMark />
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
  return <span className="font-mono text-[11.5px] tabular-nums text-muted">{elapsedText((until ?? now) - start)}</span>;
}

/** What a working item with no progress of its own says it is doing: the same phrases its chat shows. */
function useLiveLine(id: string) {
  const data = useApp((state) => state.threadData[id]);
  return useMemo(() => {
    const runs = Object.values(data?.runs ?? {});
    const active = runs
      .filter((run) => ["preparing", "starting", "running"].includes(run.status))
      .toSorted((a, b) => b.ordinal - a.ordinal)[0];
    if (!active) return "Working…";
    return `${workingPhrases(Object.values(data?.items ?? {}), active.id)[0] ?? "Working"}…`;
  }, [data]);
}

function Bar({ fraction, label }: { fraction: number; label: string }) {
  const percent = Math.round(fraction * 100);
  return (
    <span
      role="progressbar"
      aria-label={label}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={percent}
      className="block h-1 overflow-hidden rounded-sm bg-fill-2"
    >
      <span className="block h-full rounded-sm bg-bot" style={{ width: `${percent}%` }} />
    </span>
  );
}

function MachineChip({ machine }: { machine: BoardMachine }) {
  return (
    <span className={clsx(chip, machine.offline ? "bg-warn-bg text-warn-text" : "bg-fill-1 text-muted")}>
      {machine.label}
      {machine.offline && " offline"}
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
    (machine.lastSeenAt ? lastSeenText(machine.lastSeenAt, machine.label, now) : `${machine.label} is offline`);
  return (
    <CardLink item={item} className={offline ? "border-warn/60" : "border-line"}>
      <Top item={item} state="working" metaClass={offline ? "text-warn-text" : undefined} />
      <span className="mt-2.5 flex flex-col gap-1.5">
        <span className="flex items-baseline gap-2">
          {offline ? (
            <span className="min-w-0 flex-1 truncate text-[12px] text-muted">{away}</span>
          ) : (
            <ShimmerText className="block min-w-0 flex-1 truncate text-[12px]">{progress?.text ?? live}</ShimmerText>
          )}
          <Elapsed since={item.at} frozen={offline} until={offline ? lastSeen : undefined} />
          {!machine && <OpenMark />}
        </span>
        {progress?.fraction != null && <Bar fraction={progress.fraction} label={progress.text} />}
      </span>
      <span className="empty:hidden mt-2.5 flex">
        <StuckChip threadId={item.id} />
      </span>
      {machine && (
        <span className="mt-2.5 flex items-center gap-1.5">
          <MachineChip machine={machine} />
          <span className="flex-1" />
          <OpenMark />
        </span>
      )}
    </CardLink>
  );
}

export function DoneCardView({ item, now }: { item: DoneCard; now: number }) {
  const failed = item.outcome === "failed";
  return (
    <CardLink item={item} className={failed ? "border-danger" : "border-line"}>
      <Top item={item} state={failed ? "failed" : "happy"} metaClass={failed ? "text-danger-text" : undefined} />
      <span className="mt-2.5 flex items-center gap-1.5">
        {failed && (
          <span className={clsx(chip, "bg-danger-bg text-danger-text")}>
            <TriangleAlertIcon size={12} aria-hidden="true" />
            Open to see why
          </span>
        )}
        <span className="flex-1" />
        <time dateTime={item.at} className="tabular text-[11.5px] text-muted">
          {finishedText(item.at, now)}
        </time>
        <OpenMark />
      </span>
    </CardLink>
  );
}

export const COLUMN_LABEL: Record<BoardColumn, string> = { needs: "Needs you", working: "Working", done: "Done" };

/** A column: a coloured dot, its name and count, then its cards. */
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
    <section
      aria-labelledby={`work-${column}`}
      className="flex min-h-0 min-w-0 flex-col gap-2 rounded-xl border border-line bg-sidebar p-2.5"
    >
      <h2 className="flex shrink-0 items-center gap-2 px-1 pt-0.5 pb-1.5">
        <span
          aria-hidden="true"
          className={clsx("size-2 rounded-full", column === "needs" ? "bg-warn" : "bg-success")}
        />
        <span
          id={`work-${column}`}
          className={clsx("text-[13px] font-semibold", column === "needs" && "text-warn-text")}
        >
          {COLUMN_LABEL[column]}
        </span>
        <span className="tabular text-[12px] font-normal text-muted">{count}</span>
      </h2>
      <div className="scroll-thin flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto">
        {count === 0 ? <p className="px-1 py-2 text-[12.5px] text-muted">{empty}</p> : children}
      </div>
    </section>
  );
}

/** Placeholders in the cards' final layout, sharing one sweep. */
export function BoardSkeleton() {
  return (
    <div role="status" aria-label="Loading work" className="shimmer-container flex flex-col gap-2">
      {[0, 1].map((index) => (
        <div key={index} className="flex flex-col gap-2 rounded-xl bg-card p-3">
          <div className="flex items-center gap-2.5">
            <Skeleton width={28} height={28} radius={14} />
            <div className="flex flex-col gap-1.5">
              <Skeleton width={180} height={10} radius={5} />
              <Skeleton width={120} height={8} radius={4} />
            </div>
          </div>
          <Skeleton width="100%" height={4} radius={2} />
        </div>
      ))}
    </div>
  );
}
