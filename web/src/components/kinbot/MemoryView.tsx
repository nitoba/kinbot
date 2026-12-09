// "What <bot> knows about you" (issue #66, boards `17 · Memory`): the hero, the amber "Keep it?" card, Recent as a timeline,
// About you and How it remembers. It draws one column and, when it has the room (a container query, so it follows the page or the
// Details panel it sits in), two. The cards are MemoryCards.tsx, the timeline MemoryRecent.tsx, the sheet MemorySettingsSheet.tsx.
import { clsx } from "clsx";
import {
  ActivityIcon,
  BrainIcon,
  CheckIcon,
  PlusIcon,
  SearchIcon,
  SearchXIcon,
  Settings2Icon,
  WifiOffIcon,
  XIcon,
} from "../../icons";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { matchesQuery, MEMORY_UNDO_MS, type MemoryEntry } from "../../../../shared/memory-review.mts";
import {
  dismissMemoryToast,
  MemoryChangeError,
  memoryReviewApi,
  useMemoryReview,
  withEntry,
  withoutEntry,
} from "../../lib/kinbot/memoryReview";
import type { Bot } from "../../lib/types";
import { openHealth, selectThread, setDetailsOpen, toast } from "../../store";
import { Pill } from "../ui";
import { Skeleton } from "./Shimmer";
import { AboutYou, HowItWorks, KeepButton, KeepCard, MemoryHero, WaitingList } from "./MemoryCards";
import { MemoryRecent, type Ghost, type RowOps } from "./MemoryRecent";
import { MemorySettingsSheet } from "./MemorySettingsSheet";

const NARROW_PX = 640;

/** Whether the memory search store answers: a banner says so when it doesn't (the bot keeps working; the files are the memory). */
function useStoreDown(): boolean {
  const [down, setDown] = useState(false);
  useEffect(() => {
    let alive = true;
    const look = () =>
      fetch("/api/memory/status", { cache: "no-store" })
        .then((res) => (res.ok ? res.json() : null))
        .then((body: { state?: string } | null) => alive && setDown(body?.state === "failed"))
        .catch(() => {});
    void look();
    const timer = setInterval(() => document.visibilityState === "visible" && void look(), 20_000);
    return () => {
      alive = false;
      clearInterval(timer);
    };
  }, []);
  return down;
}

function Empty({
  icon: Icon,
  title,
  body,
  children,
}: {
  icon: typeof BrainIcon;
  title: string;
  body: string;
  children?: React.ReactNode;
}) {
  return (
    <div className="kin-mr-empty flex flex-col items-center px-6 py-10 text-center">
      <span className="mb-3 grid size-12 place-items-center rounded-full bg-success-bg text-success-text">
        <Icon size={22} aria-hidden="true" />
      </span>
      <h3 className="text-[15px] font-semibold">{title}</h3>
      <p className="mt-1 max-w-[34ch] text-[13px] leading-5 text-muted">{body}</p>
      {children && <div className="mt-3">{children}</div>}
    </div>
  );
}

function Loading() {
  return (
    <div className="shimmer-container flex flex-col gap-2" aria-busy="true" aria-label="Loading memory">
      {[70, 90, 56].map((width) => (
        <div key={width} className="flex items-center gap-3 rounded-xl border border-line bg-card px-3 py-3">
          <Skeleton width={32} height={32} radius={16} />
          <div className="flex min-w-0 flex-1 flex-col gap-2">
            <Skeleton width={`${width}%`} height={12} />
            <Skeleton width="38%" height={9} />
          </div>
        </div>
      ))}
    </div>
  );
}

/** Everything on the page belongs to one bot: another bot is another page, so it starts from nothing. */
export function MemoryView({
  bot,
  toolbarStart,
}: {
  bot: Bot;
  /** On the page: the breadcrumb, on the toolbar's row. */ toolbarStart?: React.ReactNode;
}) {
  return <MemoryViewFor key={bot.slug} bot={bot} toolbarStart={toolbarStart} />;
}

const fail = (cause: unknown, fallback: string) =>
  toast(cause instanceof Error && cause.message ? cause.message : fallback);

