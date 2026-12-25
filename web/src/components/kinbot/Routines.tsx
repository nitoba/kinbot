// The Routines page (delivery 7; "30 · Routines" in docs/design). The week on top (each routine at its time, in its bot's
// colour), then every scheduled routine of every bot grouped by how often it runs, with its state at a glance, and the
// editor of the selected one beside it. On a
// phone the list and the editor take turns; where the list and the editor don't both fit, the editor slides over the list
// (`lib/kinbot/routinesLayout.ts`, #148). `lib/kinbot/routines.ts` is the data shape; this file draws it.
import { CalendarClockIcon, PencilIcon, PlusIcon, WifiOffIcon } from "../../icons";
import { useEffect, useMemo, useRef, useState, type RefObject } from "react";
import { clsx } from "clsx";
import type { RoutineIdea } from "../../lib/kinbot/routineDraft";
import { setPaused } from "../../lib/kinbot/routineActions";
import { groupRoutines, summaryText, type RoutineView } from "../../lib/kinbot/routines";
import { EDITOR_PX, routinesLayout, rowsFor } from "../../lib/kinbot/routinesLayout";
import { t } from "../../lib/i18n";
import { botTokens } from "../../lib/kinbot/botTokens";
import type { Bot } from "../../lib/types";
import { NEW_ROUTINE, showRoutinesWeek, toast, useApp } from "../../store";
import { RoutineEditor, type NewRoutine } from "./RoutineEditor";
import { RoutineList } from "./RoutineList";
import { KeepAwakeCard } from "./KeepAwake";
import { RoutineWeek, WeekSkeleton } from "./RoutineWeek";
import { RoutinesFirstTime } from "./RoutinesFirstTime";
import { PageBar } from "./PageBar";
import { RowCard } from "./Receipt";
import { Skeleton } from "./Shimmer";
import { Strip } from "./Strip";
import { Pill } from "../ui";
import { ZoneHint } from "./ZoneHint";
import { useRoutines } from "./useRoutines";
import { MonthView } from "./MonthView";
import { Segmented } from "./Segmented";
import { WeekView } from "./WeekView";

type Selection =
  | { kind: "routine"; id: string; auto?: boolean }
  | { kind: "new"; serial: number; idea?: RoutineIdea["draft"]; bot?: string }
  | null;

type PageProps = { narrow: boolean; onBack: () => void };
/** The server owner's page: every routine of every bot, from T3. */
export function RoutinesPage(props: PageProps) {
  const data = useRoutines();
  const allBots = useApp((s) => s.bots);
  // A routine needs a project of the bot's to live in.
  const bots = useMemo(
    () => Object.values(allBots).filter((bot): bot is Bot => !!bot.projectId && !bot.hidden),
    [allBots],
  );
  return <RoutinesScreen {...props} {...data} bots={bots} />;
}

