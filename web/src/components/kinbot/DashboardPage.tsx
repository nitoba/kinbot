// (#307; board "43 · Painel de cartões") The dashboard: the cards bots drew in chats and keep up to date, in tabs. A small card
// takes a third of the row, a wide one half; on a phone it is one column and the tabs slide sideways. "Edit" lets the cards be
// dragged (or moved with the arrow keys), sized and unpinned, and the tabs renamed, moved and removed. Unpinning shows Undo.
import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent } from "react";
import {
  ArrowLeftIcon,
  ArrowRightIcon,
  LayoutGridIcon,
  MessageSquareIcon,
  PencilIcon,
  PinOffIcon,
  PlusIcon,
  TrashIcon,
} from "../../icons";
import { fmt, t } from "../../lib/i18n";
import {
  addTab,
  loadDashboard,
  orderCards,
  orderTabs,
  removeTab,
  renameTab,
  restoreCard,
  tabCards,
  unpinCard,
  useDashboard,
  type DashboardCard,
  type DashboardTab,
} from "../../lib/kinbot/dashboard";
import { openAllChats, toast, useApp } from "../../store";
import { DASHBOARD_LIMITS } from "../../../../shared/dashboard.mts";
import type { UiSpec } from "../../../../shared/ui-spec.mts";
import { Pill } from "../ui";
import { CardBones, DashboardCardView } from "./DashboardCard";
import { PageBar } from "./PageBar";
import { Scene, useSceneBots } from "./Scene";
import { Segmented } from "./Segmented";
import { SheetUndo } from "./SheetUndo";
import { Bone, ErrorNote, Loading, useListMotion, useRemembered } from "./finish";
import { UiShowSlot } from "./UiCardSlot";

const TAB_KEY = "kinbot.dashboard.tab";
const remembered = () => {
  try {
    return localStorage.getItem(TAB_KEY);
  } catch {
    return null;
  }
};
const remember = (id: string) => {
  try {
    localStorage.setItem(TAB_KEY, id);
  } catch {
    /* a device that keeps nothing opens on the first tab next time */
  }
};
const failed = (error: unknown) => toast((error as Error | null)?.message || t("dash.failed"));

