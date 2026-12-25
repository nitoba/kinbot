// "What <bot> knows" once somebody else reaches the bot (docs/design/MEMORY-ORIGIN.md, part 1; section 50 of the design): each memory is only
// yours or common, a filter shows one or the other, and a memory changes sides with a word about who gets to know. A bot only you use
// has the page it always had (MemoryView.tsx).
import { clsx } from "clsx";
import { useEffect, useMemo, useRef, useState } from "react";
import {
  BrainIcon,
  ChevronDownIcon,
  CircleAlertIcon,
  CircleCheckIcon,
  CloudOffIcon,
  ListChecksIcon,
  LoaderIcon,
  LockIcon,
  PlusIcon,
  RefreshCwIcon,
  SearchIcon,
  SearchXIcon,
  UserRoundIcon,
  UsersIcon,
  XIcon,
} from "../../icons";
import { matchesQuery, type MemoryEntry, type MemoryReview } from "../../../../shared/memory-review.mts";
import { fmt, t } from "../../lib/i18n";
import { dayLabel } from "../../lib/messageTime";
import {
  MemoryChangeError,
  memoryReviewApi,
  showMemoryToast,
  withEntry,
  withoutEntry,
  type MemoryReviewState,
} from "../../lib/kinbot/memoryReview";
import {
  memoryTwoApi,
  onOtherSide,
  quoted,
  type MemorySide,
  type MemorySplit,
  type SideFilter,
} from "../../lib/kinbot/memoryTwo";
import type { Bot } from "../../lib/types";
import { selectThread, setDetailsOpen, toast, useApp } from "../../store";
import { Pill } from "../ui";
import { Slot, useListMotion } from "./finish";
import { KeepCard, WaitingList } from "./MemoryCards";
import { MemorySettingsSheet } from "./MemorySettingsSheet";
import { AddDialog, MoveDialog } from "./MemoryTwoDialogs";
import {
  MarkedBar,
  MarkRow,
  MemoryRow,
  ReadersCard,
  ReadersLine,
  SplitCard,
  StateCard,
  TwoHero,
  WhereCard,
  type TwoOps,
} from "./MemoryTwoParts";
import { Segmented } from "./Segmented";

const NARROW_PX = 640;
const FIRST = 8;
const FIRST_MARKED = 5;
/** How long "It is common now" offers to undo. */
const UNDO_MS = 12_000;

type Notice =
  | { kind: "did"; to: MemorySide; entries: MemoryEntry[] }
  | { kind: "failed"; to: MemorySide; entries: MemoryEntry[] }
  /** It didn't answer, and which side they are on couldn't be read either. */
  | { kind: "unknown"; to: MemorySide; entries: MemoryEntry[] }
  | { kind: "already"; to: MemorySide; at: string };
export type Toolbar = React.ReactNode | ((detail: string) => React.ReactNode);

/** The name of the room each conversation is in: a memory from one says which. */
function useRoomOf() {
  const rooms = useApp((state) => state.allRooms);
  const names = useMemo(
    () => new Map(Object.values(rooms).flatMap((room) => (room.threadIds ?? []).map((id) => [id, room.name] as const))),
    [rooms],
  );
  return (entry: MemoryEntry) => (entry.source.threadId && names.get(entry.source.threadId)) || null;
}

const say = (cause: unknown) => toast(cause instanceof Error && cause.message ? cause.message : t("memView.doFailed"));