/** The page itself, over whichever routines it is given. */
export function RoutinesScreen({
  narrow,
  onBack,
  views,
  bots,
  unlinked,
  now,
  zone,
  zoneNote,
  loaded,
  hidden,
}: PageProps &
  Pick<ReturnType<typeof useRoutines>, "views" | "unlinked" | "now" | "zone" | "zoneNote" | "loaded"> & {
    bots: Bot[];
    /** (custom roles) How many more there are that a role doesn't reach; absent on the owner's page. */
    hidden?: number;
  }) {
  const role = hidden !== undefined;
  const openWeek = useApp((s) => s.routinesWeek);
  // The week, or the month beside it (section 54), and which week "See this week" opened.
  const [scale, setScale] = useState({ month: false, week: 0 });
  const week = openWeek && !role; // the full week reads every routine's runs, which are the owner's
  const connection = useApp((s) => s.connection);
  const offline = connection !== "open";
  // The phone's round "+" wears the main bot's colour (the accent follows the active bot, and none is active here).
  const mainBot = bots.find((bot) => bot.primary) ?? bots[0];
  // Another page (Home's next-routine card) may have sent the person to one routine.
  const [selection, setSelection] = useState<Selection>(() => {
    const id = useApp.getState().routineFocus;
    if (id === NEW_ROUTINE) return { kind: "new", serial: Date.now() };
    return id ? { kind: "routine", id } : null;
  });
  // Taken once: coming back through the browser's history opens the page as any other visit would.
  useEffect(() => useApp.setState({ routineFocus: null }), []);
  const [pending, setPending] = useState<ReadonlySet<string>>(new Set());
  // An open form with unsaved changes isn't closed without asking: `leaving` is what waits on the answer.
  const [dirty, setDirty] = useState(false);
  const [leaving, setLeaving] = useState<(() => void) | null>(null);
  const leave = (go: () => void) => (dirty ? setLeaving(() => go) : go());
  const groups = useMemo(() => groupRoutines(views), [views]);
  const page = useRef<HTMLDivElement>(null);
  const width = useWidth(page);
  const overlay = !narrow && width !== null && routinesLayout(width).editor === "overlay";

  const creating: (NewRoutine & { serial: number }) | null =
    selection?.kind === "new" ? { serial: selection.serial, idea: selection.idea, bot: selection.bot } : null;
  // The routine the page opened by itself doesn't count over the list, unless the person has changed it since.
  const chosen = selection?.kind === "routine" && !(overlay && selection.auto && !dirty);
  const live = chosen ? (views.find((view) => view.id === selection.id) ?? null) : null;
  // The open routine as last seen. Deleted elsewhere, it closes, unless the form holds changes: then it stays, to be
  // saved as a new routine or discarded.
  const [held, setHeld] = useState<RoutineView | null>(null);
  if (live && live !== held) setHeld(live);
  const deleted = !live && selection?.kind === "routine" && held?.id === selection.id ? held : null;
  if (deleted && !dirty) setSelection(null);
  // The first routine is open on a wide screen until another is picked, and takes over when the open one closes.
  const picked = live ?? (dirty ? deleted : null);
  const first = groups[0]?.views[0] ?? null; // the top of the list, not the soonest of all
  // Over the list nothing opens by itself, and the routine the page opened by itself closes: the list is what the person
  // came to see.
  const view: RoutineView | null = creating ? null : (picked ?? (narrow || overlay ? null : first));
  // Holding it as the selection keeps it open when its state changes the order of the list under it.
  if (view && selection?.kind !== "new" && !(selection?.kind === "routine" && selection.id === view.id) && !narrow)
    setSelection({ kind: "routine", id: view.id, auto: true });
  const editing = creating !== null || view !== null;
  const docked = editing && !narrow && !overlay && views.length > 0;
  const rows = narrow ? "stacked" : width === null ? "columns" : rowsFor(docked ? width - EDITOR_PX : width);
  const close = () => leave(() => setSelection(null));
  useEffect(() => {
    if (!overlay || !editing) return;
    const onKey = (event: KeyboardEvent) => event.key === "Escape" && !event.defaultPrevented && close();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  const start = (idea?: RoutineIdea["draft"], bot?: string) =>
    leave(() => setSelection({ kind: "new", serial: Date.now(), idea, bot }));
  const toggle = async (target: RoutineView, enabled: boolean) => {
    setPending((current) => new Set(current).add(target.id));
    try {
      await setPaused(target.task, !enabled);
    } catch (cause) {
      toast(
        `${t(enabled ? "routines.toast.resumeFailed" : "routines.toast.pauseFailed", { title: target.title })}${cause instanceof Error ? ` · ${cause.message}` : ""}`,
      );
    } finally {
      setPending((current) => {
        const next = new Set(current);
        next.delete(target.id);
        return next;
      });
    }
  };

  const empty = views.length === 0;
  const loading = empty && !loaded;
  const sheet = overlay && !empty;
  const editor = editing && (
    <div
      data-routine-editor={sheet ? "overlay" : narrow ? "page" : "docked"}
      className={clsx(
        "flex min-h-0 flex-col",
        narrow
          ? "min-w-0 flex-1"
          : empty
            ? "mx-auto w-full max-w-[560px] flex-1"
            : sheet
              ? "kin-routine-sheet absolute inset-y-0 right-0 z-20 max-w-[calc(100%-48px)] border-l border-line shadow-[var(--shadow-pop)]"
              : "shrink-0 border-l border-line",
      )}
      style={narrow || empty ? undefined : { width: EDITOR_PX }}
    >
      {leaving && (
        <div role="alertdialog" aria-label={t("routines.discard.title")} className="shrink-0 px-4 pt-3">
          <RowCard
            tone="warn"
            tile={
              <span aria-hidden="true" className="rich-tile" style={{ width: 38, height: 38 }}>
                <PencilIcon size={17} />
              </span>
            }
            title={t("routines.discard.title")}
            subtitle={t("routines.discard.body", { title: view?.title ?? t("routines.newRoutine") })}
            aside={
              <>
                <Pill
                  variant="ghost"
                  onClick={() => {
                    setLeaving(null);
                    setDirty(false);
                    leaving();
                  }}
                  className="rich-outline h-9"
                >
                  {t("routines.discard.discard")}
                </Pill>
                <Pill autoFocus onClick={() => setLeaving(null)} className="rich-primary h-9">
                  {t("routines.discard.keep")}
                </Pill>
              </>
            }
          />
        </div>
      )}
      <RoutineEditor
        key={creating ? `new:${creating.serial}` : view?.id}
        view={view}
        creating={creating}
        bots={bots}
        now={now}
        zone={zone}
        zoneNote={zoneNote}
        narrow={narrow}
        overlay={sheet}
        offline={offline}
        onBack={close}
        onClose={() => setSelection(null)}
        onSaved={(id) => setSelection({ kind: "routine", id })}
        onDeleted={() => setSelection(null)}
        onDirty={setDirty}
        deleted={!!view && view === deleted}
      />
    </div>
  );

  if (week && !loading) {
    const shared = {
      views,
      now,
      zone,
      narrow,
      scale: (
        <Segmented
          value={scale.month ? "month" : "week"}
          onChange={(next: "week" | "month") => setScale({ month: next === "month", week: 0 })}
          items={(["week", "month"] as const).map((id) => ({ id, label: t(`month.${id}`) }))}
          className="mo-scale"
          label={t("month.scale")}
        />
      ),
      onBack: () => showRoutinesWeek(false),
      onAdjust: (id: string) => {
        setSelection({ kind: "routine", id });
        showRoutinesWeek(false);
      },
      onNew: () => {
        showRoutinesWeek(false);
        start();
      },
    };
    return (
      <div className="routines-page flex min-h-0 min-w-0 flex-1 flex-col">
        {scale.month ? (
          <MonthView {...shared} onWeek={(offset) => setScale({ month: false, week: offset })} />
        ) : (
          <WeekView {...shared} start={scale.week} />
        )}
      </div>
    );
  }
  return (
    <div
      ref={page}
      data-routines-layout={narrow ? "phone" : overlay ? "overlay" : "docked"}
      className="routines-page flex min-h-0 min-w-0 flex-1 flex-col"
    >
      {!(narrow && editing) && (
        <PageBar
          icon={CalendarClockIcon}
          title={t("routines.title")}
          sub={
            <>
              <span className="truncate">{summaryText(views, now)}</span>
              {zoneNote && (
                <ZoneHint note={t(role ? "roleRoutines.zoneHint" : "routines.zoneHint", { zone: zoneNote })} />
              )}
            </>
          }
          narrow={narrow}
          back={t("routines.back")}
          onBack={onBack}
        >
          {!empty && (
            <button
              type="button"
              onClick={() => start()}
              disabled={!bots.length}
              aria-label={narrow ? t("routines.newRoutine") : undefined}
              style={narrow && mainBot ? botTokens(mainBot.color) : undefined}
              data-pill="tonal"
              className="kf-btn routines-new"
            >
              <PlusIcon size={narrow ? 20 : 15} aria-hidden="true" />
              <span className="max-md:hidden">{t("routines.newRoutine")}</span>
            </button>
          )}
        </PageBar>
      )}

      {offline && (
        <Strip tone="warn" role="status" icon={<WifiOffIcon size={15} />} className="routines-offline">
          {t("routines.offline")}
        </Strip>
      )}

      {loading ? (
        <div
          className="shimmer-container flex flex-1 flex-col gap-3 p-5"
          aria-busy="true"
          aria-label={t("routines.loading")}
        >
          <WeekSkeleton />
          {[0, 1, 2].map((n) => (
            <Skeleton key={n} width="100%" height={76} radius={20} />
          ))}
        </div>
      ) : empty && !editing ? (
        <div className="flex min-h-0 flex-1 flex-col">
          <RoutinesFirstTime
            bots={bots}
            role={role}
            onNew={() => start()}
            onIdea={(idea, bot) => start(idea.draft, bot.slug)}
          />
          <Unlinked count={unlinked} />
          {!!hidden && (
            <p className="px-5 pt-4 pb-3 text-[12px] text-muted">{t("roleRoutines.hidden", { count: hidden })}</p>
          )}
        </div>
      ) : (
        <div className="relative flex min-h-0 flex-1">
          {(!narrow || !editing) && !empty && (
            <div className="scroll-thin flex min-h-0 min-w-0 flex-1 flex-col gap-1 overflow-y-auto px-4 py-4 sm:px-5">
              <RoutineWeek
                views={views}
                now={now}
                zone={zone}
                selectedId={view?.id ?? null}
                onSelect={(id) => id !== view?.id && leave(() => setSelection({ kind: "routine", id }))}
                onOpen={role ? null : () => leave(() => showRoutinesWeek(true))}
              />
              <RoutineList
                groups={groups}
                now={now}
                zone={zone}
                selectedId={view?.id ?? null}
                rows={rows}
                phone={narrow}
                offline={offline}
                pending={pending}
                onSelect={(id) => id !== view?.id && leave(() => setSelection({ kind: "routine", id }))}
                onToggle={(target, enabled) => void toggle(target, enabled)}
              />
              {unlinked > 0 && (
                <p className="px-1.5 pt-4 text-[12px] text-muted">{t("routines.unlinked", { count: unlinked })}</p>
              )}
              {!!hidden && (
                <p data-testid="routines-hidden" className="px-1.5 pt-4 text-[12px] text-muted">
                  {t("roleRoutines.hidden", { count: hidden })}
                </p>
              )}
              {!role && <KeepAwakeCard />}
            </div>
          )}
          {sheet && editing && (
            <button
              type="button"
              aria-label={t("routines.closeSheet")}
              tabIndex={-1}
              onClick={close}
              className="kin-routine-scrim absolute inset-0 z-10 bg-[var(--overlay)]"
            />
          )}
          {editor}
        </div>
      )}
    </div>
  );
}

/** Routines no bot owns: counted here, linked to a bot from that bot's details. */
function Unlinked({ count }: { count: number }) {
  if (!count) return null;
  return <p className="px-5 pt-4 pb-3 text-[12px] text-muted">{t("routines.unlinked", { count })}</p>;
}

/** An element's width, once measured. */
function useWidth(ref: RefObject<HTMLElement | null>): number | null {
  const [width, setWidth] = useState<number | null>(null);
  useEffect(() => {
    const node = ref.current;
    if (!node || typeof ResizeObserver === "undefined") return;
    const watch = new ResizeObserver(([entry]) => entry && setWidth(Math.round(entry.contentRect.width)));
    watch.observe(node);
    return () => watch.disconnect();
  }, [ref]);
  return width;
}
