// The Needs you page (delivery 4; "04 · Needs you" frames in docs/design). Everything waiting on you across
// every bot, newest first. A list on the left; the selected item on the right, where an approval or a question is
// answered in place. J and K move, R replies; ↵ approves and Esc declines the approval on screen (else ↵ opens the
// thread and Esc goes back) once the card has been on screen a moment. The pieces that only draw are in NeedsParts.tsx.
import { t } from "../../lib/i18n";
import { type ReactNode, type RefObject, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { clsx } from "clsx";
import { ArrowUpRightIcon, CalendarXIcon, CircleCheckIcon } from "../../icons";
import { openRoutines, refreshRoutineAlerts, selectThread, useApp } from "../../store";
import {
  APPROVAL_ARM_MS,
  filterNeeds,
  groupNeeds,
  keepSelection,
  visibleFilters,
  needsCounts,
  needsKey,
  needsOrder,
  requestInfo,
  requestKey,
  stepSelection,
  stuckKey,
  waitingOnBots,
  type NeedsFilter,
  type NeedsItem,
} from "../../lib/kinbot/needsYou";
import { botTokens } from "../../lib/kinbot/botTokens";
import { hasOpenOverlay } from "../../lib/kinbot/overlayExit";
import { threadTarget } from "../../lib/t3";
import { Avatar } from "../Avatar";
import { StatusFace } from "./StatusFace";
import { PendingThreadCards } from "../RunControls";
import { useWorkRows } from "../useWorkOverview";
import { lastBotMessage } from "../../lib/kinbot/needsDetail";
import { durationText, factsOf } from "../../lib/kinbot/workBoard";
import { type Resolved, resolvedSnapshot, resolvedToday, subscribeResolved } from "../../lib/kinbot/resolvedToday";
import { useClickGuard } from "./useClickGuard";
import { useTrackResolved } from "./useResolved";
import { roomThreadsOf } from "../../lib/kinbot/chatSearch";
import { ApprovalKeys, ApprovalSlot, type ApprovalHandle } from "./approvalKeys";
import {
  ContextBar,
  DetailBar,
  domId,
  ExtraRow,
  KeyHints,
  LastMessage,
  NeedsRow,
  PageHeader,
  ReplyBox,
} from "./NeedsParts";
import { DismissFailure, RetryRoutine } from "./RetryRoutine";
import { IconTile, RichCard, RichFooter, RichHeader } from "./RichCard";
import { richButton } from "./richButton";
import { StopRunButton, TryAgainButton } from "./SilentTurn";
import { Segmented } from "./Segmented";
import { StuckChip } from "./StuckNotice";
import { useNeedsExtras, type NeedsExtra } from "./NeedsExtras"; // sign-ins, budget, health, helper bots: rows with their cards
import { useNeedsItems, useNow } from "./useNeedsYou";
import { withTicket } from "../../lib/pageKey";

function threadLink(id: string, handoff = false) {
  const target = threadTarget(id);
  return withTicket(
    `/api/thread-link?environmentId=${encodeURIComponent(target.environmentId ?? "")}&threadId=${encodeURIComponent(target.threadId)}${handoff ? "&handoff=t3" : ""}`,
  );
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
  // What is no chat's (a sign-in, a limit, a size past its limit, a helper bot) is a row of its own, and counts here too.
  const extras = useNeedsExtras();
  const budget = extras.length;
  const data = useApp((state) => state.threadData);
  const [filter, setFilter] = useState<NeedsFilter>("all");
  // Home's rows open the page on the request they name; taken once, like the Routines page's focus.
  const [selectedId, setSelectedId] = useState<string | null>(() => useApp.getState().needsFocus);
  useEffect(() => useApp.setState({ needsFocus: null }), []);
  // Narrow screens show the list or one item, never both.
  // A row of Home opens its own request, so on a phone it opens the item, not the list.
  const [showItem, setShowItem] = useState(() => selectedId !== null);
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
  useTrackResolved(items);
  const resolved = resolvedToday(useSyncExternalStore(subscribeResolved, resolvedSnapshot), now);
  const counts = useMemo(() => needsCounts(items), [items]);
  const entries = useMemo<Entry[]>(
    () => [
      ...filterNeeds(items, filter).map((item): Entry => ({ type: "item", id: item.id, at: item.at, item })),
      // The rows that are no chat's belong to "All"; a filter names a kind of chat's request.
      ...(filter === "all"
        ? extras.map((extra): Entry => ({
            type: "extra",
            id: extra.id,
            at: extra.at ?? "", // no time of its own: last in the list
            extra,
          }))
        : []),
    ],
    [items, filter, extras],
  );
  const groups = useMemo(
    () =>
      groupNeeds(
        entries.toSorted((a, b) => b.at.localeCompare(a.at) || a.id.localeCompare(b.id)),
        now,
      ),
    [entries, now],
  );
  const order = useMemo(() => needsOrder(groups), [groups]);
  const selectedEntry = order.find((entry) => entry.id === selectedId) ?? null;
  const selected = selectedEntry?.type === "item" ? selectedEntry.item : null;

  // When the selected item leaves (answered, or answered elsewhere) the next one takes its place.
  const previous = useRef(order);
  const opened = useRef(false);
  useEffect(() => {
    const next = keepSelection(order, previous.current, selectedId);
    previous.current = order;
    if (next !== selectedId) setSelectedId(next);
    // What Home named was answered before the page opened: the phone shows the list, not some other request.
    if (!next || (narrow && !opened.current && next !== selectedId)) setShowItem(false);
    opened.current = true;
  }, [order, selectedId, narrow]);

  useEffect(() => {
    if (selectedId) document.getElementById(domId(selectedId))?.scrollIntoView?.({ block: "nearest" });
  }, [selectedId]);

  const pick = (id: string) => {
    setSelectedId(id);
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

  const position = selectedEntry ? order.indexOf(selectedEntry) + 1 : 0;
  const listPane = (
    <section
      aria-label={t("needs.title")}
      className={clsx(
        "needs-page flex min-h-0 flex-col bg-sidebar",
        narrow ? "min-w-0 flex-1" : "w-[360px] min-w-0 shrink-0 overflow-hidden border-r border-line",
      )}
    >
      <PageHeader narrow={narrow} onBack={onBack} total={counts.all + budget} />
      <div className="shrink-0 px-3 pb-2">
        <Segmented
          label={t("needs.filter")}
          // Five tabs (Stuck, Missed) are wider than the list: the row scrolls instead of cutting a label.
          className="overflow-x-auto [scrollbar-width:none]"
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
        {!order.length && (
          <FilterEmpty
            filter={filter}
            total={counts.all + budget}
            onShowAll={() => setFilter("all")}
            // The board's all-clear list says what was resolved instead of "Nothing needs you".
            quiet={resolved.length > 0}
          />
        )}
        {!order.length && filter === "all" && <ResolvedToday list={resolved} />}
        <div
          ref={list}
          role="listbox"
          tabIndex={-1}
          aria-label={t("needs.waitingOnYou")}
          aria-activedescendant={selectedId ? domId(selectedId) : undefined}
          className="outline-none"
        >
          {groups.map((group) => (
            <div key={group.id} role="group" aria-label={group.label}>
              <h2 className="px-2 pt-3 pb-1 text-[13.5px] font-medium text-muted">{group.label}</h2>
              <ul className="flex flex-col gap-1">
                {group.items.map((entry) =>
                  entry.type === "item" ? (
                    <NeedsRow
                      key={entry.id}
                      item={entry.item}
                      now={now}
                      selected={entry.id === selectedId && (!narrow || showItem)}
                      title={requestInfo(data[entry.id]?.items, entry.item.requestId)?.title}
                      onPick={() => pick(entry.id)}
                    />
                  ) : (
                    <ExtraRow
                      key={entry.id}
                      extra={entry.extra}
                      now={now}
                      selected={entry.id === selectedId && (!narrow || showItem)}
                      onPick={() => pick(entry.id)}
                    />
                  ),
                )}
              </ul>
            </div>
          ))}
        </div>
        {filter === "all" && <WaitingOnBots />}
      </div>
      {!narrow && order.length > 0 && <KeyHints decline={decline?.label ?? null} opens={selected !== null} />}
    </section>
  );

  const detailPane = (
    <section aria-label={t("needs.selected")} className="needs-page flex min-w-0 flex-1 flex-col bg-app">
      {selectedEntry?.type === "extra" ? (
        <ExtraDetail
          extra={selectedEntry.extra}
          narrow={narrow}
          position={position}
          total={order.length}
          onBack={() => setShowItem(false)}
          onStep={(key) => setSelectedId(stepSelection(order, selectedId, key))}
        />
      ) : selected ? (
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
        <div className="grid flex-1 place-items-center p-6 text-[13.5px] text-muted">{t("needs.pick")}</div>
      )}
    </section>
  );

  if (narrow) {
    return (
      <div className="flex min-w-0 flex-1 flex-col">
        {showItem && selectedEntry ? (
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

type Entry =
  | { type: "item"; id: string; at: string; item: NeedsItem }
  | { type: "extra"; id: string; at: string; extra: NeedsExtra };

/** The card of what is no chat's, under the same bar of arrows as a request. */
function ExtraDetail({
  extra,
  narrow,
  position,
  total,
  onBack,
  onStep,
}: {
  extra: NeedsExtra;
  narrow: boolean;
  position: number;
  total: number;
  onBack: () => void;
  onStep: (key: "next" | "previous") => void;
}) {
  const guard = useClickGuard(extra.id);
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <DetailBar narrow={narrow} position={position} total={total} onBack={onBack} onStep={onStep} onOpen={null} />
      <div {...guard} key={extra.id} className="kin-swap scroll-thin min-h-0 flex-1 overflow-y-auto px-4 py-4 sm:px-5">
        <div data-extra-detail={extra.kind} className="needs-detail mx-auto flex max-w-[720px] flex-col gap-4">
          {extra.card}
        </div>
      </div>
    </div>
  );
}

function FilterEmpty({
  filter,
  total,
  onShowAll,
  quiet,
}: {
  filter: NeedsFilter;
  /** Everything that waits, the rows that are no chat's included. */
  total: number;
  onShowAll: () => void;
  quiet: boolean;
}) {
  if (filter === "all") return quiet ? null : <p className="px-3 pt-6 text-[13px] text-muted">{t("needs.nothing")}</p>;
  return (
    <div className="kin-swap flex flex-col items-center gap-1 px-4 pt-16 text-center text-[13px] text-muted">
      <CircleCheckIcon size={26} aria-hidden="true" className="mb-2" />
      <p className="font-display text-[16px] font-semibold text-fg">{t(`needs.empty.${filter}`)}</p>
      {total > 0 && (
        <>
          <p>{t("needs.stillNeed", { count: total })}</p>
          <button type="button" onClick={onShowAll} className={richButton("outline", "mt-3")}>
            {t("needs.showAll")}
          </button>
        </>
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
  // The press that answered the last request, or opened this one, must not answer a card the person hasn't read.
  const guard = useClickGuard(`${requestKey(item)}:${!!data?.loaded}`);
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
        item={item}
        now={now}
        openLabel={item.kind === "missed" ? t("needs.openRoutine") : t("needs.openChat")}
      />
      {/* React's tree, not the page's: the phone's decision bar below is drawn by the card, so the guard holds it too. */}
      <div
        {...guard}
        key={requestKey(item)}
        className="kin-swap scroll-thin min-h-0 flex-1 overflow-y-auto px-4 py-4 sm:px-5"
      >
        <div className="needs-detail mx-auto flex max-w-[720px] flex-col gap-4 [&_.kin-approval]:max-w-none">
          {/* On a phone the bar at the top says all this. */}
          {!narrow && <ContextBar item={item} now={now} earlierHidden={!!message?.earlierHidden} />}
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
      {replyable && !narrow && (
        <ReplyBox key={`reply:${requestKey(item)}`} item={item} inputRef={replyRef} decline={decline} />
      )}
    </div>
  );
}

/** The card of a run that went wrong (a failure, a run that may be stuck, a routine that never ran): the request cards' shell. */
function ProblemCard({
  item,
  kind,
  tile,
  title,
  subtitle,
  children,
}: {
  item: NeedsItem;
  kind: "failed" | "stuck" | "missed";
  tile: ReactNode;
  title: ReactNode;
  subtitle: ReactNode;
  children: ReactNode;
}) {
  return (
    <RichCard
      tone={kind === "stuck" ? "warn" : "danger"}
      color={item.bot.color}
      data-need-card={kind}
      aria-label={typeof title === "string" ? title : undefined}
      className="max-w-none"
    >
      <RichHeader tile={tile} title={title} subtitle={subtitle} />
      <RichFooter>{children}</RichFooter>
    </RichCard>
  );
}

const OpenButton = ({ item, primary }: { item: NeedsItem; primary?: boolean }) => (
  <button type="button" onClick={() => openThread(item)} className={richButton(primary ? "go" : "outline")}>
    {t("needs.open")} <ArrowUpRightIcon size={13} aria-hidden="true" />
  </button>
);

function ItemBody({ item }: { item: NeedsItem }) {
  const face = (status: "failed" | "stuck") => (
    <IconTile bare>
      <StatusFace bot={item.bot} status={status} size={38} badge={false} />
    </IconTile>
  );
  if (item.kind === "stuck") {
    // The watchdog's amber, as in the conversation: nothing has failed yet, so Stop and Try again are the way out.
    return (
      <ProblemCard
        item={item}
        kind="stuck"
        tile={face("stuck")}
        title={t("needs.stuck.title", { bot: item.bot.name })}
        subtitle={`${item.detail ? `${item.detail}. ` : ""}${t("needs.stuck.text")}`}
      >
        {item.inApp && (
          <TryAgainButton bot={item.bot} threadId={item.id} runId={item.runId ?? undefined} stop rich="go" />
        )}
        {item.inApp && <StopRunButton threadId={item.id} runId={item.runId ?? undefined} rich="outline" />}
        <OpenButton item={item} />
        {/* Dismissed on the gateway like a failure, for this stuck run only: a new stuck run of the chat comes back. */}
        <DismissFailure id={stuckKey(item.id)} at={item.at} rich="soft" />
      </ProblemCard>
    );
  }
  if (item.kind === "missed") {
    return (
      <ProblemCard
        item={item}
        kind="missed"
        tile={
          <IconTile tint="danger">
            <CalendarXIcon size={20} aria-hidden="true" />
          </IconTile>
        }
        title={
          t("needs.missed.title", { bot: item.bot.name, thread: item.thread }) +
          (item.count && item.count > 1 ? t("needs.missed.runs", { count: item.count }) : "")
        }
        subtitle={t("needs.missed.text")}
      >
        {item.taskId && <RetryRoutine missed taskId={item.taskId} botName={item.bot.name} rich="go" />}
        <OpenButton item={item} primary={!item.taskId} />
        <DismissFailure id={item.id} at={item.at} rich="soft" />
      </ProblemCard>
    );
  }
  if (item.kind === "failed") {
    return (
      <ProblemCard
        item={item}
        kind="failed"
        tile={face("failed")}
        title={t("needs.failed.title", { bot: item.bot.name })}
        subtitle={item.taskId ? t("needs.failed.routine") : t("needs.failed.chat", { bot: item.bot.name })}
      >
        {/* A failure waits until the person has seen it: Dismiss is how the list empties (it stays in the chat). */}
        {item.taskId && <RetryRoutine taskId={item.taskId} botName={item.bot.name} rich="go" />}
        <OpenButton item={item} primary={!item.taskId} />
        <DismissFailure id={item.id} at={item.at} rich="soft" />
      </ProblemCard>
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
      {t("needs.respondT3")}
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
    <section aria-label={t("needs.otherBots")} data-waiting-on-bots="">
      <h2 className="px-2 pt-4 pb-1 text-[11.5px] font-semibold text-text-subtle">{t("needs.otherBots")}</h2>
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
                  {t("needs.helperAsked", { bot: entry.bot.name })}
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
    <section aria-label={t("needs.resolvedToday")}>
      <h2 className="px-2 pt-3 pb-1 text-[11.5px] font-semibold text-text-subtle">{t("needs.resolvedToday")}</h2>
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
        <h2 className="font-display text-[20px] font-semibold">{t("needs.allClear")}</h2>
        <p className="mt-1 text-[13.5px] leading-5 text-muted">
          {t("needs.allClearText")}
          {working.length > 0 && ` ${t("needs.meanwhile")}`}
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
