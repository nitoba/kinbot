// fork: the Needs you page (delivery 4; "04 · Needs you" frames in docs/design). Everything waiting on you across
// every bot, newest first. A list on the left; the selected item on the right, where an approval or a question is
// answered in place. J and K move, R replies; ↵ approves and Esc declines the approval on screen (else ↵ opens the
// thread and Esc goes back) once the card has been on screen a moment. The pieces that only draw are in NeedsParts.tsx.
import { type RefObject, useEffect, useMemo, useRef, useState } from "react";
import { clsx } from "clsx";
import { CircleAlert } from "lucide-react";
import { selectThread, toast, useApp } from "../../store";
import {
  APPROVAL_ARM_MS,
  filterNeeds,
  groupNeeds,
  keepSelection,
  NEEDS_FILTERS,
  needsCounts,
  needsKey,
  needsOrder,
  requestInfo,
  stepSelection,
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
import { roomThreadsOf } from "../../lib/fork/chatSearch";
import { ApprovalKeys, type ApprovalHandle } from "./approvalKeys";
import { ContextBar, DetailBar, domId, KeyHints, LastMessage, NeedsRow, PageHeader, ReplyBox } from "./NeedsParts";
import { Segmented } from "./Segmented";
import { Pill } from "../ui";
import { dismissFailure } from "../../lib/fork/needsDismissedSync";
import { StuckChip } from "./StuckNotice";
import { BudgetNeeds } from "./BudgetNeeds"; // fork: what the budget stopped
import { HealthNeeds } from "./HealthNeeds"; // fork: what the Health page found past a limit (issue #70)
import { useHealthNeeds } from "../../lib/fork/health";
import { useBudgetNeeds } from "../../lib/fork/spendHooks";
import { useNeedsItems, useNow } from "./useNeedsYou";

function threadLink(id: string, handoff = false) {
  const target = threadTarget(id);
  return `/api/thread-link?environmentId=${encodeURIComponent(target.environmentId ?? "")}&threadId=${encodeURIComponent(target.threadId)}${handoff ? "&handoff=t3" : ""}`;
}

/** Opens the item's thread in the app, or in T3 Code when it only lives on another machine. */
function openThread(item: NeedsItem) {
  if (item.inApp) selectThread(item.bot, item.id);
  else window.open(threadLink(item.id), "_blank", "noopener,noreferrer");
}

export function NeedsYouPage({ narrow, onBack }: { narrow: boolean; onBack: () => void }) {
  const items = useNeedsItems();
  const budget = useBudgetNeeds().length + useHealthNeeds().length; // fork: paused bots and routines, and a size past its limit, count here too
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
          items={NEEDS_FILTERS.map(({ id, label }) => ({ id, label, count: counts[id] + (id === "all" ? budget : 0) }))}
        />
      </div>
      <div className="scroll-thin min-h-0 flex-1 overflow-y-auto px-2 pb-3">
        {filter === "all" && <BudgetNeeds />}
        {filter === "all" && <HealthNeeds />}
        {!order.length && !(budget && filter === "all") && (
          <FilterEmpty filter={filter} counts={counts} onShowAll={() => setFilter("all")} />
        )}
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
      </div>
      {!narrow && <KeyHints decline={decline?.label ?? null} />}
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
}: {
  filter: NeedsFilter;
  counts: ReturnType<typeof needsCounts>;
  onShowAll: () => void;
}) {
  if (filter === "all") return <p className="px-3 pt-6 text-[13px] text-muted">Nothing needs you.</p>;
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
  const replyable = item.inApp && item.kind !== "question";
  return (
    <div className="flex min-h-0 flex-1 flex-col" style={botTokens(item.bot.color)}>
      <DetailBar
        narrow={narrow}
        position={position}
        total={total}
        onBack={onBack}
        onStep={onStep}
        onOpen={() => openThread(item)}
      />
      <div key={item.id} className="kin-swap scroll-thin min-h-0 flex-1 overflow-y-auto px-3 py-4 sm:px-5">
        <div className="mx-auto flex max-w-[640px] flex-col gap-4">
          <ContextBar
            item={item}
            now={now}
            earlierHidden={!!message?.earlierHidden}
            onOpen={narrow ? () => openThread(item) : undefined}
          />
          {message && <LastMessage item={item} text={message.text} />}
          <ItemBody item={item} />
        </div>
      </div>
      {replyable && !narrow && <ReplyBox key={`reply:${item.id}`} item={item} inputRef={replyRef} decline={decline} />}
    </div>
  );
}

function ItemBody({ item }: { item: NeedsItem }) {
  if (item.kind === "failed") {
    return (
      <div className="flex items-start gap-3 rounded-2xl bg-danger-bg px-4 py-3.5">
        <CircleAlert size={18} aria-hidden="true" className="mt-0.5 shrink-0 text-danger-text" />
        <div className="min-w-0 text-[13.5px] leading-5">
          <p className="font-medium">{item.bot.name}'s run failed</p>
          <p className="text-muted">Open the thread to see what happened, then ask {item.bot.name} to try again.</p>
          {/* A failure waits until the person has seen it; this is how the list empties. It stays in the chat. */}
          <div className="mt-3">
            <Pill
              variant="soft"
              onClick={() =>
                void dismissFailure(item.id, item.at).then((ok) => ok || toast("Couldn't dismiss that. Try again."))
              }
            >
              Dismiss
            </Pill>
          </div>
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
        <div className="mb-4 flex -space-x-3" aria-hidden="true">
          {faces.map((bot) => (
            <Avatar
              key={bot.slug}
              shape={bot.shape}
              color={bot.color}
              material={bot.material}
              picture={bot.avatarImage}
              size={56}
              state="happy"
            />
          ))}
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
