// A helper's panel (issue #220 part 2; board "37 · Helpers · Panel"): what the bot asked it, the steps in plain words, the text it is
// writing, its result and its files, beside the chat (a sheet from the bottom on a phone), with Stop, the previous and the next helper
// of its team. It watches only the helper it shows (`useHelperDetail`) and lets go the moment it closes or moves to another. Every
// word a helper wrote is plain text outside any sealed card; the one sealed card is the approval request, and its reason sits above it.
import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { botTokens } from "../../lib/kinbot/botTokens";
import { ChevronLeftIcon, ChevronRightIcon, ClockIcon, CoinsIcon, CpuIcon, XIcon } from "../../icons";
import { fmt, t } from "../../lib/i18n";
import { registerBackGuard } from "../../lib/backGuard";
import { buildEntries, type Entry } from "../../lib/transcript";
import { requestStatus } from "../../lib/runtimeRequests";
import { helperElapsed } from "../../lib/kinbot/helpers";
import { elapsed } from "../../lib/kinbot/workLog";
import { useKeepFocus } from "../../lib/kinbot/useKeepFocus";
import { useClock } from "../../lib/kinbot/helperClock";
import {
  closeHelperPanel,
  helperPanelTrigger,
  neighbours,
  showHelper,
  type HelperPanelOpen,
} from "../../lib/kinbot/helperPanel";
import {
  answerOf,
  askedOf,
  filesOf,
  modelLabel,
  noticeOf,
  nextTab,
  pendingAsk,
  stepsOf,
  TABS,
  writingNow,
  type PanelTab,
} from "../../lib/kinbot/helperPanelModel";
import { openHelperThread } from "../../lib/kinbot/helperOpen";
import { useArmed } from "../../lib/kinbot/useArmed";
import { useHelperDetail } from "../../lib/kinbot/useHelperDetail";
import { useHelperViews, type HelperView } from "../../lib/kinbot/useHelperViews";
import { trapTarget } from "../../lib/kinbot/sheetGestures";
import type { Bot, TurnItem } from "../../lib/types";
import { useApp } from "../../store";
import { ApprovalSlot } from "./approvalKeys";
import { SecretsCanShow } from "./SecretMark";
import { HelperFace } from "./HelperFace";
import { statusText } from "./HelperCard";
import { useAwake } from "./helperMotion";
import { AskedBlock, NoticeStrip, StepsList, WaitsBlock, WritingBlock } from "./HelperPanelWork";
import { FilesTab, ListSegments, ListTab, listTally, PanelFoot, ResultTab } from "./HelperPanelTabs";

/** As long as Stop's confirm (HelperTeamParts): approving waits no less than stopping. */
const APPROVAL_ARM_MS = 500;

const TAB_KEY = { work: "panel.tab.work", result: "panel.tab.result", files: "panel.tab.files" } as const;

/** The elapsed time of the helper, ticking only while it goes: a finished helper reads the time once. */
function PanelTime({ view }: { view: HelperView }) {
  const live = !view.state.terminal && view.record.startedAt !== null;
  const now = useClock(live);
  const ms = helperElapsed(view.record, view.state.terminal, now);
  return ms === null ? null : <time className="kin-hp-roll">{elapsed(ms)}</time>;
}

function Chips({ view }: { view: HelperView }) {
  const providers = useApp((s) => s.providers);
  const model = modelLabel(view.record.model, providers);
  const tokens = view.record.tokens;
  const shown = tokens === null ? null : fmt.number(tokens, { notation: "compact", maximumFractionDigits: 1 });
  const hasTime = view.record.startedAt !== null;
  if (!model && !hasTime && shown === null) return null;
  return (
    <ul className="kin-hp-chips">
      {model ? (
        <li aria-label={t("panel.chip.model", { model })}>
          <CpuIcon size={13} aria-hidden="true" />
          <span>{model}</span>
        </li>
      ) : null}
      {hasTime ? (
        <li>
          <ClockIcon size={13} aria-hidden="true" />
          <PanelTime view={view} />
        </li>
      ) : null}
      {shown !== null ? (
        <li aria-label={t("panel.chip.tokensLabel", { tokens: shown })}>
          <CoinsIcon size={13} aria-hidden="true" />
          <span key={shown} className="kin-hp-roll">
            {t("panel.chip.tokens", { tokens: shown })}
          </span>
        </li>
      ) : null}
    </ul>
  );
}

