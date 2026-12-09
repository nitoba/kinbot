// The Routines page (delivery 7; "06 · Routines" in docs/design). Every scheduled routine of every bot in one
// place, grouped by how often it runs, with its state at a glance, and the editor of the selected one beside it. On a
// phone the list and the editor take turns; where the list and the editor don't both fit, the editor slides over the list
// (`lib/kinbot/routinesLayout.ts`, #148). `lib/kinbot/routines.ts` is the data shape; this file draws it.
import { ArrowLeftIcon, ClockIcon, PlusIcon } from "../../icons";
import { useEffect, useMemo, useRef, useState, type RefObject } from "react";
import { clsx } from "clsx";
import type { RoutineIdea } from "../../lib/kinbot/routineDraft";
import { setPaused } from "../../lib/kinbot/routineActions";
import { groupRoutines, summaryText, type RoutineView } from "../../lib/kinbot/routines";
import { EDITOR_PX, routinesLayout, rowsFor } from "../../lib/kinbot/routinesLayout";
import type { Bot } from "../../lib/types";
import { NEW_ROUTINE, toast, useApp } from "../../store";
import { RoutineEditor, type NewRoutine } from "./RoutineEditor";
import { RoutineList } from "./RoutineList";
import { RoutinesFirstTime } from "./RoutinesFirstTime";
import { Skeleton } from "./Shimmer";
import { ZoneHint } from "./ZoneHint";
import { useRoutines } from "./useRoutines";

type Selection =
  | { kind: "routine"; id: string; auto?: boolean }
  | { kind: "new"; serial: number; idea?: RoutineIdea["draft"]; bot?: string }
  | null;

export function RoutinesPage({ narrow, onBack }: { narrow: boolean; onBack: () => void }) {
  const { views, unlinked, now, zone, zoneNote, loaded } = useRoutines();
  const allBots = useApp((s) => s.bots);
  const connection = useApp((s) => s.connection);
  const offline = connection !== "open";
  // A routine needs a project of the bot's to live in.
  const bots = useMemo(
    () => Object.values(allBots).filter((bot): bot is Bot => !!bot.projectId && !bot.hidden),
    [allBots],
  );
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
        `Couldn't ${enabled ? "resume" : "pause"} ${target.title}${cause instanceof Error ? ` · ${cause.message}` : ""}`,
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
        <div
          role="alertdialog"
          aria-label="Discard changes?"
          className="flex shrink-0 flex-wrap items-center gap-2 border-b border-warn bg-warn-bg px-4 py-2.5"
        >
          <p className="min-w-0 flex-1 text-[13px] text-warn-text">
            Discard your changes to {view?.title ?? "the new routine"}?
          </p>
          <button
            type="button"
            autoFocus
            onClick={() => setLeaving(null)}
            className="h-[30px] rounded-lg bg-fill-2 px-3.5 text-[13px] hover:bg-active"
          >
            Keep editing
          </button>
          <button
            type="button"
            onClick={() => {
              setLeaving(null);
              setDirty(false);
              leaving();
            }}
            className="h-[30px] rounded-lg border border-line px-3.5 text-[13px] text-danger-text hover:bg-hover"
          >
            Discard
          </button>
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

  return (
    <div
      ref={page}
      data-routines-layout={narrow ? "phone" : overlay ? "overlay" : "docked"}
      className="flex min-h-0 min-w-0 flex-1 flex-col"
    >
      <header className="flex shrink-0 items-center gap-3 border-b border-line px-3 py-2.5 sm:px-5">
        {narrow ? (
          <button
            className="grid size-11 shrink-0 place-items-center rounded-full hover:bg-hover"
            aria-label="Back"
            onClick={editing ? () => leave(() => setSelection(null)) : onBack}
          >
            <ArrowLeftIcon size={20} aria-hidden="true" />
          </button>
        ) : (
          <span
            aria-hidden="true"
            className="grid size-9 shrink-0 place-items-center rounded-[11px] bg-fill-2 text-muted"
          >
            <ClockIcon size={18} />
          </span>
        )}
        <div className="min-w-0 flex-1">
          <h1 className="font-display text-[20px] leading-6 font-semibold">Routines</h1>
          <p className="flex items-center gap-1 text-[12.5px] text-muted">
            <span className="truncate">{summaryText(views, now)}</span>
            {zoneNote && <ZoneHint note={`Times are in ${zoneNote}, the T3 server's time zone.`} />}
          </p>
        </div>
        {!empty && !(narrow && editing) && (
          <button
            type="button"
            onClick={() => start()}
            disabled={!bots.length}
            className="flex h-9 shrink-0 items-center gap-1.5 rounded-lg bg-fill-2 px-3.5 text-[13px] hover:bg-active disabled:opacity-50"
          >
            <PlusIcon size={14} aria-hidden="true" />
            New routine
          </button>
        )}
      </header>

      {loading ? (
        <div
          className="shimmer-container flex flex-1 flex-col gap-2 p-5"
          aria-busy="true"
          aria-label="Loading routines"
        >
          {[0, 1, 2].map((n) => (
            <Skeleton key={n} width="100%" height={64} radius={12} />
          ))}
        </div>
      ) : empty && !editing ? (
        <div className="flex min-h-0 flex-1 flex-col">
          <RoutinesFirstTime bots={bots} onNew={() => start()} onIdea={(idea, bot) => start(idea.draft, bot.slug)} />
          <Unlinked count={unlinked} />
        </div>
      ) : (
        <div className="relative flex min-h-0 flex-1">
          {(!narrow || !editing) && !empty && (
            <div className="scroll-thin min-h-0 min-w-0 flex-1 overflow-y-auto px-4 py-3 sm:px-5">
              <RoutineList
                groups={groups}
                now={now}
                zone={zone}
                selectedId={view?.id ?? null}
                rows={rows}
                offline={offline}
                pending={pending}
                onSelect={(id) => id !== view?.id && leave(() => setSelection({ kind: "routine", id }))}
                onToggle={(target, enabled) => void toggle(target, enabled)}
              />
              {unlinked > 0 && (
                <p className="px-1.5 pt-4 text-[12px] text-muted">
                  {unlinked} routine{unlinked === 1 ? "" : "s"} in a shared project{" "}
                  {unlinked === 1 ? "isn't" : "aren't"} linked to a bot. Link {unlinked === 1 ? "it" : "them"} from the
                  bot's details.
                </p>
              )}
            </div>
          )}
          {sheet && editing && (
            <button
              type="button"
              aria-label="Close the routine"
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
  return (
    <p className="px-5 pt-4 pb-3 text-[12px] text-muted">
      {count} routine{count === 1 ? "" : "s"} in a shared project {count === 1 ? "isn't" : "aren't"} linked to a bot.
      Link {count === 1 ? "it" : "them"} from the bot's details.
    </p>
  );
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