export function DashboardPage({ narrow, onBack }: { narrow: boolean; onBack: () => void }) {
  const tabs = useDashboard((state) => state.tabs);
  const cards = useDashboard((state) => state.cards);
  const loaded = useDashboard((state) => state.loaded);
  const loadFailed = useDashboard((state) => state.failed);
  const focus = useApp((state) => state.dashboardTab);
  const [chosen, setChosen] = useState<string | null>(remembered);
  const [editing, setEditing] = useState(false);
  const [undo, setUndo] = useState<DashboardCard | null>(null);
  // Home's strip may have sent the person to one tab: it wins until a tab is chosen here.
  const current = tabs.find((tab) => tab.id === (focus ?? chosen)) ?? tabs[0] ?? null;
  const count = useRemembered("dashboard.cards", loaded ? tabCards(cards, current?.id ?? null).length : undefined, 3);

  useEffect(() => {
    if (!loaded && !loadFailed) void loadDashboard();
  }, [loaded, loadFailed]);
  const choose = (id: string) => {
    setChosen(id);
    remember(id);
    if (focus) useApp.setState({ dashboardTab: null });
  };

  const unpin = (card: DashboardCard) => {
    setUndo(card);
    void unpinCard(card.id).catch((error) => {
      setUndo(null);
      failed(error);
    });
  };

  const empty = loaded && cards.length === 0;
  return (
    <section className="dash-page flex min-h-0 min-w-0 flex-1 flex-col" aria-label={t("dash.title")}>
      <PageBar
        icon={LayoutGridIcon}
        title={t("dash.title")}
        sub={t("dash.subtitle")}
        narrow={narrow}
        onBack={onBack}
        className="dash-bar"
      >
        {!empty && loaded && (
          <Pill variant="soft" aria-pressed={editing} onClick={() => setEditing((on) => !on)}>
            {!editing && <PencilIcon size={14} aria-hidden="true" />}
            {editing ? t("dash.done") : t("dash.edit")}
          </Pill>
        )}
      </PageBar>
      <div className="dash-scroll kf-enter" data-narrow={narrow ? "" : undefined}>
        <Loading loading={!loaded && !loadFailed} label={t("dash.loading")} skeleton={<PageBones count={count} />}>
          {loadFailed && !loaded ? (
            <div className="dash-error">
              <ErrorNote title={t("dash.loadFailed")} onRetry={() => void loadDashboard()} retry={t("dash.retry")} />
            </div>
          ) : (
            <>
              <TabBar tabs={tabs} current={current} cards={cards} editing={editing} onChoose={choose} />
              {empty ? (
                <EmptyDashboard />
              ) : narrow ? (
                <PhonePages
                  tabs={tabs}
                  current={current}
                  cards={cards}
                  onChoose={choose}
                  onUnpin={unpin}
                  editing={editing}
                />
              ) : (
                // Its own grid per tab: another tab's cards are not "leaving" this one (useListMotion would fade them out).
                current && (
                  <TabGrid key={current.id} tab={current} tabs={tabs} cards={cards} editing={editing} onUnpin={unpin} />
                )
              )}
            </>
          )}
        </Loading>
      </div>
      <p id="dash-drag-hint" hidden>
        {t("dash.dragHint")}
      </p>
      <div className="dash-undo-slot" role="status">
        {undo && (
          <SheetUndo
            key={undo.id}
            message={t("dash.unpinned", { title: undo.title })}
            icon={<PinOffIcon size={16} aria-hidden="true" className="shrink-0" />}
            onUndo={() => {
              const card = undo;
              setUndo(null);
              void restoreCard(card.id).catch(failed);
            }}
            onExpire={() => setUndo(null)}
          />
        )}
      </div>
    </section>
  );
}