export function MemoryTwo({
  bot,
  review,
  split,
  state: { stale, refresh, patch },
  toolbarStart,
}: {
  bot: Bot;
  review: MemoryReview;
  split: MemorySplit;
  state: MemoryReviewState;
  toolbarStart?: Toolbar;
}) {
  const root = useRef<HTMLDivElement>(null);
  const [narrow, setNarrow] = useState(false);
  const [filter, setFilter] = useState<SideFilter>("all");
  const [query, setQuery] = useState("");
  const [older, setOlder] = useState(0);
  const [adding, setAdding] = useState(false);
  const [sheet, setSheet] = useState(false);
  const [moving, setMoving] = useState<{ entries: MemoryEntry[]; to: MemorySide } | null>(null);
  const [last, setNotice] = useState<Notice | null>(null);
  const [selecting, setSelecting] = useState(false);
  const [marked, setMarked] = useState<ReadonlySet<string>>(new Set());
  const [busy, setBusy] = useState<ReadonlySet<string>>(new Set());
  const [working, setWorking] = useState(false);
  const roomOf = useRoomOf();
  const { slug, name } = bot;

  useEffect(() => {
    const node = root.current;
    if (!node || typeof ResizeObserver === "undefined") return;
    const watch = new ResizeObserver(([entry]) => setNarrow((entry?.contentRect.width ?? 999) < NARROW_PX));
    watch.observe(node);
    return () => watch.disconnect();
  }, []);
  // A split or a join is over in a moment: it is looked at until then.
  const onItsWay = split.phase === "separating" || split.phase === "joining";
  useEffect(() => {
    if (!onItsWay) return;
    const timer = setInterval(() => void refresh(), 1_500);
    return () => clearInterval(timer);
  }, [onItsWay, refresh]);
  // Once the list says they are there, that is no longer in doubt.
  const there = (to: MemorySide) => (one: MemoryEntry) =>
    review.entries.some((entry) => entry.id === one.id && entry.side === to);
  const notice: Notice | null =
    last?.kind === "unknown" && last.entries.every(there(last.to)) ? { ...last, kind: "did" } : last;
  useEffect(() => {
    if (last?.kind !== "did") return;
    const timer = setTimeout(() => setNotice(null), UNDO_MS);
    return () => clearTimeout(timer);
  }, [last]);

  const active = useMemo(() => review.entries.filter((entry) => entry.status === "active"), [review]);
  const pending = review.entries.filter((entry) => entry.status === "pending");
  const count = (side: MemorySide) => active.filter((entry) => entry.side === side).length;
  const found = useMemo(() => active.filter((entry) => matchesQuery(entry, query)), [active, query]);
  const shown = found.filter((entry) => filter === "all" || entry.side === filter);
  const searching = query.trim() !== "";

  /** Has them on the other side, and says how it went. `again`: after not knowing, so what is there already went then. */
  async function move(entries: MemoryEntry[], to: MemorySide, { undo = false, again = false } = {}): Promise<boolean> {
    const said = (went: MemoryEntry[]) => setNotice(undo ? null : { kind: "did", to, entries: went });
    try {
      const { moved, already } = await memoryTwoApi.move(
        slug,
        entries.map(({ id }) => id),
        to,
      );
      const went = entries.filter(({ id }) => moved.includes(id) || (again && already.includes(id)));
      patch((current) => ({
        ...current,
        entries: current.entries.map((entry) => (moved.includes(entry.id) ? { ...entry, side: to } : entry)),
      }));
      const late = active.find(({ id }) => already.includes(id));
      if (undo || went.length) said(went);
      else if (late) {
        const now = await memoryReviewApi.review(slug).catch(() => null);
        const at = now?.entries.find(({ id }) => id === late.id)?.updatedAt ?? late.updatedAt;
        setNotice({ kind: "already", to, at });
      }
      return true;
    } catch {
      // It may have gone and only the answer was lost: nothing is said of who knows before the side is read again.
      const now = await memoryReviewApi.review(slug).catch(() => null);
      const sides = new Set(entries.map(({ id }) => now?.entries.find((entry) => entry.id === id)?.side));
      const side = sides.size === 1 ? [...sides][0] : undefined;
      if (side === to) {
        said(entries);
        return true;
      }
      setNotice({ kind: side ? "failed" : "unknown", to, entries });
      return false;
    } finally {
      void refresh();
    }
  }
  const done = () => {
    setSelecting(false);
    setMarked(new Set());
  };

  const flag = (id: string, on: boolean) =>
    setBusy((list) => new Set(on ? [...list, id] : [...list].filter((one) => one !== id)));
  const answer = async (entry: MemoryEntry, action: "keep" | "decline") => {
    flag(entry.id, true);
    try {
      const { status, ...saved } = await memoryReviewApi.act(slug, entry.id, action);
      patch((current) =>
        action === "keep"
          ? withEntry(current, { ...saved, status, side: entry.scope === "shared" ? "common" : entry.side })
          : withoutEntry(current, entry.id),
      );
    } catch (cause) {
      say(cause);
    } finally {
      flag(entry.id, false);
      void refresh();
    }
  };
  const ops: TwoOps = {
    move: (entry) => setMoving({ entries: [entry], to: entry.side === "common" ? "mine" : "common" }),
    edit: async (entry, text) => {
      try {
        const saved = await memoryReviewApi.edit(slug, entry.id, { text, expectedUpdatedAt: entry.updatedAt });
        patch((current) => withEntry(current, { ...saved, side: entry.side }));
      } catch (cause) {
        void refresh();
        if (cause instanceof MemoryChangeError && cause.code === "changed")
          throw new Error(t("memView.changed"), { cause });
        throw cause;
      }
    },
    forget: (entry) =>
      void memoryReviewApi.act(slug, entry.id, "forget").then(
        () => {
          patch((current) => withoutEntry(current, entry.id));
          showMemoryToast(slug, entry.id, entry.text, "undone");
        },
        (cause) => (say(cause), void refresh()),
      ),
    openChat: (entry) => {
      if (!entry.source.threadId) return;
      selectThread(bot, entry.source.threadId);
      setDetailsOpen(false);
    },
  };
  const told = async (what: "seen" | "keep" | "again" | "join") => {
    setWorking(true);
    try {
      await memoryTwoApi.split(slug, what);
    } catch (cause) {
      say(cause);
    } finally {
      await refresh();
      setWorking(false);
    }
  };

  const ready = split.phase === "separate";
  const mine = active.filter((entry) => entry.side === "mine");
  const card = ready && split.card && !searching;
  const detail = card ? t("memTwo.justSplit") : t("memTwo.count", { count: active.length });
  /** What can be marked: one side at a time, so the bar has one thing to do. */
  const markable = card ? mine : shown.filter((entry) => entry.side === (filter === "common" ? "common" : "mine"));
  const to: MemorySide = !card && filter === "common" ? "mine" : "common";
  const chosen = markable.filter((entry) => marked.has(entry.id));
  const mark = (id: string, on: boolean) =>
    setMarked((list) => new Set(on ? [...list, id] : [...list].filter((one) => one !== id)));
  const moveMarked = async () => {
    setWorking(true);
    const went = await move(chosen, to);
    if (went && card) await memoryTwoApi.split(slug, "seen").catch(() => {});
    if (went) done();
    await refresh();
    setWorking(false);
  };

  return (
    <div ref={root} className={clsx("kin-mr mem2", narrow && "kin-mr-narrow")} data-narrow={narrow ? "" : undefined}>
      <div className="mem2-toolbar">
        {toolbarStart && (
          <div className="mr-auto min-w-0 flex-1">
            {typeof toolbarStart === "function" ? toolbarStart(detail) : toolbarStart}
          </div>
        )}
        <label className="kin-mr-field kf-search mem2-search">
          <SearchIcon size={15} aria-hidden="true" className="kin-mr-glass shrink-0 text-muted" />
          <input
            type="search"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={(event) => event.key === "Escape" && (setQuery(""), event.currentTarget.blur())}
            placeholder={t("memView.searchKnows", { name })}
            aria-label={t("memView.searchKnows", { name })}
            className="min-w-0 flex-1 bg-transparent text-[13.5px] outline-none"
          />
          {query && (
            <button
              type="button"
              aria-label={t("words.clearSearch")}
              onClick={() => setQuery("")}
              className="kin-mr-clear grid size-6 place-items-center rounded-full text-muted hover:bg-hover"
            >
              <XIcon size={13} />
            </button>
          )}
        </label>
        <Pill
          variant={card || chosen.length ? "tonal" : "primary"}
          className="mem2-add"
          onClick={() => setAdding(true)}
          disabled={!ready || stale}
          aria-label={t("words.addMemory")}
        >
          <PlusIcon size={16} aria-hidden="true" />
          {!narrow && <span>{t("words.addMemory")}</span>}
        </Pill>
      </div>

      <div className="kin-mr-grid">
        <div className="kin-mr-main kf-enter flex min-w-0 flex-col gap-4">
          {card ? <SplitCard bot={bot} split={split} narrow={narrow} /> : !narrow && <TwoHero bot={bot} />}
          {stale && (
            <StateCard
              icon={CloudOffIcon}
              tone="warn"
              title={t("memTwo.offline")}
              actions={<Pill onClick={() => void refresh()}>{t("words.tryAgain")}</Pill>}
            >
              {t("memTwo.offline.body")}
            </StateCard>
          )}
          {onItsWay && (
            <StateCard
              icon={LoaderIcon}
              title={t(split.phase === "joining" ? "memTwo.joining" : "memTwo.working", { name })}
              bar
            >
              {t(split.phase === "joining" ? "memTwo.joining.body" : "memTwo.working.body")}
            </StateCard>
          )}
          {split.phase === "failed" && (
            <StateCard
              icon={CircleAlertIcon}
              tone="danger"
              title={t(split.joining ? "memTwo.stuckJoining" : "memTwo.stuck", { name })}
              actions={
                <Pill variant="tonal" loading={working} onClick={() => void told("again")}>
                  {t("words.tryAgain")}
                </Pill>
              }
            >
              {t(split.joining ? "memTwo.stuckJoining.body" : "memTwo.stuck.body")}
            </StateCard>
          )}
          {ready && split.alone && (
            <StateCard
              icon={UserRoundIcon}
              title={t("memTwo.alone", { name })}
              actions={
                <>
                  <Pill variant="tonal" loading={working} onClick={() => void told("join")}>
                    {t("memTwo.alone.join")}
                  </Pill>
                  <Pill variant="soft" disabled={working} onClick={() => void told("keep")}>
                    {t("memTwo.alone.keep")}
                  </Pill>
                </>
              }
            >
              {t("memTwo.alone.body")}
            </StateCard>
          )}
          <Slot open={notice !== null}>
            {notice && (
              <Said
                notice={notice}
                stale={stale}
                name={name}
                onClose={() => setNotice(null)}
                onAgain={(again) => void move(again.entries, again.to, { again: again.kind === "unknown" })}
                onUndo={(did) => void move(did.entries, did.to === "common" ? "mine" : "common", { undo: true })}
              />
            )}
          </Slot>
          {ready && pending.length === 1 && pending[0]!.source.kind === "outside" && (
            <KeepCard
              name={name}
              entry={pending[0]!}
              busy={busy.has(pending[0]!.id)}
              leaving={false}
              onKeep={() => void answer(pending[0]!, "keep")}
              onDecline={() => void answer(pending[0]!, "decline")}
            />
          )}
          {ready && pending.length > 0 && !(pending.length === 1 && pending[0]!.source.kind === "outside") && (
            <WaitingList
              entries={pending}
              busy={busy}
              onKeep={(entry) => void answer(entry, "keep")}
              onDecline={(entry) => void answer(entry, "decline")}
            />
          )}

          {card && mine.length > 0 && (
            <section aria-label={t("memTwo.split.question")}>
              <div className="mb-3 flex items-end gap-3">
                <div className="min-w-0 flex-1">
                  <h3 className="mem2-head !mb-0">{t("memTwo.split.question")}</h3>
                  <p className="mem2-quiet">{t("memTwo.split.hint")}</p>
                </div>
                <Pill
                  variant="tonal"
                  onClick={() =>
                    setMarked(chosen.length === mine.length ? new Set() : new Set(mine.map((entry) => entry.id)))
                  }
                >
                  <ListChecksIcon size={15} aria-hidden="true" />{" "}
                  {t(chosen.length === mine.length ? "memTwo.split.unmarkAll" : "memTwo.split.markAll")}
                </Pill>
              </div>
              <div className="mem2-marks kf-card">
                <ul>
                  {mine.slice(0, FIRST_MARKED + older).map((entry) => (
                    <MarkRow
                      key={entry.id}
                      entry={entry}
                      room={roomOf(entry)}
                      checked={marked.has(entry.id)}
                      onChange={(on) => mark(entry.id, on)}
                    />
                  ))}
                </ul>
                <More
                  left={mine.length - FIRST_MARKED - older}

                  onMore={() => setOlder(older + 20)}
                />
              </div>
            </section>
          )}
          {card && (
            <MarkedBar
              count={chosen.length}
              total={mine.length}
              to="common"
              readers={split.readers}
              busy={working}
              leave={t("memTwo.split.leaveAll")}
              onLeave={() => (done(), void told("seen"))}
              onMove={() => void moveMarked()}
            />
          )}

          {ready && !card && (
            <>
              <div className="flex items-center gap-3">
                <Segmented<SideFilter>
                  className="mem2-seg"
                  label={t("memTwo.filter")}
                  value={filter}
                  onChange={(next) => {
                    setFilter(next);
                    setOlder(0);
                    setMarked(new Set());
                  }}
                  items={[
                    { id: "all", label: t("memTwo.all"), count: active.length },
                    { id: "mine", label: t("memTwo.mine"), count: count("mine"), icon: <LockIcon size={14} /> },
                    { id: "common", label: t("memTwo.common"), count: count("common"), icon: <UsersIcon size={15} /> },
                  ]}
                />
                {!narrow && active.length > 0 && (
                  <Pill
                    variant="ghost"
                    className="ml-auto"
                    disabled={stale}
                    aria-pressed={selecting}
                    onClick={() => (selecting ? done() : setSelecting(true))}
                  >
                    <ListChecksIcon size={16} aria-hidden="true" />{" "}
                    {t(selecting ? "memTwo.stopSelecting" : "memTwo.select")}
                  </Pill>
                )}
              </div>
              {narrow && <ReadersLine name={name} readers={split.readers} />}
              {shown.length === 0 ? (
                <Nothing
                  name={name}
                  filter={filter}
                  query={searching ? query.trim() : ""}
                  there={onOtherSide(found, filter)}
                  onSee={() => setFilter(filter === "mine" ? "common" : "mine")}
                  onAdd={() => setAdding(true)}
                  onChoose={() => {
                    setFilter("mine");
                    setSelecting(true);
                  }}
                  onClear={() => setQuery("")}
                />
              ) : selecting ? (
                <div className="mem2-marks kf-card">
                  <ul>
                    {markable.slice(0, FIRST + older).map((entry) => (
                      <MarkRow
                        key={entry.id}
                        entry={entry}
                        room={roomOf(entry)}
                        checked={marked.has(entry.id)}
                        onChange={(on) => mark(entry.id, on)}
                        side
                      />
                    ))}
                  </ul>
                  <More
                    left={markable.length - FIRST - older}

                    onMore={() => setOlder(older + 20)}
                  />
                </div>
              ) : (
                <Days entries={shown.slice(0, FIRST + older)}>
                  {(entry) => (
                    <MemoryRow
                      key={entry.id}
                      entry={entry}
                      room={roomOf(entry)}
                      name={name}
                      narrow={narrow}
                      frozen={stale}
                      ops={ops}
                    />
                  )}
                </Days>
              )}
              {!selecting && <More left={shown.length - FIRST - older} older onMore={() => setOlder(older + 20)} />}
              {selecting && (
                <MarkedBar
                  count={chosen.length}
                  total={markable.length}
                  to={to}
                  readers={split.readers}
                  busy={working}
                  leave={t("words.cancel")}
                  onLeave={done}
                  onMove={() => (to === "mine" ? setMoving({ entries: chosen, to }) : void moveMarked())}
                />
              )}
            </>
          )}
        </div>

        <aside className="kin-mr-side flex min-w-0 flex-col gap-4" aria-label={t("memTwo.where")}>
          {!narrow && <ReadersCard name={name} readers={split.readers} />}
          {!(narrow && card) && <WhereCard name={name} onSettings={() => setSheet(true)} />}
        </aside>
      </div>

      {adding && (
        <AddDialog
          bot={bot}
          onClose={() => setAdding(false)}
          onAdded={(entry) => {
            setAdding(false);
            patch((current) => withEntry(current, entry));
            void refresh();
          }}
        />
      )}
      {moving && (
        <MoveDialog
          bot={bot}
          entries={moving.entries}
          to={moving.to}
          readers={split.readers}
          onClose={() => setMoving(null)}
          onMove={async () => {
            await move(moving.entries, moving.to);
            setMoving(null);
            done();
          }}
        />
      )}
      {sheet && (
        <MemorySettingsSheet
          name={name}
          settings={review.settings}
          onChange={async (change) => {
            const settings = await memoryReviewApi.settings(slug, change);
            patch((current) => ({ ...current, settings }));
          }}
          onClose={() => setSheet(false)}
        />
      )}
    </div>
  );
}

