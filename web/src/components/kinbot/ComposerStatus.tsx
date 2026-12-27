// The composer's status: what the bot is doing about this conversation ("Atlas is waiting for your approval above", "Atlas
// is working · 1 message waiting in line"), for how long, and Stop with its key, Esc. It is a tab that rises beside the bot
// from behind the composer, and a line inside it, with the bot's face, while a question stands there (`inline`). It comes and
// goes with the work; Esc stops the run from the composer, unless a menu took the key.
import { stopThreadCommand } from "../RunControls";
import { clsx } from "clsx";
import { SquareIcon } from "../../icons";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { t } from "../../lib/i18n";
import { composerStatus } from "../../lib/kinbot/composerStatus";
import { useCut } from "../../lib/kinbot/cutAnswer";
import { usePresence } from "../../lib/kinbot/presence";
import { requestKindOf } from "../../lib/kinbot/needsYou";
import { activeWork, queuedWork, useRuntimeWork, useWorkCommand } from "../../lib/runtimeApi";
import { hasOpenOverlay } from "../../lib/kinbot/overlayExit";
import { useOutbox } from "../../lib/kinbot/offline";
import { useApp } from "../../store";
import type { Bot } from "../../lib/types";
import { StatusFace } from "./StatusFace";
import { ShimmerText } from "./Shimmer";
import { useClock } from "../../lib/kinbot/helperClock";
import { elapsed, runElapsed } from "../../lib/kinbot/workLog";
import type { ComposerTone } from "../../lib/kinbot/useComposerLife";
import { useBrowserWork } from "./useBrowserWork";

const RUNNING = new Set(["preparing", "starting", "running", "waiting"]);
/** The tab goes down behind the composer before it is gone. */
const TAB_LEAVE_MS = 260;
/** How tall the tab may be before it reaches what the page ends with. */
const TAB_ROOM = 64;