/** The page's shapes: the tabs, then cards the size of the ones that come. */
function PageBones({ count }: { count: number }) {
  return (
    <div className="dash-bones-page" aria-hidden="true">
      <div className="dash-tabs-row">
        <Bone width={210} height={36} radius={11} />
        <Bone width={74} height={36} radius={11} />
      </div>
      <div className="dash-grid">
        {Array.from({ length: Math.max(1, Math.min(count, 6)) }, (_, index) => (
          <div key={index} className="dash-card kf-card" data-size={index < 2 ? "wide" : "small"}>
            <div className="dash-card-head">
              <Bone width={24} height={24} radius={24} />
              <Bone width={120} height={10} />
            </div>
            <div className="dash-card-body">
              <CardBones />
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

function TabBar({
  tabs,
  current,
  cards,
  editing,
  onChoose,
}: {
  tabs: readonly DashboardTab[];
  current: DashboardTab | null;
  cards: readonly DashboardCard[];
  editing: boolean;
  onChoose: (id: string) => void;
}) {
  const [adding, setAdding] = useState(false);
  const [renaming, setRenaming] = useState(false);
  if (!tabs.length) return null;
  const index = current ? tabs.indexOf(current) : -1;
  const move = (step: number) => {
    if (!current) return;
    const ids = tabs.map((tab) => tab.id);
    const [moved] = ids.splice(index, 1);
    ids.splice(index + step, 0, moved!);
    void orderTabs(ids).catch(failed);
  };
  return (
    <div className="dash-tabs-row">
      {renaming && current ? (
        <TabName
          initial={current.name}
          label={t("dash.renameTab", { name: current.name })}
          onDone={(name) => {
            setRenaming(false);
            if (name && name !== current.name) void renameTab(current.id, name).catch(failed);
          }}
        />
      ) : (
        <Segmented
          label={t("dash.tabs")}
          items={tabs.map((tab) => ({ id: tab.id, label: tab.name }))}
          value={current?.id ?? tabs[0]!.id}
          onChange={onChoose}
          className="dash-tabs"
        />
      )}
      {editing && current && !renaming ? (
        <div className="dash-tab-tools" role="group" aria-label={current.name}>
          <button
            type="button"
            className="kf-icon-btn"
            aria-label={t("dash.renameTab", { name: current.name })}
            onClick={() => setRenaming(true)}
          >
            <PencilIcon size={14} aria-hidden="true" />
          </button>
          <button
            type="button"
            className="kf-icon-btn"
            disabled={index <= 0}
            aria-label={`${current.name} ←`}
            onClick={() => move(-1)}
          >
            <ArrowLeftIcon size={14} aria-hidden="true" />
          </button>
          <button
            type="button"
            className="kf-icon-btn"
            disabled={index >= tabs.length - 1}
            aria-label={`${current.name} →`}
            onClick={() => move(1)}
          >
            <ArrowRightIcon size={14} aria-hidden="true" />
          </button>
          <button
            type="button"
            className="kf-icon-btn"
            data-danger=""
            disabled={tabs.length < 2 || cards.some((card) => card.tabId === current.id)}
            title={cards.some((card) => card.tabId === current.id) ? t("dash.tabNotEmpty") : undefined}
            aria-label={t("dash.removeTab", { name: current.name })}
            onClick={() => void removeTab(current.id).catch(failed)}
          >
            <TrashIcon size={14} aria-hidden="true" />
          </button>
        </div>
      ) : null}
      {adding ? (
        <TabName
          initial=""
          label={t("dash.addTabLabel")}
          onDone={(name) => {
            setAdding(false);
            if (name)
              void addTab(name)
                .then(({ tab }) => onChoose(tab.id))
                .catch(failed);
          }}
        />
      ) : (
        tabs.length < DASHBOARD_LIMITS.tabs &&
        !renaming && (
          <Pill
            variant="soft"
            className="dash-add-tab"
            aria-label={t("dash.addTabLabel")}
            onClick={() => setAdding(true)}
          >
            <PlusIcon size={14} aria-hidden="true" />
            {t("dash.addTab")}
          </Pill>
        )
      )}
    </div>
  );
}

/** A tab's name being typed: Enter keeps it, Escape (or leaving it empty) lets it go. */
function TabName({ initial, label, onDone }: { initial: string; label: string; onDone: (name: string) => void }) {
  const [name, setName] = useState(initial);
  const done = useRef(false);
  const finish = (value: string) => {
    if (done.current) return;
    done.current = true;
    onDone(value.trim());
  };
  return (
    <input
      // oxlint-disable-next-line jsx-a11y/no-autofocus -- it opens because the person asked to type a name
      autoFocus
      className="dash-tab-input settings-input"
      aria-label={label}
      placeholder={t("dash.tabPlaceholder")}
      maxLength={DASHBOARD_LIMITS.tabName}
      value={name}
      onChange={(event) => setName(event.target.value)}
      onKeyDown={(event) => {
        if (event.key === "Enter") finish(name);
        if (event.key === "Escape") finish("");
      }}
      onBlur={() => finish(name)}
    />
  );
}

type Drag = { id: string; pointer: number; dx: number; dy: number; order: string[] };

/** One tab's cards, in order. In edit mode a card's grip drags it; the arrow keys on the grip move it one place. */
function TabGrid({
  tab,
  tabs,
  cards,
  editing,
  onUnpin,
}: {
  tab: DashboardTab;
  tabs: readonly DashboardTab[];
  cards: readonly DashboardCard[];
  editing: boolean;
  onUnpin: (card: DashboardCard) => void;
}) {
  const own = useMemo(() => tabCards([...cards], tab.id), [cards, tab.id]);
  const grid = useListMotion<HTMLDivElement>();
  const [drag, setDrag] = useState<Drag | null>(null);
  const [said, setSaid] = useState("");
  const dragRef = useRef<Drag | null>(null);
  const follow = (next: Drag | null) => {
    dragRef.current = next;
    setDrag(next);
  };
  const shown = drag ? drag.order.flatMap((id) => own.find((card) => card.id === id) ?? []) : own;

  // The dragged card follows the pointer from wherever the layout has put it now.
  useEffect(() => {
    if (!drag) return;
    const element = grid.current?.querySelector<HTMLElement>(`[data-key="${drag.id}"]`);
    if (element) element.style.transform = `translate(${drag.dx}px, ${drag.dy}px) rotate(-1.2deg)`;
  });

  const grip = (event: PointerEvent<HTMLButtonElement>, card: DashboardCard) => {
    if (event.button !== 0) return;
    event.preventDefault();
    const element = event.currentTarget.closest<HTMLElement>(".dash-card");
    if (!element) return;
    const box = element.getBoundingClientRect();
    const origin = { x: event.clientX - box.left, y: event.clientY - box.top };
    const start = own.map((entry) => entry.id);
    follow({ id: card.id, pointer: event.pointerId, dx: 0, dy: 0, order: start });
    const move = (e: globalThis.PointerEvent) => {
      const now = dragRef.current;
      if (!now || e.pointerId !== now.pointer) return;
      const self = grid.current?.querySelector<HTMLElement>(`[data-key="${now.id}"]`);
      if (!self) return;
      const transform = self.style.transform;
      self.style.transform = "";
      const at = self.getBoundingClientRect();
      self.style.transform = transform;
      let order = now.order;
      const over = document
        .elementsFromPoint(e.clientX, e.clientY)
        .map((node) => node.closest<HTMLElement>(".dash-card[data-key]"))
        .find((node) => node && node !== self && grid.current?.contains(node));
      if (over) {
        const target = over.dataset.key!;
        order = now.order.filter((id) => id !== now.id);
        const index = order.indexOf(target);
        const before = now.order.indexOf(now.id) > now.order.indexOf(target);
        order.splice(before ? index : index + 1, 0, now.id);
      }
      follow({ ...now, order, dx: e.clientX - origin.x - at.left, dy: e.clientY - origin.y - at.top });
    };
    const up = (e: globalThis.PointerEvent) => {
      if (e.pointerId !== dragRef.current?.pointer) return;
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", up);
      const finished = dragRef.current;
      const self = grid.current?.querySelector<HTMLElement>(`[data-key="${finished.id}"]`);
      if (self) self.style.transform = "";
      follow(null);
      if (finished.order.join() !== start.join()) void orderCards(tab.id, finished.order).catch(failed);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", up);
  };

  const gripKey = (event: KeyboardEvent<HTMLButtonElement>, card: DashboardCard) => {
    const step = { ArrowLeft: -1, ArrowUp: -1, ArrowRight: 1, ArrowDown: 1 }[event.key];
    if (!step) return;
    event.preventDefault();
    const ids = own.map((entry) => entry.id);
    const from = ids.indexOf(card.id);
    const to = from + step;
    if (to < 0 || to >= ids.length) return;
    ids.splice(from, 1);
    ids.splice(to, 0, card.id);
    void orderCards(tab.id, ids).catch(failed);
    setSaid(t("dash.movedTo", { title: card.title, n: to + 1, count: ids.length }));
    // The card moved in the page: its grip keeps the focus.
    requestAnimationFrame(() =>
      grid.current?.querySelector<HTMLElement>(`[data-key="${card.id}"] .dash-grip`)?.focus({ preventScroll: true }),
    );
  };

  if (!own.length) return <EmptyTab />;
  return (
    <>
      <div
        ref={grid}
        className="dash-grid"
        data-editing={editing ? "" : undefined}
        data-dragging={drag ? "" : undefined}
      >
        {shown.map((card) => (
          <DashboardCardView
            key={card.id}
            card={card}
            tabs={tabs}
            editing={editing}
            dragging={drag?.id === card.id}
            onUnpin={onUnpin}
            onGrip={grip}
            onGripKey={gripKey}
          />
        ))}
      </div>
      <p className="sr-only" aria-live="polite">
        {said}
      </p>
    </>
  );
}

/** A phone: one column per tab, side by side; a swipe goes to the next tab and the tabs follow. */
function PhonePages({
  tabs,
  current,
  cards,
  editing,
  onChoose,
  onUnpin,
}: {
  tabs: readonly DashboardTab[];
  current: DashboardTab | null;
  cards: readonly DashboardCard[];
  editing: boolean;
  onChoose: (id: string) => void;
  onUnpin: (card: DashboardCard) => void;
}) {
  const strip = useRef<HTMLDivElement>(null);
  const index = current ? tabs.indexOf(current) : 0;
  // The tab chosen above scrolls its page into view; a swipe chooses the tab.
  useEffect(() => {
    const box = strip.current;
    if (!box) return;
    const left = index * box.clientWidth;
    if (Math.abs(box.scrollLeft - left) > 4) box.scrollTo({ left, behavior: "smooth" });
  }, [index]);
  const settle = useRef<number | undefined>(undefined);
  return (
    <div
      ref={strip}
      className="dash-pages"
      onScroll={() => {
        window.clearTimeout(settle.current);
        settle.current = window.setTimeout(() => {
          const box = strip.current;
          if (!box) return;
          const at = Math.round(box.scrollLeft / Math.max(1, box.clientWidth));
          const tab = tabs[at];
          if (tab && tab.id !== current?.id) onChoose(tab.id);
        }, 90);
      }}
    >
      {tabs.map((tab) => (
        <div key={tab.id} className="dash-phone-page" aria-hidden={tab.id !== current?.id || undefined}>
          <TabGrid tab={tab} tabs={tabs} cards={cards} editing={editing} onUnpin={onUnpin} />
        </div>
      ))}
    </div>
  );
}

function EmptyTab() {
  return (
    <div className="dash-empty-tab kf-card">
      <p className="dash-empty-title">{t("dash.emptyTab.title")}</p>
      <p className="dash-empty-text">{t("dash.emptyTab.body")}</p>
    </div>
  );
}

/** What a pinned card looks like, for "See an example": not saved anywhere. */
function exampleSpec(): UiSpec {
  return {
    root: "c",
    elements: {
      c: { type: "Card", props: { title: t("dash.empty.exampleTitle") }, children: ["s"] },
      s: {
        type: "Stat",
        props: {
          prefix: "R$",
          value: fmt.number(3184),
          delta: "−R$ 412",
          tone: "good",
          trend: [2410, 2620, 2580, 2890, 2760, 3010, 2940, 3184],
        },
      },
    },
  };
}

/** Nothing pinned: the bots on their hill, what pinning is, and the way to a chat. */
function EmptyDashboard() {
  const bots = useSceneBots();
  const [example, setExample] = useState(false);
  const spec = useMemo(() => exampleSpec(), []);
  const first = bots[0];
  return (
    <div className="dash-empty kf-card" data-glow="">
      <div className="dash-empty-words" role="status">
        <h2 className="dash-empty-title">{t("dash.empty.title")}</h2>
        <p className="dash-empty-text">{t("dash.empty.body")}</p>
        <div className="dash-empty-actions">
          <Pill variant="primary" onClick={() => openAllChats()}>
            <MessageSquareIcon size={15} aria-hidden="true" />
            {t("dash.empty.chats")}
          </Pill>
          <Pill variant="soft" aria-expanded={example} onClick={() => setExample((on) => !on)}>
            {t("dash.empty.example")}
          </Pill>
        </div>
      </div>
      {example && first ? (
        <div className="dash-example kf-enter">
          <article
            className="dash-card kf-card"
            data-glow=""
            data-size="small"
            aria-label={t("dash.empty.exampleTitle")}
          >
            <header className="dash-card-head">
              <h3 className="dash-card-title">{t("dash.empty.exampleTitle")}</h3>
            </header>
            <div className="dash-card-body">
              <UiShowSlot spec={spec} fallback={<CardBones />} />
            </div>
          </article>
        </div>
      ) : (
        <div className="dash-empty-scene">
          <Scene bots={bots.slice(0, 1)} mood="idle" size="card" />
        </div>
      )}
    </div>
  );
}