/** The list under its days: a memory that comes, goes or changes sides moves there. */
function Days({ entries, children }: { entries: MemoryEntry[]; children: (entry: MemoryEntry) => React.ReactNode }) {
  const days: { day: string; items: MemoryEntry[] }[] = [];
  for (const entry of entries) {
    const day = dayLabel(new Date(entry.createdAt));
    if (days.at(-1)?.day === day) days.at(-1)!.items.push(entry);
    else days.push({ day, items: [entry] });
  }
  return days.map(({ day, items }) => (
    <section key={day} aria-label={day}>
      <h3 className="mem2-day">
        {day}
        <span aria-hidden="true" />
      </h3>
      <Rows>{items.map(children)}</Rows>
    </section>
  ));
}
function Rows({ children }: { children: React.ReactNode }) {
  const list = useListMotion<HTMLUListElement>();
  return (
    <ul ref={list} className="mem2-rows">
      {children}
    </ul>
  );
}

function More({ left, older = false, onMore }: { left: number; older?: boolean; onMore: () => void }) {
  if (left <= 0) return null;
  return (
    <button type="button" className="mem2-older" onClick={onMore}>
      {older ? t("memTwo.older", { count: left }) : t("memTwo.more", { count: left })}{" "}
      <ChevronDownIcon size={15} aria-hidden="true" />
    </button>
  );
}