function Tabs({ tab, onTab, files, id }: { tab: PanelTab; onTab: (tab: PanelTab) => void; files: number; id: string }) {
  const refs = useRef(new Map<PanelTab, HTMLButtonElement>());
  const onKey = (event: KeyboardEvent) => {
    const next = nextTab(tab, event.key);
    if (!next) return;
    event.preventDefault();
    onTab(next);
    refs.current.get(next)?.focus();
  };
  return (
    <div className="kin-hp-tabs" role="tablist" aria-label={t("panel.tabs")} onKeyDown={onKey}>
      {TABS.map((name) => (
        <button
          key={name}
          ref={(element) => {
            if (element) refs.current.set(name, element);
          }}
          type="button"
          role="tab"
          id={`${id}-tab-${name}`}
          aria-selected={tab === name}
          aria-controls={`${id}-panel`}
          tabIndex={tab === name ? 0 : -1}
          className="kin-hp-tab"
          onClick={() => onTab(name)}
        >
          {t(TAB_KEY[name])}
          {name === "files" && files > 0 ? <span className="kin-hp-count">{files}</span> : null}
        </button>
      ))}
    </div>
  );
}

const toneOf = (view: HelperView) =>
  view.gone
    ? "quiet"
    : view.state.kind === "needs-you"
      ? "warn"
      : view.state.kind === "failed"
        ? "danger"
        : view.state.kind === "stopped" || view.state.kind === "interrupted"
          ? "quiet"
          : view.state.kind === "done"
            ? "ok"
            : "live";

