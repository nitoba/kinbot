// fork: the Needs you page (delivery 4; "04 · Needs you" frames in docs/design). Everything waiting on you across
// every bot, newest first. A list on the left; the selected item on the right, where an approval or a question is
// answered in place. J and K move, R replies; ↵ approves and Esc declines the approval on screen (else ↵ opens the
// thread and Esc goes back) once the card has been on screen a moment. The pieces that only draw are in NeedsParts.tsx.
import { type RefObject, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { clsx } from "clsx";
import { ArrowUpRight, CalendarX, CircleAlert, Hourglass } from "lucide-react";
import { openRoutines, refreshRoutineAlerts, selectThread, useApp } from "../../store";
import {
  APPROVAL_ARM_MS,
  filterNeeds,
  groupNeeds,
  keepSelection,
  NEEDS_FILTERS,
  visibleFilters,
  needsCounts,
  needsKey,
  needsOrder,
  requestInfo,
  stepSelection,
  stuckKey,
  waitingOnBots,
  type NeedsFilter,
  type NeedsItem,
} from "../../lib/fork/needsYou";
import { botTokens } from "../../lib/fork/botTokens";
import { hasOpenOverlay } from "../../lib/fork/overlayExit";
import { threadTarget } from "../../lib/t3";
import { Avatar } from "../Avatar";
import { StatusFace } from "./StatusFace";
import { PendingThreadCards } from "../RunControls";
import { useWorkRows } from "../useWorkOverview";
import { lastBotMessage } from "../../lib/fork/needsDetail";
import { durationText, factsOf } from "../../lib/fork/workBoard";
import {
  noteResolved,
  type Resolved,
  resolvedOutcome,
  resolvedSnapshot,
  resolvedToday,
  subscribeResolved,
} from "../../lib/fork/resolvedToday";
import { roomThreadsOf } from "../../lib/fork/chatSearch";
import { ApprovalKeys, ApprovalSlot, type ApprovalHandle } from "./approvalKeys";
import {
  ContextBar,
  DEFAULT_TITLE,
  DetailBar,
  domId,
  KeyHints,
  LastMessage,
  NeedsRow,
  PageHeader,
  ReplyBox,
} from "./NeedsParts";
import { DismissFailure, RetryRoutine } from "./RetryRoutine";
import { StopRunButton, TryAgainButton } from "./SilentTurn";
import { Segmented } from "./Segmented";
import { StuckChip } from "./StuckNotice";
import { BudgetNeeds } from "./BudgetNeeds"; // fork: what the budget stopped
import { HealthNeeds } from "./HealthNeeds"; // fork: what the Health page found past a limit (issue #70)
import { SignInNeeds } from "./SignInNeeds"; // fork: one item for every sign-in (issue #72)
import { HelperBotNeeds } from "./HelperBotNeeds"; // a bot asked for a helper bot
import { useHelperRequestCount } from "../../lib/fork/helperBots";
import { useSignInNeeds } from "./useSignInNeeds";
import { useHealthNeeds } from "../../lib/fork/health";
import { useBudgetNeeds } from "../../lib/fork/spendHooks";
import { useNeedsItems, useNow } from "./useNeedsYou";

function threadLink(id: string, handoff = false) {
  const target = threadTarget(id);
  return `/api/thread-link?environmentId=${encodeURIComponent(target.environmentId ?? "")}&threadId=${encodeURIComponent(target.threadId)}${handoff ? "&handoff=t3" : ""}`;
}

/** Opens the item's thread in the app, or in T3 Code when it only lives on another machine. */
function openThread(item: NeedsItem) {
  // A missed run has no chat: "Open" is the routine, in the Routines page.
  if (item.kind === "missed") openRoutines(item.taskId);
  else if (item.inApp) selectThread(item.bot, item.id);
  else window.open(threadLink(item.id), "_blank", "noopener,noreferrer");
}

export function NeedsYouPage({ narrow, onBack }: { narrow: boolean; onBack: () => void }) {
  const items = useNeedsItems();
  // A missed run is found by its routine's owner: the links that settle a shared project are read here too.
  useEffect(() => void refreshRoutineAlerts(), []);
  const signIns = useSignInNeeds().length > 0 ? 1 : 0; // fork (#72): every app waiting on a sign-in is ONE item
  const budget = useBudgetNeeds().length + useHealthNeeds().length + signIns + useHelperRequestCount(); // fork: paused bots and routines, and a size past its limit, count here too
  const data = useApp((state) => state.threadData);
  const [filter, setFilter] = useState<NeedsFilter>("all");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  // Narrow screens show the list or one item, never both.
  const [showItem, setShowItem] = useState(false);
  const now = useNow();
  const list = useRef<HTMLDivElement>(null);
  // The approval card on screen hands over its two answers while it waits (↵ and Esc); the reply box is R's.
  const [approval, setApproval] = useState<ApprovalHandle | null>(null);
  const reply = useRef<HTMLTextAreaElement>(null);
  const decline = narrow ? null : (approval?.decline ?? null);
  const approving = !!decline;
  // ↵ and Esc answer a card only after it has been on screen a moment: the press that opened the page (or answered
  // the last request) must not answer one the person hasn't seen.
  const [armedFor, setArmedFor] = useState<ApprovalHandle | null>(null);
  const armed = !!approval && armedFor === approval;
  useEffect(() => {
    if (!approval) return;
    const timer = window.setTimeout(() => setArmedFor(approval), APPROVAL_ARM_MS);
    return () => window.clearTimeout(timer);
  }, [approval]);

  // The page opens with the list focused: Enter would otherwise press the sidebar button that opened it again.
  useEffect(() => {
    if (!narrow || !showItem) list.current?.focus({ preventScroll: true });
  }, [narrow, showItem]);

  // What leaves the list while the page is open is remembered, so "Resolved today" can say how it ended.
  const seen = useRef(new Map<string, NeedsItem>());
  useEffect(() => {
    const at = new Date().getTime();
    const left = [...seen.current.values()].filter(
      (item) => item.requestId && !items.some((entry) => entry.id === item.id),
    );
    for (const item of left) {
      const thread = useApp.getState().threadData[item.id];
      const outcome = resolvedOutcome(thread, item.requestId!);
      if (!outcome) continue;
      noteResolved({
        id: item.id,
        botSlug: item.bot.slug,
        title: requestInfo(thread?.items, item.requestId)?.title ?? DEFAULT_TITLE[item.kind],
        at,
        ...outcome,
      });
    }
    seen.current = new Map(items.map((item) => [item.id, item]));
  }, [items]);
  const resolved = resolvedToday(useSyncExternalStore(subscribeResolved, resolvedSnapshot), now);
  const counts = useMemo(() => needsCounts(items), [items]);
  const groups = useMemo(() => groupNeeds(filterNeeds(items, filter), now), [items, filter, now]);
  const order = useMemo(() => needsOrder(groups), [groups]);
  const selected = order.find((item) => item.id === selectedId) ?? null;

  // When the selected item leaves (answered, or answered elsewhere) the next one takes its place.
  const previous = useRef(order);
  useEffect(() => {
    const next = keepSelection(order, previous.current, selectedId);
    previous.current = order;
    if (next !== selectedId) setSelectedId(next);
    if (!next) setShowItem(false);
  }, [order, selectedId]);

  useEffect(() => {
    if (selectedId) document.getElementById(domId(selectedId))?.scrollIntoView?.({ block: "nearest" });
  }, [selectedId]);

  const pick = (item: NeedsItem) => {
    setSelectedId(item.id);
    setShowItem(true);
  };

  // Keys. One listener for the page; typing and any open menu, popover or dialog are left alone.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const action = needsKey(event, { overlayOpen: hasOpenOverlay(document), approving });
      if (!action) return;
      if (action === "approve" || action === "decline") {
        event.preventDefault();
        if (!armed) return;
        if (action === "approve") approval?.approve();
        else void decline?.send();
      } else if (action === "reply") {
        if (reply.current) {
          event.preventDefault();
          reply.current.focus();
        }
      } else if (action === "next" || action === "previous") {
        const to = stepSelection(order, selectedId, action);
        if (to) {
          event.preventDefault();
          setSelectedId(to);
        }
      } else if (action === "open") {
        if (selected) {
          event.preventDefault();
          openThread(selected);
        }
      } else if (narrow && showItem) {
        event.preventDefault();
        setShowItem(false);
      } else {
        event.preventDefault();
        onBack();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [order, selectedId, selected, narrow, showItem, onBack, approving, approval, decline, armed]);

  const position = selected ? order.indexOf(selected) + 1 : 0;
  const listPane = (
    <section
      aria-label="Needs you"
      className={clsx(
        "flex min-h-0 flex-col bg-sidebar",
        narrow ? "min-w-0 flex-1" : "w-[340px] shrink-0 border-r border-line",
      )}
    >
      <PageHeader narrow={narrow} onBack={onBack} total={counts.all + budget} />
      <div className="shrink-0 px-3 pb-2">
        <Segmented
          label="Filter"
          value={filter}
          onChange={setFilter}
          // "Stuck" and "Missed" are there while something is: a chip that is always zero is noise.
          items={visibleFilters(counts, filter).map(({ id, label }) => ({
            id,
            label,
            count: counts[id] + (id === "all" ? budget : 0),
          }))}
        />
      </div>
      <div className="scroll-thin min-h-0 flex-1 overflow-y-auto px-2 pb-3">
        {filter === "all" && <BudgetNeeds />}
        {filter === "all" && <HealthNeeds />}
        {filter === "all" && <SignInNeeds />}
        {filter === "all" && <HelperBotNeeds />}
        {!order.length && !(budget && filter === "all") && (
          <FilterEmpty
            filter={filter}
            counts={counts}
            onShowAll={() => setFilter("all")}
            // The board's all-clear list says what was resolved instead of "Nothing needs you".
            quiet={resolved.length > 0}
          />
        )}
        {!order.length && !budget && filter === "all" && <ResolvedToday list={resolved} />}
        <div
          ref={list}
          role="listbox"
          tabIndex={-1}
          aria-label="Waiting on you"
          aria-activedescendant={selectedId ? domId(selectedId) : undefined}
          className="outline-none"
        >
          {groups.map((group) => (
            <div key={group.id} role="group" aria-label={group.label}>
              <h2 className="px-2 pt-3 pb-1 text-[11.5px] font-semibold text-text-subtle">{group.label}</h2>
              <ul className="flex flex-col gap-0.5">
                {group.items.map((item) => (
                  <NeedsRow
                    key={item.id}
                    item={item}
                    now={now}
                    selected={item.id === selectedId && (!narrow || showItem)}
                    info={requestInfo(data[item.id]?.items, item.requestId)}
                    onPick={() => pick(item)}
                  />
                ))}
              </ul>
            </div>
          ))}
        </div>
        {filter === "all" && <WaitingOnBots />}
      </div>
      {!narrow && order.length > 0 && <KeyHints decline={decline?.label ?? null} />}
    </section>
  );

  const detailPane = (
    <section aria-label="Selected request" className="flex min-w-0 flex-1 flex-col bg-app">
      {selected ? (
        <ApprovalKeys.Provider value={narrow ? null : setApproval}>
          <ItemDetail
            item={selected}
            now={now}
            narrow={narrow}
            position={position}
            total={order.length}
            replyRef={reply}
            decline={decline}
            onBack={() => setShowItem(false)}
            onStep={(key) => setSelectedId(stepSelection(order, selectedId, key))}
          />
        </ApprovalKeys.Provider>
      ) : counts.all + budget === 0 ? (
        <AllClear />
      ) : (
        <div className="grid flex-1 place-items-center p-6 text-[13.5px] text-muted">Pick something from the list.</div>
      )}
    </section>
  );

  if (narrow) {
    return (
      <div className="flex min-w-0 flex-1 flex-col">
        {showItem && selected ? (
          detailPane
        ) : counts.all + budget === 0 ? (
          <>
            <PageHeader narrow onBack={onBack} total={0} />
            <AllClear />
          </>
        ) : (
          listPane
        )}
      </div>
    );
  }
  return (
    <div className="flex min-w-0 flex-1">
      {listPane}
      {detailPane}
    </div>
  );
}

function FilterEmpty({
  filter,
  counts,
  onShowAll,
  quiet,
}: {
  filter: NeedsFilter;
  counts: ReturnType<typeof needsCounts>;
  onShowAll: () => void;
  quiet: boolean;
}) {
  if (filter === "all") return quiet ? null : <p className="px-3 pt-6 text-[13px] text-muted">Nothing needs you.</p>;
  const label = NEEDS_FILTERS.find((candidate) => candidate.id === filter)?.label.toLowerCase();
  return (
    <div className="px-3 pt-6 text-[13px]">
      <p className="font-medium">No {label} waiting</p>
      {counts.all > 0 && (
        <button
          type="button"
          onClick={onShowAll}
          className="mt-1 min-h-8 text-muted underline underline-offset-2 hover:text-fg"
        >
          {counts.all} {counts.all === 1 ? "thing still needs" : "things still need"} you
        </button>
      )}
    </div>
  );
}

function ItemDetail({
  item,
  now,
  narrow,
  position,
  total,
  replyRef,
  decline,
  onBack,
  onStep,
}: {
  item: NeedsItem;
  now: number;
  narrow: boolean;
  position: number;
  total: number;
  replyRef: RefObject<HTMLTextAreaElement | null>;
  decline: ApprovalHandle["decline"];
  onBack: () => void;
  onStep: (key: "next" | "previous") => void;
}) {
  const data = useApp((state) => state.threadData[item.id]);
  const room = useApp((state) => roomThreadsOf(state.rooms).has(item.id));
  const message = lastBotMessage(data?.items, { room, moreHistory: !!data?.hasMoreHistory });
  // A question is answered in its card; a thread on another machine can't take a message from here.
  const replyable = item.inApp && item.kind !== "question" && item.kind !== "stuck" && item.kind !== "missed";
  // On a phone an approval's decisions sit in a bar at the bottom (frame PVCls), under the thumb.
  const [bar, setBar] = useState<HTMLElement | null>(null);
  return (
    <div className="flex min-h-0 flex-1 flex-col" style={botTokens(item.bot.color)}>
      <DetailBar
        narrow={narrow}
        position={position}
        total={total}
        onBack={onBack}
        onStep={onStep}
        onOpen={() => openThread(item)}
        openLabel={item.kind === "missed" ? "Open routine" : "Open chat"}
      />
      <div key={item.id} className="kin-swap scroll-thin min-h-0 flex-1 overflow-y-auto px-3 py-4 sm:px-5">
        <div className="mx-auto flex max-w-[720px] flex-col gap-4 [&_.kin-approval]:max-w-none">
          <ContextBar
            item={item}
            now={now}
            earlierHidden={!!message?.earlierHidden}
            onOpen={narrow ? () => openThread(item) : undefined}
          />
          {message && <LastMessage item={item} text={message.text} narrow={narrow} />}
          <ApprovalSlot.Provider value={narrow ? bar : null}>
            <ItemBody item={item} />
          </ApprovalSlot.Provider>
        </div>
      </div>
      {narrow && (
        <div
          ref={setBar}
          data-kin-trusted="" // #118: the phone's decision bar is where Approve and Decline are drawn
          className="shrink-0 border-t border-line px-4 pt-3 pb-[max(16px,env(safe-area-inset-bottom))] empty:hidden"
        />
      )}
      {replyable && !narrow && <ReplyBox key={`reply:${item.id}`} item={item} inputRef={replyRef} decline={decline} />}
    </div>
  );
}

function ItemBody({ item }: { item: NeedsItem }) {
  if (item.kind === "stuck") {
    // The watchdog's amber, as in the conversation: nothing has failed yet, so Stop and Try again are the way out.
    return (
      <div className="rounded-2xl border border-warn bg-warn-bg px-4 py-3.5">
        <div className="flex items-start gap-3">
          <Hourglass size={18} aria-hidden="true" className="mt-0.5 shrink-0 text-warn-text" />
          <div className="min-w-0 text-[13.5px] leading-5">
            <p className="font-medium">{item.bot.name} may be stuck</p>
            <p className="text-muted">
              {item.detail ? `${item.detail}. ` : ""}
              Try again stops this turn and sends your last message once more.
            </p>
          </div>
        </div>
        <div className="mt-3 flex flex-wrap items-center gap-2 pl-[30px]">
          {item.inApp && (
            <TryAgainButton
              bot={item.bot}
              threadId={item.id}
              runId={item.runId ?? undefined}
              stop
              className="h-8 px-3 text-[13px]"
            />
          )}
          {item.inApp && (
            <StopRunButton threadId={item.id} runId={item.runId ?? undefined} className="h-8 px-3 text-[13px]" />
          )}
          <button
            type="button"
            onClick={() => openThread(item)}
            className="kin-state-btn inline-flex h-8 items-center gap-1.5 rounded-lg border border-line-strong bg-fill-1 px-3 text-[13px] font-medium hover:bg-hover"
          >
            Open <ArrowUpRight size={13} aria-hidden="true" />
          </button>
          {/* Dismissed on the gateway like a failure, for this stuck run only: a new stuck run of the chat comes back. */}
          <DismissFailure id={stuckKey(item.id)} at={item.at} className="h-8 px-3 text-[13px]" />
        </div>
      </div>
    );
  }
  if (item.kind === "missed") {
    return (
      <div className="rounded-2xl border border-dashed border-warn bg-warn-bg px-4 py-3.5">
        <div className="flex items-start gap-3">
          <CalendarX size={18} aria-hidden="true" className="mt-0.5 shrink-0 text-warn-text" />
          <div className="min-w-0 text-[13.5px] leading-5">
            <p className="font-medium">
              {item.bot.name} missed {item.thread}
              {item.count && item.count > 1 ? ` (${item.count} runs)` : ""}
            </p>
            <p className="text-muted">
              Its time passed and nothing ran, maybe because the service was stopped. Run it now, or open the routine.
            </p>
          </div>
        </div>
        <div className="mt-3 flex flex-wrap items-center gap-2 pl-[30px]">
          {item.taskId && (
            <RetryRoutine missed taskId={item.taskId} botName={item.bot.name} className="h-8 px-3 text-[13px]" />
          )}
          <button
            type="button"
            onClick={() => openThread(item)}
            className="kin-state-btn inline-flex h-8 items-center gap-1.5 rounded-lg border border-line-strong bg-fill-1 px-3 text-[13px] font-medium hover:bg-hover"
          >
            Open <ArrowUpRight size={13} aria-hidden="true" />
          </button>
          <DismissFailure id={item.id} at={item.at} className="h-8 px-3 text-[13px]" />
        </div>
      </div>
    );
  }
  if (item.kind === "failed") {
    return (
      <div className="rounded-2xl border border-danger bg-danger-bg px-4 py-3.5">
        <div className="flex items-start gap-3">
          <CircleAlert size={18} aria-hidden="true" className="mt-0.5 shrink-0 text-danger-text" />
          <div className="min-w-0 text-[13.5px] leading-5">
            <p className="font-medium">{item.bot.name}'s run failed</p>
            <p className="text-muted">
              {item.taskId
                ? "Run it again, or open the thread to see what happened."
                : `Open the thread to see what happened, then ask ${item.bot.name} to try again.`}
            </p>
          </div>
        </div>
        {/* A failure waits until the person has seen it: Dismiss is how the list empties (it stays in the chat). */}
        <div className="mt-3 flex flex-wrap items-center gap-2 pl-[30px]">
          {item.taskId && (
            <RetryRoutine taskId={item.taskId} botName={item.bot.name} className="h-8 px-3 text-[13px]" />
          )}
          <button
            type="button"
            onClick={() => openThread(item)}
            className="kin-state-btn inline-flex h-8 items-center gap-1.5 rounded-lg border border-line-strong bg-fill-1 px-3 text-[13px] font-medium hover:bg-hover"
          >
            Open <ArrowUpRight size={13} aria-hidden="true" />
          </button>
          <DismissFailure id={item.id} at={item.at} className="h-8 px-3 text-[13px]" />
        </div>
      </div>
    );
  }
  if (item.requestId) return <PendingThreadCards bot={item.bot} threadId={item.id} requestId={item.requestId} />;
  return (
    <a
      className="inline-flex min-h-11 items-center text-[13.5px] text-accent underline"
      target="_blank"
      rel="noreferrer"
      href={threadLink(item.id, true)}
    >
      Respond in T3 Code
    </a>
  );
}

/**
 * What waits on another bot, not on you (issue #63): a helper's question its own bot answers. It isn't counted and has no keys;
 * it is here so a thread that waits is never invisible, and it leaves the list the moment the bot answers.
 */
function WaitingOnBots() {
  const rows = useWorkRows();
  const now = useNow();
  const waiting = useMemo(() => waitingOnBots(rows, now), [rows, now]);
  if (!waiting.length) return null;
  return (
    <section aria-label="Waiting on other bots" data-waiting-on-bots="">
      <h2 className="px-2 pt-4 pb-1 text-[11.5px] font-semibold text-text-subtle">Waiting on other bots</h2>
      <ul className="flex flex-col gap-0.5">
        {waiting.map((entry) => (
          <li key={entry.id} className="kin-swap">
            <button
              type="button"
              onClick={() =>
                entry.inApp
                  ? selectThread(entry.bot, entry.id)
                  : window.open(threadLink(entry.id), "_blank", "noopener,noreferrer")
              }
              className="flex min-h-14 w-full items-center gap-2.5 rounded-xl px-2.5 py-2 text-left hover:bg-hover"
            >
              <StatusFace bot={entry.bot} status="idle" size={32} badge={false} />
              <span className="min-w-0 flex-1">
                <span className="block truncate text-[13.5px] leading-5">{entry.title}</span>
                <span className="line-clamp-2 block text-[12.5px] leading-[18px] text-muted">
                  A helper asked {entry.bot.name} a question. It comes to you if {entry.bot.name} can't answer, or
                  hasn't in 10 minutes.
                </span>
              </span>
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** The list's side of "all clear": what left the list today and how it ended (frame Mb3DK). */
function ResolvedToday({ list }: { list: readonly Resolved[] }) {
  const bots = useApp((state) => state.bots);
  if (!list.length) return null;
  return (
    <section aria-label="Resolved today">
      <h2 className="px-2 pt-3 pb-1 text-[11.5px] font-semibold text-text-subtle">Resolved today</h2>
      <ul className="flex flex-col gap-0.5">
        {list.map((entry) => {
          const bot = bots[entry.botSlug];
          return (
            <li
              key={`${entry.id}:${entry.at}`}
              className="kin-swap flex min-h-14 items-center gap-2.5 rounded-xl px-2.5 py-2"
            >
              {bot && <StatusFace bot={bot} status="idle" size={32} badge={false} />}
              <span className="min-w-0 flex-1">
                <span className="block truncate text-[13.5px] leading-5">{entry.title}</span>
                <span
                  className={clsx(
                    "block truncate text-[12.5px] leading-[18px]",
                    entry.good ? "text-success-text" : "text-muted",
                  )}
                >
                  {entry.outcome}
                </span>
              </span>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

/** Nothing waiting: say so, and show what the bots are doing meanwhile. */
function AllClear() {
  const rows = useWorkRows();
  const now = useNow();
  const bots = useApp((state) => state.bots);
  const faces = Object.values(bots)
    .filter((bot) => !bot.hidden)
    .slice(0, 3);
  const working = rows.filter((row) => row.group === "working").slice(0, 4);
  return (
    <div className="grid flex-1 place-items-center overflow-y-auto p-6">
      <div className="flex w-full max-w-[420px] flex-col items-center text-center">
        {/* The first bot large in the middle, the others smaller on either side. */}
        <div className="mb-4 flex items-end justify-center -space-x-2" aria-hidden="true">
          {[faces[1], faces[0], faces[2]].map((bot, index) =>
            bot ? (
              <Avatar
                key={bot.slug}
                shape={bot.shape}
                color={bot.color}
                material={bot.material}
                picture={bot.avatarImage}
                size={faces.length > 1 && index === 1 ? 72 : 44}
                state="happy"
              />
            ) : null,
          )}
        </div>
        <h2 className="font-display text-[20px] font-semibold">Nothing needs you</h2>
        <p className="mt-1 text-[13.5px] leading-5 text-muted">
          Your bots will ask here when they need a decision.
          {working.length > 0 && " Meanwhile, here's what they're up to:"}
        </p>
        {working.length > 0 && (
          <ul className="mt-4 flex w-full flex-col gap-1.5 text-left">
            {working.map((row) => (
              <li key={row.id} style={botTokens(row.bot.color)}>
                <button
                  type="button"
                  onClick={() =>
                    row.inApp
                      ? selectThread(row.bot, row.id)
                      : window.open(threadLink(row.id), "_blank", "noopener,noreferrer")
                  }
                  className="flex min-h-11 w-full items-center gap-2.5 rounded-xl border border-line bg-card px-3 py-2 text-[13px] hover:bg-hover"
                >
                  <StatusFace bot={row.bot} status="working" size={24} />
                  <span className="font-display font-semibold text-bot-text">{row.bot.name}</span>
                  <span className="min-w-0 flex-1 truncate text-muted">{row.title}</span>
                  <StuckChip threadId={row.id} />
                  {factsOf(row).startedAt && (
                    <span className="tabular shrink-0 font-mono text-[11.5px] text-faint">
                      {durationText(now - Date.parse(factsOf(row).startedAt!))}
                    </span>
                  )}
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