/** What came of a change of sides. */
function Said({
  notice,
  stale,
  name,
  onClose,
  onUndo,
  onAgain,
}: {
  notice: Notice;
  /** Kinbot doesn't answer: the card above says so and has the button to try again. */
  stale: boolean;
  name: string;
  onClose: () => void;
  onUndo: (notice: Extract<Notice, { kind: "did" }>) => void;
  onAgain: (notice: Extract<Notice, { kind: "failed" | "unknown" }>) => void;
}) {
  if (notice.kind === "already")
    return (
      <StateCard
        icon={RefreshCwIcon}
        title={t(notice.to === "common" ? "memTwo.already.common" : "memTwo.already.mine", {
          time: fmt.date(new Date(notice.at), "time"),
        })}
        actions={
          <Pill variant="tonal" onClick={onClose}>
            {t("words.gotIt")}
          </Pill>
        }
      >
        {t("memTwo.already.body")}
      </StateCard>
    );
  if (notice.kind === "failed" || notice.kind === "unknown")
    return (
      <StateCard
        icon={CircleAlertIcon}
        tone="danger"
        title={t(
          notice.kind === "unknown"
            ? "memTwo.failed.unknown"
            : notice.to === "common"
              ? "memTwo.failed.common"
              : "memTwo.failed.mine",
        )}
        actions={
          notice.kind === "unknown" && stale ? undefined : (
            <Pill variant="tonal" onClick={() => onAgain(notice)}>
              {t("words.tryAgain")}
            </Pill>
          )
        }
      >
        {t(
          notice.kind === "unknown"
            ? "memTwo.failed.unknown.body"
            : notice.to === "common"
              ? "memTwo.failed.common.body"
              : "memTwo.failed.mine.body",
          { quote: notice.entries.length === 1 ? quoted(notice.entries[0]!.text) : "" },
        ).trim()}
      </StateCard>
    );
  const { entries, to } = notice;
  const quote = entries.length === 1 ? quoted(entries[0]!.text) : "";
  return (
    <StateCard
      icon={CircleCheckIcon}
      tone="success"
      title={t(to === "common" ? "memTwo.did.common" : "memTwo.did.mine", { count: entries.length })}
      actions={
        <Pill variant="tonal" onClick={() => onUndo(notice)}>
          {t("words.undo")}
        </Pill>
      }
    >
      {t(to === "common" ? "memTwo.did.common.body" : "memTwo.did.mine.body", { quote, name }).trim()}
    </StateCard>
  );
}

