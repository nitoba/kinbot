// The status line at the top of the composer (frame 01 · Conversation): the bot's face, what it is doing about this
// conversation ("Atlas is waiting for your approval above", "Atlas is working · 1 message waiting in line") and Stop
// with its key, Esc. It comes and goes with the work; Esc stops the run from the composer, unless a menu took the key.
import { clsx } from "clsx";
import { SquareIcon } from "../../icons";
import { useEffect, useRef, useState } from "react";
import { t } from "../../lib/i18n";
import { composerStatus } from "../../lib/kinbot/composerStatus";
import { usePresence } from "../../lib/kinbot/presence";
import { requestKindOf } from "../../lib/kinbot/needsYou";
import { activeWork, queuedWork, useRuntimeWork, useWorkCommand } from "../../lib/runtimeApi";
import { hasOpenOverlay } from "../../lib/kinbot/overlayExit";
import { useOutbox } from "../../lib/kinbot/offline";
import { useApp } from "../../store";
import type { Bot } from "../../lib/types";
import { StatusFace } from "./StatusFace";
import { useBrowserWork } from "./useBrowserWork";

const RUNNING = new Set(["preparing", "starting", "running", "waiting"]);

export function ComposerStatus({
  bot,
  threadId,
  working,
  escStops = true,
}: {
  bot: Bot;
  threadId: string;
  working: boolean;
  /** (#227) False with a question open at the composer: Esc is the question's, and only the button stops the run. */
  escStops?: boolean;
}) {
  const state = useRuntimeWork(threadId);
  const shell = useApp((s) => s.threads[threadId]);
  const request = shell?.pendingRuntimeRequest;
  const queued = queuedWork(state).length;
  const offline = useApp((s) => s.offline);
  const outbox = useOutbox(threadId).length;
  const browsing = useBrowserWork(threadId).actions.at(-1)?.state === "running"; // (#119) Its last call is in T3's browser
  const status = composerStatus({
    botName: bot.name,
    asking: request ? requestKindOf(request.kind) : null,
    // The same "running" the composer's controls read: a run, a request, work it delegated, or background tasks left
    // by a run that ended. Whatever keeps Stop out of the controls keeps it here.
    working:
      working ||
      !!shell?.activeRunId ||
      !!request ||
      !!activeWork(state) ||
      state.background ||
      RUNNING.has(shell?.activityRunStatus ?? shell?.status ?? ""),
    queued,
    offlineQueued: offline ? outbox : null,
    browsing,
  });
  // The line keeps its last words while it fades out.
  const [last, setLast] = useState(status);
  if (status && (last?.text !== status.text || last.tone !== status.tone)) setLast(status);
  const { mounted, leaving } = usePresence(!!status);
  // The same command Stop in the controls sends: it stops the run and the tasks it delegated.
  const stop = useWorkCommand(
    `${threadId}:${shell?.activeRunId}:${shell?.pendingRuntimeRequest?.id}:${state.runs
      .filter((run) => RUNNING.has(run.status))
      .map((run) => `${run.id}:${run.status}`)
      .join(",")}:${state.background}`,
  );
  const send = () => void stop.send({ type: "thread.stop", threadId, stopDelegatedTasks: true });
  const stopRef = useRef({ send, disabled: stop.disabled });
  useEffect(() => {
    stopRef.current = { send, disabled: stop.disabled };
  });
  const shown = !!status && !leaving;
  const root = useRef<HTMLDivElement>(null);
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
  const view = status ?? last;
  if (!mounted || !view) return null;
  return (
    <div
      ref={root}
      role="status"
      data-tone={view.tone}
      data-leaving={leaving ? "" : undefined}
      className="kin-composer-status flex min-h-9 items-center gap-2 border-b border-line px-3 py-1.5 text-[12.5px] text-muted"
    >
      <StatusFace
        bot={bot}
        status={view.tone === "waiting" ? "waiting" : view.tone === "offline" ? "idle" : "working"}
        size={18}
        badge={false}
      />
      <span key={view.text} className="kin-swap min-w-0 flex-1 truncate">
        {view.text}
      </span>
      {view.stop && (
        <button
          type="button"
          onClick={send}
          disabled={stop.disabled}
          aria-label={t("chat.stop")}
          title={t("chat.stop")}
          // i18n-ok: a key name
          aria-keyshortcuts={escStops ? "Escape" : undefined}
          className={clsx(
            "kin-stop inline-flex h-7 shrink-0 items-center gap-1.5 rounded-md border border-line px-2 text-[12px] font-medium text-fg hover:bg-hover disabled:opacity-50",
          )}
        >
          <SquareIcon size={10} aria-hidden="true" className="kin-icon-solid" /> {t("chat.stop")}
          {escStops && (
            <kbd className="rounded bg-fill-1 px-1 text-[10.5px] font-medium text-muted max-sm:hidden">Esc</kbd>
          )}
        </button>
      )}
    </div>
  );
}
