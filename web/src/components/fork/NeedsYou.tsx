// fork: the Needs you page (delivery 4; "04 · Needs you" frames in docs/design). Everything waiting on you across
// every bot, newest first. A list on the left; the selected item on the right, where an approval or a question is
// answered in place. J and K move, Enter opens the thread, Esc goes back.
import { useEffect, useMemo, useRef, useState } from "react";
import { clsx } from "clsx";
import { ArrowLeft, ArrowUpRight, ChevronDown, ChevronUp, CircleAlert } from "lucide-react";
import { selectThread, useApp } from "../../store";
import {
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
import { timeAgo } from "../../lib/projects";
import { threadTarget } from "../../lib/t3";
import { Avatar } from "../Avatar";
import { PendingThreadCards } from "../RunControls";
import { useWorkRows } from "../useWorkOverview";
import { Pill } from "../ui";
import { useNeedsItems, useNow } from "./useNeedsYou";

const KIND_LABEL = { approval: "Approval", question: "Question", failed: "Failed" } as const;
const DEFAULT_TITLE = { approval: "Wants your approval", question: "Has a question", failed: "Run failed" } as const;

function threadLink(id: string, handoff = false) {
  const target = threadTarget(id);
  return `/api/thread-link?environmentId=${encodeURIComponent(target.environmentId ?? "")}&threadId=${encodeURIComponent(target.threadId)}${handoff ? "&handoff=t3" : ""}`;
}

/** Opens the item's thread in the app, or in T3 Code when it only lives on another machine. */
function openThread(item: NeedsItem) {
  if (item.inApp) selectThread(item.bot, item.id);
  else window.open(threadLink(item.id), "_blank", "noopener,noreferrer");
}

const domId = (id: string) => `needs-${id}`;

export function NeedsYouPage({ narrow, onBack }: { narrow: boolean; onBack: () => void }) {
  const items = useNeedsItems();
  const data = useApp((state) => state.threadData);
  const [filter, setFilter] = useState<NeedsFilter>("all");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  // Narrow screens show the list or one item, never both.
  const [showItem, setShowItem] = useState(false);
  const now = useNow();
  const list = useRef<HTMLDivElement>(null);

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
      const action = needsKey(event, { overlayOpen: hasOpenOverlay(document) });
      if (!action) return;
      if (action === "next" || action === "previous") {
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
  }, [order, selectedId, selected, narrow, showItem, onBack]);

  const position = selected ? order.indexOf(selected) + 1 : 0;
  const listPane = (
    <section
      aria-label="Needs you"
      className={clsx(
        "flex min-h-0 flex-col bg-sidebar",
        narrow ? "min-w-0 flex-1" : "w-[340px] shrink-0 border-r border-line",
      )}
    >
      <PageHeader narrow={narrow} onBack={onBack} total={counts.all} />
      <div role="tablist" aria-label="Filter" className="flex shrink-0 flex-wrap gap-1 px-3 pb-2">
        {NEEDS_FILTERS.map(({ id, label }) => (
          <button
            key={id}
            type="button"
            role="tab"
            aria-selected={filter === id}
            onClick={() => setFilter(id)}
            className={clsx(
              "flex min-h-8 shrink-0 items-center gap-1.5 rounded-full px-3 text-[12.5px] max-sm:min-h-11",
              filter === id ? "bg-pill text-pill-fg" : "bg-pill-soft hover:bg-active",
            )}
          >
            {label} <span className="tabular opacity-70">{counts[id]}</span>
          </button>
        ))}
      </div>
      <div className="scroll-thin min-h-0 flex-1 overflow-y-auto px-2 pb-3">
        {!order.length && <FilterEmpty filter={filter} counts={counts} onShowAll={() => setFilter("all")} />}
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
      {!narrow && <KeyHints position={position} total={order.length} />}
    </section>
  );

  const detailPane = (
    <section aria-label="Selected request" className="flex min-w-0 flex-1 flex-col bg-app">
      {selected ? (
        <ItemDetail
          item={selected}
          now={now}
          narrow={narrow}
          position={position}
          total={order.length}
          onBack={() => setShowItem(false)}
          onStep={(key) => setSelectedId(stepSelection(order, selectedId, key))}
        />
      ) : counts.all === 0 ? (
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
        ) : counts.all === 0 ? (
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

function PageHeader({ narrow, onBack, total }: { narrow: boolean; onBack: () => void; total: number }) {
  return (
    <header className="shrink-0 px-4 pt-3 pb-2">
      <div className="flex items-center gap-2">
        {narrow && (
          <button
            className="-ml-2 grid size-11 place-items-center rounded-full hover:bg-hover"
            aria-label="Back"
            onClick={onBack}
          >
            <ArrowLeft size={20} aria-hidden="true" />
          </button>
        )}
        <h1 className="font-display text-[20px] font-semibold">Needs you</h1>
      </div>
      <p className="text-[12.5px] text-muted" aria-live="polite">
        {total ? `${total} ${total === 1 ? "thing is" : "things are"} waiting on you` : "Nothing is waiting on you"}
      </p>
    </header>
  );
}

function NeedsRow({
  item,
  now,
  selected,
  info,
  onPick,
}: {
  item: NeedsItem;
  now: number;
  selected: boolean;
  info: ReturnType<typeof requestInfo>;
  onPick: () => void;
}) {
  return (
    <li role="presentation">
      <button
        type="button"
        id={domId(item.id)}
        role="option"
        aria-selected={selected}
        onClick={onPick}
        className={clsx(
          "flex min-h-14 w-full min-w-0 items-start gap-2.5 rounded-xl px-2.5 py-2 text-left focus-visible:outline-2 focus-visible:outline-focus",
          selected ? "bg-active" : "hover:bg-hover",
        )}
      >
        <Avatar
          shape={item.bot.shape}
          color={item.bot.color}
          material={item.bot.material}
          picture={item.bot.avatarImage}
          size={32}
        />
        <span className="min-w-0 flex-1">
          <span className="flex min-w-0 items-baseline gap-1.5 text-[12.5px] leading-[18px] text-muted">
            <span className="shrink-0 font-medium text-fg">{item.bot.name}</span>
            <span className="min-w-0 flex-1 truncate">· {item.thread}</span>
            <time dateTime={item.at} className="tabular shrink-0">
              {timeAgo(item.at, now)}
            </time>
          </span>
          <span className="block truncate text-[13.5px] leading-5">{info?.title ?? DEFAULT_TITLE[item.kind]}</span>
          <span className="flex items-center gap-1.5 text-[12.5px] leading-[18px]">
            <span
              className={clsx("shrink-0 font-medium", item.kind === "failed" ? "text-danger-text" : "text-warn-text")}
            >
              {KIND_LABEL[item.kind]}
            </span>
            {info?.detail && <span className="min-w-0 flex-1 truncate text-muted">{info.detail}</span>}
          </span>
        </span>
      </button>
    </li>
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

function Key({ children }: { children: string }) {
  return (
    <kbd className="rounded-md border border-line bg-fill-1 px-1.5 py-0.5 font-mono text-[11px] text-fg">
      {children}
    </kbd>
  );
}

function KeyHints({ position, total }: { position: number; total: number }) {
  return (
    <footer className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-1 border-t border-line px-4 py-2.5 text-[12px] text-muted">
      <span className="flex items-center gap-1.5">
        <Key>J</Key> next
      </span>
      <span className="flex items-center gap-1.5">
        <Key>K</Key> previous
      </span>
      <span className="flex items-center gap-1.5">
        <Key>↵</Key> open
      </span>
      <span className="flex items-center gap-1.5">
        <Key>Esc</Key> back
      </span>
      {total > 0 && (
        <span className="tabular ml-auto">
          {position} of {total}
        </span>
      )}
    </footer>
  );
}

function ItemDetail({
  item,
  now,
  narrow,
  position,
  total,
  onBack,
  onStep,
}: {
  item: NeedsItem;
  now: number;
  narrow: boolean;
  position: number;
  total: number;
  onBack: () => void;
  onStep: (key: "next" | "previous") => void;
}) {
  return (
    <div className="flex min-h-0 flex-1 flex-col" style={botTokens(item.bot.color)}>
      <header className="flex min-h-14 shrink-0 items-center gap-2 border-b border-line px-3 sm:px-5">
        {narrow && (
          <button
            className="grid size-11 shrink-0 place-items-center rounded-full hover:bg-hover"
            aria-label="Back to the list"
            onClick={onBack}
          >
            <ArrowLeft size={20} aria-hidden="true" />
          </button>
        )}
        <Avatar
          shape={item.bot.shape}
          color={item.bot.color}
          material={item.bot.material}
          picture={item.bot.avatarImage}
          size={28}
        />
        <div className="min-w-0 flex-1">
          <div className="truncate text-[14px]">
            <span className="font-display font-semibold">{item.bot.name}</span>
            <span className="text-muted"> · {item.thread}</span>
          </div>
          <div className="text-[12px] text-muted">
            {item.kind === "failed" ? "Failed" : "Asked"} {timeAgo(item.at, now)}
          </div>
        </div>
        {narrow && total > 0 && (
          <>
            <span className="tabular shrink-0 text-[12.5px] text-muted">
              {position} of {total}
            </span>
            <button
              className="grid size-11 shrink-0 place-items-center rounded-full hover:bg-hover disabled:opacity-40"
              aria-label="Previous"
              disabled={position <= 1}
              onClick={() => onStep("previous")}
            >
              <ChevronUp size={18} aria-hidden="true" />
            </button>
            <button
              className="grid size-11 shrink-0 place-items-center rounded-full hover:bg-hover disabled:opacity-40"
              aria-label="Next"
              disabled={position >= total}
              onClick={() => onStep("next")}
            >
              <ChevronDown size={18} aria-hidden="true" />
            </button>
          </>
        )}
        {!narrow && (
          <Pill variant="soft" onClick={() => openThread(item)} className="shrink-0">
            Open thread <ArrowUpRight size={14} aria-hidden="true" />
          </Pill>
        )}
      </header>
      <div className="scroll-thin min-h-0 flex-1 overflow-y-auto px-3 py-4 sm:px-5">
        <div className="mx-auto flex max-w-[640px] flex-col gap-3">
          <ItemBody item={item} />
          {narrow && (
            <Pill variant="soft" onClick={() => openThread(item)} className="self-start">
              Open thread <ArrowUpRight size={14} aria-hidden="true" />
            </Pill>
          )}
        </div>
      </div>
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
              <li key={row.id}>
                <button
                  type="button"
                  onClick={() =>
                    row.inApp
                      ? selectThread(row.bot, row.id)
                      : window.open(threadLink(row.id), "_blank", "noopener,noreferrer")
                  }
                  className="flex min-h-11 w-full items-center gap-2.5 rounded-xl border border-line bg-card px-3 py-2 text-[13px] hover:bg-hover"
                >
                  <Avatar
                    shape={row.bot.shape}
                    color={row.bot.color}
                    material={row.bot.material}
                    picture={row.bot.avatarImage}
                    size={24}
                  />
                  <span className="font-medium">{row.bot.name}</span>
                  <span className="min-w-0 flex-1 truncate text-muted">{row.title}</span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