function Nothing({
  name,
  filter,
  query,
  there,
  onSee,
  onAdd,
  onChoose,
  onClear,
}: {
  name: string;
  filter: SideFilter;
  query: string;
  /** What a search finds on the other side. */
  there: number;
  onSee: () => void;
  onAdd: () => void;
  onChoose: () => void;
  onClear: () => void;
}) {
  if (query) {
    const other: MemorySide = filter === "mine" ? "common" : "mine";
    return (
      <StateCard
        icon={SearchXIcon}
        title={t(
          filter === "all" ? "memView.nothingAbout" : filter === "mine" ? "memTwo.none.mine" : "memTwo.none.common",
          { query },
        )}
        actions={
          there > 0 ? (
            <Pill variant="tonal" onClick={onSee}>
              {t("memTwo.none.see", { side: other })}
            </Pill>
          ) : (
            <Pill variant="tonal" onClick={onClear}>
              {t("words.clearSearch")}
            </Pill>
          )
        }
      >
        {there > 0 ? t("memTwo.none.there", { side: other, count: there }) : t("memView.tryOther", { name })}
      </StateCard>
    );
  }
  if (filter === "common")
    return (
      <StateCard
        icon={UsersIcon}
        title={t("memTwo.empty.common")}
        actions={
          <Pill variant="tonal" onClick={onChoose}>
            {t("memTwo.empty.choose")}
          </Pill>
        }
      >
        {t("memTwo.empty.common.body", { name })}
      </StateCard>
    );
  return (
    <StateCard
      icon={filter === "mine" ? LockIcon : BrainIcon}
      title={filter === "mine" ? t("memTwo.empty.mine") : t("memView.nothingYet", { name })}
      actions={
        <Pill variant="tonal" onClick={onAdd}>
          {t("words.addMemory")}
        </Pill>
      }
    >
      {t("memTwo.empty.mine.body", { name })}
    </StateCard>
  );
}