function MemoryViewFor({ bot, toolbarStart }: { bot: Bot; toolbarStart?: React.ReactNode }) {
  const { review, error, stale, refresh, patch } = useMemoryReview(bot.slug);
  const storeDown = useStoreDown();
  const root = useRef<HTMLDivElement>(null);
  const [narrow, setNarrow] = useState(false);
  const [query, setQuery] = useState("");
  const [adding, setAdding] = useState(false);
  const [draft, setDraft] = useState("");
  const [addError, setAddError] = useState("");
  const [sheet, setSheet] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [aboutOpen, setAboutOpen] = useState(false);
  const [ghosts, setGhosts] = useState<Ghost[]>([]);
  const [busy, setBusy] = useState<ReadonlySet<string>>(new Set());
  const [leaving, setLeaving] = useState<string | null>(null);
  const [fresh, setFresh] = useState<ReadonlySet<string>>(new Set());
  const [changed, setChanged] = useState<Record<string, number>>({});
  const [now, setNow] = useState(() => Date.now());
  const search = useRef<HTMLInputElement>(null);
  const seen = useRef<Map<string, string> | null>(null);
  const mine = useRef<Map<string, number>>(new Map());

  useEffect(() => {
    const node = root.current;
    if (!node || typeof ResizeObserver === "undefined") return;
    const watch = new ResizeObserver(([entry]) => setNarrow((entry?.contentRect.width ?? 999) < NARROW_PX));
    watch.observe(node);
    return () => watch.disconnect();
  }, []);

  // A clock for the countdowns, only while something counts down.
  useEffect(() => {
    if (!ghosts.some((ghost) => ghost.state === "forgotten") && Object.keys(changed).length === 0 && fresh.size === 0)
      return;
    const timer = setInterval(() => {
      const at = Date.now();
      setNow(at);
      setGhosts((list) =>
        list.some((ghost) => ghost.state === "forgotten" && ghost.until <= at)
          ? list.filter((ghost) => ghost.state !== "forgotten" || ghost.until > at)
          : list,
      );
      setChanged((list) =>
        Object.values(list).some((when) => at - when >= 5_000)
          ? Object.fromEntries(Object.entries(list).filter(([, when]) => at - when < 5_000))
          : list,
      );
    }, 500);
    return () => clearInterval(timer);
  }, [ghosts, changed, fresh]);

  // New rows slide in; a row another device changed is highlighted. The first load is neither.
  useEffect(() => {
    if (!review) return;
    const previous = seen.current;
    const next = new Map(review.entries.map((entry) => [entry.id, entry.updatedAt]));
    seen.current = next;
    if (!previous) return;
    const added = review.entries.filter((entry) => !previous.has(entry.id)).map((entry) => entry.id);
    const at = Date.now();
    const elsewhere = review.entries
      .filter(
        (entry) =>
          previous.has(entry.id) &&
          previous.get(entry.id) !== entry.updatedAt &&
          at - (mine.current.get(entry.id) ?? 0) > 4_000,
      )
      .map((entry) => entry.id);
    if (added.length) {
      setFresh((list) => new Set([...list, ...added]));
      window.setTimeout(() => setFresh((list) => new Set([...list].filter((id) => !added.includes(id)))), 700);
    }
    if (elsewhere.length) {
      setNow(at);
      setChanged((list) => ({ ...list, ...Object.fromEntries(elsewhere.map((id) => [id, at])) }));
    }
  }, [review]);

  // "/" looks something up, as the field says.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      if (event.key !== "/" || event.metaKey || event.ctrlKey || event.altKey) return;
      if (target?.closest("input, textarea, select, [contenteditable='true'], [role='dialog']")) return;
      event.preventDefault();
      search.current?.focus();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const entries = useMemo(() => review?.entries ?? [], [review]);
  const pending = useMemo(() => entries.filter((entry) => entry.status === "pending"), [entries]);
  const active = useMemo(() => entries.filter((entry) => entry.status === "active"), [entries]);
  const found = useMemo(() => active.filter((entry) => matchesQuery(entry, query)), [active, query]);
  const recent = useMemo(() => found.filter((entry) => entry.source.kind !== "earlier"), [found]);
  const about = useMemo(
    () => found.filter((entry) => entry.author === "owner" || entry.group || entry.source.kind === "earlier"),
    [found],
  );
  const mode = review?.settings.mode ?? "auto";

  const flag = (id: string, on: boolean) =>
    setBusy((list) => {
      const next = new Set(list);
      if (on) next.add(id);
      else next.delete(id);
      return next;
    });

  const keep = async (entry: MemoryEntry) => {
    flag(entry.id, true);
    setLeaving(entry.id);
    try {
      const saved = await memoryReviewApi.act(bot.slug, entry.id, "keep");
      // The card lifts out, then the row drops into Today.
      window.setTimeout(() => {
        patch((current) => withEntry(current, saved));
        setLeaving(null);
        flag(entry.id, false);
      }, 260);
    } catch (cause) {
      setLeaving(null);
      flag(entry.id, false);
      fail(cause, "Couldn’t keep that");
      void refresh();
    }
  };
  const decline = async (entry: MemoryEntry) => {
    flag(entry.id, true);
    setLeaving(entry.id);
    try {
      await memoryReviewApi.act(bot.slug, entry.id, "decline");
      window.setTimeout(() => {
        patch((current) => withoutEntry(current, entry.id));
        setLeaving(null);
        flag(entry.id, false);
      }, 220);
    } catch (cause) {
      setLeaving(null);
      flag(entry.id, false);
      fail(cause, "Couldn’t do that");
      void refresh();
    }
  };

  const forget = useCallback(
    async (entry: MemoryEntry) => {
      try {
        await memoryReviewApi.act(bot.slug, entry.id, "forget");
        patch((current) => withoutEntry(current, entry.id));
        setGhosts((list) => [
          ...list.filter((ghost) => ghost.entry.id !== entry.id),
          { entry, state: "forgotten", until: Date.now() + MEMORY_UNDO_MS },
        ]);
        setNow(Date.now());
        dismissMemoryToast();
      } catch (cause) {
        if (cause instanceof MemoryChangeError && cause.code === "not-found") return void refresh();
        setGhosts((list) => [
          ...list.filter((ghost) => ghost.entry.id !== entry.id),
          { entry, state: "failed", until: 0 },
        ]);
      }
    },
    [bot.slug, patch, refresh],
  );

  const restore = async (ghost: Ghost) => {
    try {
      const back = await memoryReviewApi.act(bot.slug, ghost.entry.id, "restore");
      patch((current) => withEntry(current, back));
      setGhosts((list) => list.filter((candidate) => candidate.entry.id !== ghost.entry.id));
    } catch (cause) {
      fail(cause, "Couldn’t bring that back");
    }
  };

  const ops: RowOps = {
    forget,
    restore: async (entry) => restore({ entry, state: "forgotten", until: 0 }),
    edit: async (entry, text) => {
      mine.current.set(entry.id, Date.now());
      try {
        const saved = await memoryReviewApi.edit(bot.slug, entry.id, { text, expectedUpdatedAt: entry.updatedAt });
        patch((current) => withEntry(current, saved));
      } catch (cause) {
        if (cause instanceof MemoryChangeError && cause.code === "changed" && cause.entry) {
          // Someone changed it somewhere else: their version is shown, highlighted, and nothing was overwritten.
          const theirs = cause.entry;
          patch((current) => withEntry(current, theirs));
          setNow(Date.now());
          setChanged((list) => ({ ...list, [theirs.id]: Date.now() }));
          throw new Error(
            "This changed on another device. Its latest version is shown; edit that if you still want to.",
            { cause },
          );
        }
        throw cause;
      }
    },
    openChat: (entry) => {
      if (!entry.source.threadId) return;
      selectThread(bot, entry.source.threadId);
      setDetailsOpen(false);
    },
  };

  const addMemory = async () => {
    const text = draft.replace(/\s+/gu, " ").trim();
    if (!text) return;
    setAddError("");
    try {
      const entry = await memoryReviewApi.add(bot.slug, { text });
      mine.current.set(entry.id, Date.now());
      patch((current) => withEntry(current, entry));
      setDraft("");
      setAdding(false);
    } catch (cause) {
      setAddError(cause instanceof Error ? cause.message : "Couldn’t save that");
    }
  };

  const changeSettings = async (change: Partial<NonNullable<typeof review>["settings"]>) => {
    const settings = await memoryReviewApi.settings(bot.slug, change);
    patch((current) => ({ ...current, settings }));
  };

  const searching = query.trim() !== "";
  const first = pending[0];
  const showCard = pending.length === 1 && first?.source.kind === "outside";
  const empty = review && active.length === 0 && ghosts.length === 0 && pending.length === 0;

  const recentEmpty = searching ? (
    <Empty
      icon={SearchXIcon}
      title={`Nothing about “${query.trim()}”`}
      body={`Try another word, or tell ${bot.name} yourself.`}
    >
      <Pill variant="soft" className="h-8 gap-1.5 px-3 text-[12.5px]" onClick={() => setQuery("")}>
        <XIcon size={13} aria-hidden="true" /> Clear search
      </Pill>
    </Empty>
  ) : mode === "off" ? (
    <Empty
      icon={Settings2Icon}
      title={`${bot.name} isn’t remembering new things`}
      body={
        active.length
          ? `It still uses the ${active.length} things it knows. Turn memory on in Memory settings.`
          : "Turn memory on in Memory settings, or add something yourself."
      }
    >
      <Pill variant="soft" className="h-8 gap-1.5 px-3 text-[12.5px]" onClick={() => setSheet(true)}>
        <Settings2Icon size={13} aria-hidden="true" /> Memory settings
      </Pill>
    </Empty>
  ) : (
    <Empty
      icon={BrainIcon}
      title={`${bot.name} hasn’t learned anything yet`}
      body="As you chat, it keeps the useful bits here. You can also tell it something yourself."
    >
      <Pill variant="soft" className="h-8 gap-1.5 px-3 text-[12.5px]" onClick={() => setAdding(true)}>
        <PlusIcon size={13} aria-hidden="true" /> Add a memory
      </Pill>
    </Empty>
  );

  return (
    <div ref={root} className={clsx("kin-mr", narrow && "kin-mr-narrow")} data-narrow={narrow ? "" : undefined}>
      <div className="kin-mr-toolbar mb-3 flex flex-wrap items-center gap-2">
        {toolbarStart && <div className="mr-auto min-w-0 max-[640px]:basis-full">{toolbarStart}</div>}
        <label className="kin-mr-field flex h-10 min-w-0 flex-1 basis-[220px] items-center gap-2 rounded-xl border border-line bg-card px-3 focus-within:border-line-strong max-w-[360px]">
          <SearchIcon size={15} aria-hidden="true" className="kin-mr-glass shrink-0 text-muted" />
          <input
            ref={search}
            type="search"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={(event) => event.key === "Escape" && (setQuery(""), event.currentTarget.blur())}
            placeholder={`Search what ${bot.name} knows`}
            aria-label={`Search what ${bot.name} knows`}
            className="min-w-0 flex-1 bg-transparent text-[13.5px] outline-none"
          />
          {query ? (
            <button
              type="button"
              aria-label="Clear search"
              onClick={() => setQuery("")}
              className="kin-mr-clear grid size-6 place-items-center rounded-full text-muted hover:bg-hover"
            >
              <XIcon size={13} />
            </button>
          ) : (
            <kbd aria-hidden="true" className="rounded border border-line px-1.5 text-[11px] text-text-subtle">
              /
            </kbd>
          )}
        </label>
        <Pill
          variant="soft"
          className="h-10 gap-1.5 px-3.5 text-[13.5px]"
          onClick={() => setAdding((value) => !value)}
          aria-expanded={adding}
          aria-label="Add a memory"
        >
          <PlusIcon size={15} aria-hidden="true" /> <span className="max-[640px]:hidden">Add a memory</span>
        </Pill>
      </div>

      {adding && (
        <form
          className="kin-mr-add mb-3 rounded-2xl border border-line bg-card p-3"
          onSubmit={(event) => {
            event.preventDefault();
            void addMemory();
          }}
        >
          <textarea
            autoFocus
            value={draft}
            rows={2}
            maxLength={300}
            placeholder={`Something ${bot.name} should always know`}
            aria-label={`A memory to give ${bot.name}`}
            onChange={(event) => setDraft(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Escape") setAdding(false);
              else if (event.key === "Enter" && !event.shiftKey) {
                event.preventDefault();
                void addMemory();
              }
            }}
            className="block w-full resize-none rounded-lg border border-line bg-fill-1 px-3 py-2 text-[15px] leading-6 outline-none"
          />
          {addError && (
            <p role="alert" className="mt-1 text-[12.5px] text-danger">
              {addError}
            </p>
          )}
          <div className="mt-2 flex items-center gap-2">
            <span className="mr-auto text-[12px] text-muted">
              Saved as yours: {bot.name} and cleanup won’t change it
            </span>
            <Pill variant="soft" type="button" className="h-8 px-3.5 text-[12.5px]" onClick={() => setAdding(false)}>
              Cancel
            </Pill>
            <KeepButton type="submit" className="h-8 px-3.5 text-[12.5px]" disabled={!draft.trim()}>
              <CheckIcon size={14} aria-hidden="true" /> Save
            </KeepButton>
          </div>
        </form>
      )}

      {!review && !error && <Loading />}
      {!review && error && (
        <div role="alert" className="rounded-xl border border-line p-3 text-[13px] text-danger">
          Couldn’t load memory: {error}{" "}
          <button
            className="ml-2 inline-flex min-h-11 items-center px-2 underline focus-visible:outline-2"
            onClick={() => void refresh()}
          >
            Retry
          </button>
        </div>
      )}

      {review && (
        <div className="kin-mr-grid">
          <div className="kin-mr-main flex min-w-0 flex-col gap-3.5">
            {!narrow && <MemoryHero bot={bot} stats={review.stats} mode={mode} onSettings={() => setSheet(true)} />}
            {stale && (
              <div
                role="status"
                className="flex items-center gap-2 rounded-xl bg-warn-bg px-3 py-2 text-[12.5px] text-warn-text"
              >
                <WifiOffIcon size={14} aria-hidden="true" /> Can’t reach Kinbot right now. This may be out of date.
                <button type="button" className="ml-auto underline" onClick={() => void refresh()}>
                  Retry
                </button>
              </div>
            )}
            {storeDown && (
              <div
                role="status"
                className="flex items-center gap-2 rounded-xl bg-warn-bg px-3 py-2.5 text-[12.5px] leading-5 text-warn-text"
              >
                <ActivityIcon size={14} aria-hidden="true" className="shrink-0" />
                <span className="min-w-0 flex-1">
                  Memory search isn’t answering. {bot.name} keeps working; what it learns is kept in its notes and is
                  searchable again when it’s back.
                </span>
                <Pill variant="soft" className="h-8 shrink-0 px-3 text-[12.5px]" onClick={() => openHealth()}>
                  Open Health
                </Pill>
              </div>
            )}
            {mode === "off" && active.length > 0 && !searching && (
              <div className="flex items-center gap-2 rounded-xl bg-fill-2 px-3 py-2.5 text-[12.5px] text-muted">
                <Settings2Icon size={14} aria-hidden="true" /> {bot.name} isn’t remembering new things. It still uses
                the {active.length} it knows.
                <button
                  type="button"
                  className="ml-auto font-medium text-success-text hover:underline"
                  onClick={() => setSheet(true)}
                >
                  Memory settings
                </button>
              </div>
            )}

            {showCard && first && (
              <KeepCard
                name={bot.name}
                entry={first}
                busy={busy.has(first.id)}
                leaving={leaving === first.id}
                onKeep={() => void keep(first)}
                onDecline={() => void decline(first)}
              />
            )}
            {!showCard && pending.length > 0 && (
              <WaitingList
                entries={pending}
                busy={busy}
                onKeep={(entry) => void keep(entry)}
                onDecline={(entry) => void decline(entry)}
              />
            )}

            {empty && !searching ? (
              recentEmpty
            ) : (
              <section aria-label="Recent">
                <div className="flex items-baseline gap-2.5">
                  <h3 className="text-[17px] font-semibold">Recent</h3>
                  <span className="text-[13px] text-muted">
                    {mode === "ask-all"
                      ? `what ${bot.name} saved after you said yes`
                      : `what ${bot.name} saved on its own`}
                  </span>
                </div>
                <MemoryRecent
                  name={bot.name}
                  entries={recent}
                  ghosts={searching ? [] : ghosts}
                  ops={ops}
                  narrow={narrow}
                  fresh={fresh}
                  changed={changed}
                  now={now}
                  empty={recentEmpty}
                  onRestore={(ghost) => void restore(ghost)}
                  onRetry={(ghost) => void forget(ghost.entry)}
                />
              </section>
            )}
          </div>

          <aside
            className="kin-mr-side flex min-w-0 flex-col gap-3.5"
            aria-label={`About you and how ${bot.name} remembers`}
          >
            {narrow ? (
              <button
                type="button"
                aria-expanded={aboutOpen}
                onClick={() => setAboutOpen((value) => !value)}
                className="flex min-h-12 items-center gap-3 rounded-xl bg-fill-2 px-3.5 text-left text-[14.5px] hover:bg-hover"
              >
                <span className="flex-1">About you · {review.stats.remembered} things</span>
                <span aria-hidden="true" className={clsx("text-muted transition-transform", aboutOpen && "rotate-90")}>
                  ›
                </span>
              </button>
            ) : null}
            <AboutYou
              entries={about}
              total={review.stats.remembered}
              expanded={expanded}
              onSeeAll={() => setExpanded((value) => !value)}
              collapsed={narrow && !aboutOpen}
            />
            <HowItWorks name={bot.name} onSettings={() => setSheet(true)} />
          </aside>
        </div>
      )}

      {sheet && review && (
        <MemorySettingsSheet
          name={bot.name}
          settings={review.settings}
          onChange={changeSettings}
          onClose={() => setSheet(false)}
        />
      )}
    </div>
  );
}