export function ComposerStatus({
  bot,
  threadId,
  working,
  escStops = true,
  inline = false,
  onTone,
}: {
  bot: Bot;
  threadId: string;
  working: boolean;
  /** (#227) False with a question open at the composer: Esc is the question's, and only the button stops the run. */
  escStops?: boolean;
  /** Inside the composer, at its top, instead of the tab behind it. */
  inline?: boolean;
  /** The tab is up, and in what tone; null when it goes down. */
  onTone?: (tone: ComposerTone) => void;
}) {
  const state = useRuntimeWork(threadId);
  const shell = useApp((s) => s.threads[threadId]);
  const request = shell?.pendingRuntimeRequest;
  const queued = queuedWork(state).filter(({ run }) => !run.queueHeld).length; // one that is held starts nothing
  const offline = useApp((s) => s.offline);
  const outbox = useOutbox(threadId).length;
  const browsing = useBrowserWork(threadId).actions.at(-1)?.state === "running"; // (#119) Its last call is in T3's browser
  const behind = state.background || RUNNING.has(shell?.activityRunStatus ?? shell?.status ?? "");
  const cut = !!useCut(threadId); // (section 54) "The answer stopped here" stands just above
  const status = composerStatus({
    botName: bot.name,
    asking: request ? requestKindOf(request.kind) : null,
    // The same "running" the composer's controls read: a run, a request, work it delegated, or background tasks left
    // by a run that ended. Whatever keeps Stop out of the controls keeps it here.
    working: working || !!shell?.activeRunId || !!request || !!activeWork(state) || (behind && !cut),
    leftover: cut && behind,
    queued,
    offlineQueued: offline ? outbox : null,
    browsing,
  });
  // The line keeps its last words while it fades out.
  const [last, setLast] = useState(status);
  if (status && (last?.text !== status.text || last.tone !== status.tone)) setLast(status);
  const { mounted, leaving } = usePresence(!!status, inline ? undefined : TAB_LEAVE_MS);
  // The same command Stop in the controls sends: it stops the run and the tasks it delegated.
  const stop = useWorkCommand(
    `${threadId}:${shell?.activeRunId}:${shell?.pendingRuntimeRequest?.id}:${state.runs
      .filter((run) => RUNNING.has(run.status))
      .map((run) => `${run.id}:${run.status}`)
      .join(",")}:${state.background}`,
  );
  const send = () => void stop.send(stopThreadCommand(threadId));
  const stopRef = useRef({ send, disabled: stop.disabled });
  useEffect(() => {
    stopRef.current = { send, disabled: stop.disabled };
  });
  const shown = !!status && !leaving;
  const root = useRef<HTMLDivElement>(null);
  const tone = status?.tone ?? null;
  useEffect(() => {
    onTone?.(inline ? null : tone);
    return () => onTone?.(null);
  }, [onTone, inline, tone]);
  const run = useApp((s) => (shell?.activeRunId ? s.threadData[threadId]?.runs[shell.activeRunId] : undefined));
  const now = useClock(tone === "working" && !inline); // it counts a second at a time
  const going = runElapsed(run, now);
  useEffect(() => {
    if (!shown || !escStops) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented || event.isComposing || stopRef.current.disabled) return;
      // Only while the composer has the focus: Esc elsewhere closes what is open there.
      const composer = root.current?.closest(".chat-composer");
      if (!composer || !document.activeElement || !composer.contains(document.activeElement)) return;
      // Esc closes what is open first (the / or + menu, the mention list, a dialog); only the next one stops the run.
      // This listener runs before the menus' own (they listen on window), so it has to look.
      if (hasOpenOverlay() || composer.querySelector('[aria-expanded="true"], [role="listbox"]')) return;
      event.preventDefault();
      stopRef.current.send();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [shown, escStops]);
  // The page keeps 66 px under its last line for the tab (composer.css); one with more lines than that has the rest too.
  useLayoutEffect(() => {
    const tab = root.current;
    const page = tab?.closest<HTMLElement>(".chat-view");
    if (!mounted || inline || !tab || !page || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() =>
      page.style.setProperty("--cmp-over", `${Math.max(0, tab.offsetHeight - TAB_ROOM)}px`),
    );
    observer.observe(tab);
    return () => {
      observer.disconnect();
      page.style.removeProperty("--cmp-over");
    };
  }, [inline, mounted]);
  const view = status ?? last;
  if (!mounted || !view) return null;
  // Every sentence that says what a bot does starts with its name; a phone leaves the name out (composer.css).
  const { line = "" } = view;
  const words = view.text.startsWith(`${bot.name} `) ? (
    <>
      <span className="kin-composer-who">{bot.name} </span>
      <span className="kin-composer-does">
        {view.text.slice(bot.name.length + 1, view.text.length - line.length)}
        {line && <span className="kin-composer-line">{line}</span>}
      </span>
    </>
  ) : (
    view.text
  );
  return (
    <div
      ref={root}
      role="status"
      data-tone={view.tone}
      data-leaving={leaving ? "" : undefined}
      data-inline={inline ? "" : undefined}
      className="kin-composer-status"
    >
      {inline && (
        <StatusFace
          bot={bot}
          status={view.tone === "waiting" ? "waiting" : view.tone === "offline" ? "idle" : "working"}
          size={18}
          badge={false}
        />
      )}
      <span key={view.text} className="kin-swap min-w-0 flex-1 truncate">
        {view.tone === "working" && !inline ? <ShimmerText>{words}</ShimmerText> : words}
      </span>
      {view.tone === "working" && going !== null && !inline && (
        <span className="kin-composer-time" aria-hidden="true">
          {elapsed(going)}
        </span>
      )}
      {view.stop && (
        <button
          type="button"
          onClick={send}
          disabled={stop.disabled}
          aria-label={t("chat.stop")}
          title={t("chat.stop")}
          // i18n-ok: a key name
          aria-keyshortcuts={escStops ? "Escape" : undefined}
          className={clsx("kin-stop")}
        >
          <SquareIcon size={10} aria-hidden="true" className="kin-icon-solid" />{" "}
          <span className="kin-stop-word">{t("chat.stop")}</span>
          {escStops && <kbd className="max-sm:hidden">Esc</kbd>}
        </button>
      )}
    </div>
  );
}