export function HelperPanel({
  open,
  bot,
  phone,
  leaving,
}: {
  open: HelperPanelOpen;
  bot: Bot;
  phone: boolean;
  leaving: boolean;
}) {
  const threadId = open.threadId;
  const root = useRef<HTMLElement>(null);
  const awake = useAwake(root);
  const items = useApp((s) => s.threadData[threadId]?.items);
  const members = useMemo(() => {
    const byId = new Map<string, TurnItem>();
    for (const item of Object.values(items ?? {}))
      if (item.type === "subagent") byId.set(String(item.subagentId ?? item.id), item);
    return open.ids.flatMap((id) => byId.get(id) ?? []);
  }, [items, open.ids]);
  const { views } = useHelperViews(members, threadId, bot);
  const list = open.id === null;
  const view = open.id ? views.find((candidate) => candidate.id === open.id) : undefined;
  const offline = useApp((s) => s.offline);
  const loading = useApp((s) => s.shellPending && !s.offline);
  const machines = useApp((s) => s.machines);
  const archived = useApp(
    (s) => s.bots[bot.slug]?.mainThreadId !== bot.mainThreadId || !!s.threads[threadId]?.archivedAt,
  );
  const detail = useHelperDetail(view, !leaving);
  const [tab, setTab] = useState<PanelTab>("work");
  const stamp = useId();

  const steps = useMemo(() => stepsOf(detail.items), [detail.items]);
  const files = useMemo(() => filesOf(steps), [steps]);
  const writing = useMemo(() => writingNow(detail.items), [detail.items]);
  const asked = view ? askedOf(view.record, detail.items) : "";
  const answer = useMemo(() => (view ? answerOf(view.record, detail.items) : ""), [view, detail.items]);
  const asking = useMemo(() => pendingAsk(detail.items), [detail.items]);
  const approvals = useMemo(() => {
    if (!view || view.state.kind !== "needs-you" || !view.childId || archived || offline) return [];
    const found = detail.items.filter((item) => item.type === "approval_request");
    return buildEntries(found, { bot, botsByThread: new Map(), tasks: [], requests: detail.requests }).filter(
      (entry): entry is Extract<Entry, { kind: "approval" }> =>
        entry.kind === "approval" && requestStatus(entry.item, entry.request) === "pending",
    );
  }, [view, detail.items, detail.requests, bot, archived, offline]);

  const notice = view
    ? noticeOf({
        archived,
        offline,
        gone: view.gone,
        machine: view.machine,
        seeable: view.seeable,
        kind: view.state.kind,
      })
    : null;
  // A request that appears, or that now asks for something else, is deaf for as long as Stop's confirm; the rows are for a moment when
  // something comes in above them.
  const approvalsArmed = useArmed(
    JSON.stringify([
      view?.id,
      tab,
      approvals.map(({ item }) => [item.id, item.requestId, item.requestKind, item.prompt]),
    ]),
    APPROVAL_ARM_MS,
  );
  // On a phone the answers to its request stay at the foot of the sheet, under the thumb.
  const [bar, setBar] = useState<HTMLElement | null>(null);
  const rowsArmed = useArmed(`${view?.id}|${approvals.length}|${notice}|${view?.state.kind}`);

  // ---- which way the face goes when the helper changes ----
  const at = view ? neighbours(open.ids, view.id).at : -1;
  const [seen, setSeen] = useState({ at, direction: 0 });
  if (at >= 0 && seen.at !== at) setSeen({ at, direction: at > seen.at ? 1 : -1 });
  const direction = seen.direction;

  // ---- keyboard, focus, and Back on a phone ----
  useEffect(() => {
    // Opened by the person (not brought back by a reload): the focus goes in, so the keyboard and a screen reader start here.
    // A phone's sheet always takes it: the chat under it is out of reach.
    if (phone || helperPanelTrigger()) root.current?.focus({ preventScroll: true });
  }, [phone]);
  useKeepFocus(root);
  useEffect(() => {
    if (!phone) return;
    return registerBackGuard(() => {
      closeHelperPanel();
      return true;
    });
  }, [phone]);
  useEffect(() => {
    if (!phone) return;
    // A sheet is modal: Escape closes it wherever the focus is, and Tab stays inside.
    const onKey = (event: globalThis.KeyboardEvent) => {
      if (root.current?.closest("[inert]")) return; // the sign-in is over the app
      // What opened over the sheet (the Always menu, its confirmation) has its own keys.
      const on = event.target instanceof Element ? event.target : null;
      if (
        on?.closest("[role=dialog], [role=alertdialog], [role=menu], [role=listbox]")?.contains(root.current) === false
      )
        return;
      if (event.key === "Escape" && !event.defaultPrevented) {
        event.preventDefault();
        closeHelperPanel();
      }
      if (event.key !== "Tab" || !root.current) return;
      const found = [
        ...root.current.querySelectorAll<HTMLElement>("button, a[href], [tabindex]:not([tabindex='-1'])"),
      ].filter((element) => !element.matches(":disabled, [inert], [inert] *") && element.getClientRects().length > 0);
      const target = trapTarget(found, document.activeElement as HTMLElement | null, event.shiftKey, root.current);
      if (target) {
        event.preventDefault();
        target.focus();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [phone]);
  const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    // Beside the chat Escape closes the panel only while the focus is in it: the composer's own Escape is not ours.
    if (!phone && event.key === "Escape" && !event.defaultPrevented) {
      event.stopPropagation();
      closeHelperPanel();
    }
  };

  // ---- the sheet's handle: a drag down closes it ----
  const drag = useRef<{ y: number; at: number } | null>(null);
  const onHandleDown = (event: React.PointerEvent) => {
    drag.current = { y: event.clientY, at: performance.now() };
    (event.target as Element).setPointerCapture?.(event.pointerId);
  };
  const onHandleUp = (event: React.PointerEvent) => {
    const start = drag.current;
    drag.current = null;
    if (!start) return;
    const dy = event.clientY - start.y;
    if (dy >= 72 || (dy >= 28 && dy / Math.max(1, performance.now() - start.at) >= 0.6)) closeHelperPanel();
  };

  const prev = view ? neighbours(open.ids, view.id) : { prev: null, next: null, at: -1 };
  const total = open.ids.length;
  const tone = view ? toneOf(view) : "live";
  const label = view ? t("panel.label", { name: view.name, bot: bot.name }) : t("panel.listLabel", { bot: bot.name });
  const showWriting = !!writing && !!view?.state.active;
  const status = !view
    ? ""
    : showWriting && view.state.kind === "working"
      ? t("panel.steps.writing")
      : statusText(view, bot.name);

  const header = (
    <header className="kin-hp-head">
      {phone ? (
        <span
          className="kin-hp-handle"
          aria-hidden="true"
          title={t("panel.handle")}
          onPointerDown={onHandleDown}
          onPointerUp={onHandleUp}
          onPointerCancel={() => (drag.current = null)}
        />
      ) : null}
      {view && total >= 10 ? (
        <button type="button" className="kin-hp-back" onClick={() => showHelper(null)}>
          <ChevronLeftIcon size={15} aria-hidden="true" />
          {t("panel.back")}
        </button>
      ) : (
        <span className="kin-hp-of">
          {list ? t("panel.listLabel", { bot: bot.name }) : t("panel.of", { bot: bot.name })}
        </span>
      )}
      {view && total > 1 && total < 10 ? (
        <nav className="kin-hp-nav" aria-label={t("panel.positionLabel", { at: prev.at + 1, total })}>
          <button
            type="button"
            className="kin-hp-icon"
            aria-label={t("panel.prev")}
            aria-disabled={!prev.prev}
            onClick={() => prev.prev && showHelper(prev.prev)}
          >
            <ChevronLeftIcon size={16} aria-hidden="true" />
          </button>
          <span className="kin-hp-pos" aria-hidden="true">
            {t("panel.position", { at: prev.at + 1, total })}
          </span>
          <button
            type="button"
            className="kin-hp-icon"
            aria-label={t("panel.next")}
            aria-disabled={!prev.next}
            onClick={() => prev.next && showHelper(prev.next)}
          >
            <ChevronRightIcon size={16} aria-hidden="true" />
          </button>
        </nav>
      ) : null}
      <button
        type="button"
        className="kin-hp-icon"
        data-close=""
        aria-label={t("panel.close")}
        onClick={closeHelperPanel}
      >
        <XIcon size={16} aria-hidden="true" />
      </button>
    </header>
  );

  let body: React.ReactNode;
  if (loading || (open.ids.length > 0 && members.length === 0 && !items)) {
    body = (
      <div className="kin-hp-scroll" aria-busy="true" aria-label={t("panel.loading")}>
        <div className="kin-hp-skel" aria-hidden="true">
          <i data-round="" />
          <i />
          <i />
        </div>
      </div>
    );
  } else if (list) {
    const { stats, words } = listTally(views);
    body = (
      <>
        <div className="kin-hp-scroll" key="list">
          <div className="kin-hp-listhead">
            <h2 className="kin-hp-name">{t("panel.list.title", { count: stats.total })}</h2>
            <p className="kin-hp-status">{words}</p>
          </div>
          <ListSegments views={views} />
          <ListTab views={views} bot={bot} onOpen={showHelper} />
        </div>
      </>
    );
  } else if (!view) {
    body = (
      <div className="kin-hp-scroll">
        <p className="kin-hp-quiet" role="status">
          {t("panel.missing")}
        </p>
      </div>
    );
  } else {
    const noThread = detail.key === null;
    const retry = detail.failed ? detail.retry : null;
    body = (
      <>
        <div className="kin-hp-scroll" key={`scroll:${view.id}`}>
          <div className="kin-hp-swap" data-dir={direction || undefined}>
            <div className="kin-hp-hero" data-tone={tone}>
              <span className="kin-hp-face">
                <HelperFace
                  shape={view.shape}
                  color={view.color}
                  material={bot.material}
                  kind={view.gone ? "queued" : view.state.kind}
                  size={64}
                  still={!awake}
                />
              </span>
              <div className="kin-hp-id">
                <h2 className="kin-hp-name">{view.name}</h2>
                <p className="kin-hp-status" data-tone={tone}>
                  {status}
                </p>
              </div>
            </div>
            <Chips view={view} />
            <Tabs tab={tab} onTab={setTab} files={files.length} id={stamp} />
            <div
              className="kin-hp-tabpanel"
              role="tabpanel"
              id={`${stamp}-panel`}
              aria-labelledby={`${stamp}-tab-${tab}`}
              data-tab={tab}
            >
              {tab === "work" ? (
                <>
                  {notice ? <NoticeStrip notice={notice} view={view} /> : null}
                  <ApprovalSlot.Provider value={phone && approvals.length === 1 ? bar : null}>
                    <WaitsBlock
                      view={view}
                      bot={bot}
                      approvals={approvals}
                      child={view.childId}
                      asking={asking}
                      armed={approvalsArmed}
                    />
                  </ApprovalSlot.Provider>
                  <AskedBlock bot={bot} text={asked} />
                  <StepsList
                    steps={steps}
                    loaded={detail.loaded}
                    unavailable={
                      notice === "gone"
                        ? "gone"
                        : notice === "away"
                          ? "away"
                          : noThread
                            ? "noThread"
                            : detail.failed
                              ? "failed"
                              : null
                    }
                    writing={showWriting}
                    hasMore={detail.hasMore}
                    onOlder={() => void detail.older()}
                    onRetry={detail.retry}
                    armed={rowsArmed}
                  />
                  {showWriting ? <WritingBlock text={writing.text} /> : null}
                </>
              ) : tab === "result" ? (
                <>
                  {notice && notice !== "failed" && notice !== "stopped" ? (
                    <NoticeStrip notice={notice} view={view} />
                  ) : null}
                  <ResultTab view={view} answer={answer} writing={showWriting ? writing.text : null} onRetry={retry} />
                </>
              ) : (
                <FilesTab view={view} bot={bot} files={files} known={detail.loaded && !noThread} onRetry={retry} />
              )}
            </div>
          </div>
        </div>
        {phone ? <div ref={setBar} className="kin-hp-bar" inert={approvalsArmed} /> : null}
        <PanelFoot
          key={view.id}
          bot={bot}
          view={view}
          threadId={threadId}
          archived={archived}
          offline={offline}
          copy={tab === "result" ? answer : ""}
          onOpenChat={() => view.target && openHelperThread(bot, view.target, machines)}
        />
      </>
    );
  }

  return (
    <aside
      ref={root}
      className="kin-hp"
      style={botTokens(bot.color)}
      role={phone ? "dialog" : undefined}
      aria-modal={phone && !leaving ? true : undefined}
      aria-label={label}
      tabIndex={-1}
      data-phone={phone ? "" : undefined}
      data-leaving={leaving ? "" : undefined}
      data-tone={tone}
      data-awake={awake ? "true" : "false"}
      data-room={open.roomId ? "" : undefined}
      data-offline={offline ? "" : undefined}
      data-archived={archived ? "" : undefined}
      onKeyDown={onKeyDown}
    >
      {header}
      <SecretsCanShow.Provider value={false}>{body}</SecretsCanShow.Provider>
      <div role="status" aria-live="polite" className="sr-only">
        {view ? t("helper.label", { name: view.name, status }) : ""}
      </div>
    </aside>
  );
}
