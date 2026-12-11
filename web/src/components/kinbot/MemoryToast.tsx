// The Undo toast (issue #66, board `17 · Memory`, motion 4): "Remembered · Deploys only after 6 PM · Undo ⌘Z". It lasts 8 seconds; its bar
// empties over that time and pauses while the pointer or the keyboard is on it. Undo forgets the memory and the toast becomes "Forgotten ·
// Redo". If it can't be forgotten the toast says so, and offers to try again. It shows for what the bot you are looking at saves.
import { clsx } from "clsx";
import { BrainIcon, Redo2Icon, RotateCcwIcon, Undo2Icon } from "../../icons";
import { useCallback, useEffect, useRef, useState } from "react";
import { MEMORY_UNDO_MS } from "../../../../shared/memory-review.mts";
import {
  dismissMemoryToast,
  failMemoryToast,
  memoryReviewApi,
  offerMemoryToast,
  onMemoryEvent,
  showMemoryToast,
  undoneMemoryToast,
  useMemoryToast,
} from "../../lib/kinbot/memoryReview";
import { useApp } from "../../store";
import { t } from "../../lib/i18n";

const typing = (target: EventTarget | null) =>
  !!(target as HTMLElement | null)?.closest?.("input, textarea, select, [contenteditable='true']");

export function MemoryToaster() {
  const toast = useMemoryToast();
  const [leavingKey, setLeavingKey] = useState<number | null>(null);
  const paused = useRef(false);
  const left = useRef(MEMORY_UNDO_MS);
  const startedAt = useRef(0);
  const timer = useRef<number | null>(null);
  const shownKey = useRef<number | null>(null);
  const [busy, setBusy] = useState(false);

  // What the bot you are looking at saves, as it saves it.
  useEffect(
    () =>
      onMemoryEvent((event) => {
        if (event.action !== "saved" || !event.id || !event.text) return;
        if (useApp.getState().selected !== event.slug) return;
        showMemoryToast(event.slug, event.id, event.text);
      }),
    [],
  );

  const clock = useCallback((ms: number) => {
    if (timer.current) window.clearTimeout(timer.current);
    left.current = ms;
    startedAt.current = Date.now();
    timer.current = window.setTimeout(() => {
      setLeavingKey(shownKey.current);
      window.setTimeout(dismissMemoryToast, 120);
    }, ms);
  }, []);

  const key = toast?.key ?? null;
  const counting = !!toast && toast.phase !== "failed";
  useEffect(() => {
    shownKey.current = key;
    paused.current = false;
    if (counting) clock(MEMORY_UNDO_MS);
    else if (timer.current) window.clearTimeout(timer.current);
    return () => {
      if (timer.current) window.clearTimeout(timer.current);
    };
  }, [key, counting, clock]);

  const hold = () => {
    if (paused.current || !toast || toast.phase === "failed") return;
    paused.current = true;
    if (timer.current) window.clearTimeout(timer.current);
    left.current = Math.max(400, left.current - (Date.now() - startedAt.current));
  };
  const release = () => {
    if (!paused.current || !toast || toast.phase === "failed") return;
    paused.current = false;
    clock(left.current);
  };

  const undo = useCallback(async () => {
    if (!toast || busy) return;
    setBusy(true);
    try {
      await memoryReviewApi.act(toast.slug, toast.id, "forget");
      undoneMemoryToast();
    } catch {
      failMemoryToast();
    } finally {
      setBusy(false);
    }
  }, [toast, busy]);
  const redo = async () => {
    if (!toast || busy) return;
    setBusy(true);
    try {
      await memoryReviewApi.act(toast.slug, toast.id, "restore");
      offerMemoryToast();
    } catch {
      failMemoryToast();
    } finally {
      setBusy(false);
    }
  };

  useEffect(() => {
    if (!toast || toast.phase !== "offer") return;
    const onKey = (event: KeyboardEvent) => {
      if (
        event.key.toLowerCase() !== "z" ||
        !(event.metaKey || event.ctrlKey) ||
        event.shiftKey ||
        event.altKey ||
        typing(event.target)
      )
        return;
      event.preventDefault();
      void undo();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [toast, undo]);

  if (!toast) return null;
  const failed = toast.phase === "failed";
  const undone = toast.phase === "undone";
  return (
    <div
      key={toast.key}
      role="status"
      aria-live="polite"
      data-leaving={leavingKey === toast.key ? "" : undefined}
      onPointerEnter={hold}
      onPointerLeave={release}
      onFocus={hold}
      onBlur={release}
      className={clsx(
        "kin-mr-toast pop-in fixed right-5 bottom-5 z-40 w-[min(420px,calc(100vw-32px))] overflow-hidden rounded-2xl border bg-elevated shadow-[var(--shadow-pop)] max-[640px]:right-4 max-[640px]:bottom-24 max-[640px]:left-4 max-[640px]:w-auto",
        failed ? "border-danger" : "border-line",
      )}
    >
      <div className="flex items-center gap-3 px-4 py-3">
        <span
          className={clsx(
            "grid size-8 shrink-0 place-items-center rounded-full",
            failed ? "bg-danger-bg text-danger" : "bg-success-bg text-success-text",
          )}
        >
          {failed ? (
            <RotateCcwIcon size={15} aria-hidden="true" />
          ) : undone ? (
            <Undo2Icon size={15} aria-hidden="true" />
          ) : (
            <BrainIcon size={15} aria-hidden="true" />
          )}
        </span>
        <div className="min-w-0 flex-1">
          <p className="text-[12.5px] text-muted">
            {failed ? t("words.forgetFailed") : undone ? t("words.forgotten") : t("words.remembered")}
          </p>
          <p className={clsx("truncate text-[14px] font-medium", undone && "line-through decoration-muted")}>
            {toast.text}
          </p>
        </div>
        {failed ? (
          <button
            type="button"
            disabled={busy}
            onClick={() => void undo()}
            className="inline-flex h-9 items-center gap-1.5 rounded-xl bg-fill-2 px-3 text-[13px] font-medium hover:bg-hover"
          >
            <RotateCcwIcon size={13} aria-hidden="true" /> {t("words.tryAgain")}
          </button>
        ) : undone ? (
          <button
            type="button"
            disabled={busy}
            onClick={() => void redo()}
            className="inline-flex h-9 items-center gap-1.5 rounded-xl bg-fill-2 px-3 text-[13px] font-medium hover:bg-hover"
          >
            <Redo2Icon size={13} aria-hidden="true" /> {t("words.redo")}
          </button>
        ) : (
          <button
            type="button"
            disabled={busy}
            onClick={() => void undo()}
            className="inline-flex h-9 items-center gap-1.5 rounded-xl bg-fill-2 px-3 text-[13px] font-medium hover:bg-hover"
          >
            <Undo2Icon size={13} aria-hidden="true" /> {t("words.undo")}{" "}
            <kbd className="text-[11px] text-text-subtle max-[640px]:hidden">⌘Z</kbd>
          </button>
        )}
      </div>
      {!failed && (
        <div
          aria-hidden="true"
          className="kin-mr-bar h-[3px] bg-success"
          style={{ animationDuration: `${MEMORY_UNDO_MS}ms` }}
        />
      )}
    </div>
  );
}
