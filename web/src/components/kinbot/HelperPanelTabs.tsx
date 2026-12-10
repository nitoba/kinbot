// The other two tabs of a helper's panel, its list of ten or more and its footer (board "37 · Helpers · Panel"). The result and every
// word of the helper are plain text; the files open the comparison the work log already draws; the footer holds the two things a
// person can do to a helper: open its conversation and stop it (in place, the confirm armed for half a second).
import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { CheckIcon, ChevronRightIcon, CopyIcon, FileTextIcon } from "../../icons";
import { t } from "../../lib/i18n";
import { stopAll, stopTargets, teamStats } from "../../lib/kinbot/helpers";
import { listOrder, splitPath, type FileRow } from "../../lib/kinbot/helperPanelModel";
import type { HelperView } from "../../lib/kinbot/useHelperViews";
import { useArmed } from "../../lib/kinbot/useArmed";
import { runtimeWork } from "../../lib/runtimeApi";
import { t3, uuid } from "../../lib/t3";
import type { Bot } from "../../lib/types";
import { statusText, HelperTime } from "./HelperCard";
import { HelperFace } from "./HelperFace";
import { Segments, StopControls, tally, type StopStage } from "./HelperTeamParts";
import { MaskedText } from "./SecretMark";
import { CallBody } from "./ToolBodies";
import { WritingBlock } from "./HelperPanelWork";

// ---------- result ----------

/** The helper's whole answer, as paragraphs of plain text (never markup). While it still writes, what it has written so far is here too. */
export function ResultTab({ view, answer, writing }: { view: HelperView; answer: string; writing: string | null }) {
  const kind = view.state.kind;
  const paragraphs = answer ? answer.split(/\n{2,}/) : [];
  return (
    <div className="kin-hp-result">
      {paragraphs.length > 0 ? (
        <section aria-label={t("panel.result.title")}>
          <h3 className="kin-hp-h">{t("panel.result.title")}</h3>
          <div className="kin-hp-answer" data-helper-words="">
            {paragraphs.map((paragraph, at) => (
              <p key={at}>
                <MaskedText text={paragraph} interactive={false} />
              </p>
            ))}
          </div>
        </section>
      ) : writing ? (
        <WritingBlock text={writing} />
      ) : (
        <p className="kin-hp-quiet">
          {t(
            kind === "failed"
              ? "panel.result.failed"
              : kind === "stopped" || kind === "interrupted"
                ? "panel.result.stopped"
                : kind === "working" || kind === "starting" || kind === "retrying"
                  ? "panel.result.writing"
                  : "panel.result.none",
          )}
        </p>
      )}
    </div>
  );
}

/** "Copy" in the footer: the answer, to the clipboard, and a "Copied" for a moment. */
export function CopyAnswer({ text, inert }: { text: string; inert?: boolean }) {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => setCopied(false), 1600);
    return () => window.clearTimeout(timer);
  }, [copied]);
  return (
    <button
      type="button"
      className="kin-ht-btn"
      inert={inert}
      onClick={() => {
        void navigator.clipboard?.writeText(text).then(
          () => setCopied(true),
          () => {},
        );
      }}
    >
      {copied ? <CheckIcon size={13} aria-hidden="true" /> : <CopyIcon size={13} aria-hidden="true" />}
      <span aria-live="polite">{t(copied ? "panel.copied" : "panel.copy")}</span>
    </button>
  );
}

// ---------- files ----------

const signed = (n: number) => n.toLocaleString();

function FileItem({ row }: { row: FileRow }) {
  const id = useId();
  const [open, setOpen] = useState(false);
  const { name, folder } = splitPath(row.path);
  return (
    <li className="kin-hp-file">
      <button
        type="button"
        className="kin-hp-file-row"
        aria-expanded={open}
        aria-controls={`${id}-body`}
        aria-label={t("panel.files.row", { name, added: signed(row.added), removed: signed(row.removed) })}
        onClick={() => setOpen((value) => !value)}
      >
        <span className="kin-hp-file-ic" aria-hidden="true">
          <FileTextIcon size={16} />
        </span>
        <span className="kin-hp-file-text">
          <span className="kin-hp-file-name">
            {name}
            {row.created ? <em>{t("panel.files.created")}</em> : null}
          </span>
          {folder ? <code>{folder}</code> : null}
        </span>
        <span className="kin-hp-file-delta" aria-hidden="true">
          <b data-sign="+">+{signed(row.added)}</b>
          <b data-sign="-">−{signed(row.removed)}</b>
        </span>
        <ChevronRightIcon size={14} className="kin-hp-step-caret" aria-hidden="true" />
      </button>
      {open ? (
        <div className="kin-hp-step-body" id={`${id}-body`}>
          <CallBody step={row.step} />
        </div>
      ) : null}
    </li>
  );
}

/** Everything the helper changed, once each. With none, the tab stays and says why, with the helper's own resting face. */
export function FilesTab({
  view,
  bot,
  files,
  known,
}: {
  view: HelperView;
  bot: Bot;
  files: readonly FileRow[];
  /** Its conversation was read: an empty list means it changed none. Otherwise it only means nothing could be read. */
  known: boolean;
}) {
  if (files.length === 0)
    return (
      <div className="kin-hp-empty">
        <HelperFace shape={view.shape} color={view.color} material={bot.material} kind="queued" size={52} still />
        <b>{t("panel.files.empty")}</b>
        <p>{t(known ? "panel.files.emptyWhy" : "panel.files.unknown")}</p>
      </div>
    );
  return (
    <ul className="kin-hp-files" aria-label={t("panel.files.list")}>
      {files.map((row) => (
        <FileItem key={row.path} row={row} />
      ))}
    </ul>
  );
}

// ---------- the list of ten or more ----------

/** Ten helpers or more: who needs the person first, then what failed, then the rest. A row opens that helper. */
export function ListTab({
  views,
  bot,
  onOpen,
}: {
  views: readonly HelperView[];
  bot: Bot;
  onOpen: (id: string) => void;
}) {
  const order = listOrder(views.map((view) => view.state.kind));
  return (
    <ul className="kin-hp-list">
      {order.map((at) => {
        const view = views[at]!;
        const status = statusText(view, bot.name, true);
        return (
          <li key={view.id}>
            <button
              type="button"
              className="kin-hp-row"
              data-helper={view.id}
              data-kind={view.state.kind}
              aria-label={t("panel.list.row", { name: view.name, status })}
              onClick={() => onOpen(view.id)}
            >
              <HelperFace
                shape={view.shape}
                color={view.color}
                material={bot.material}
                kind={view.state.kind}
                size={34}
                still
              />
              <span className="kin-hp-row-text">
                <b>{view.name}</b>
                <small>{status}</small>
              </span>
              <HelperTime view={view} />
              <ChevronRightIcon size={14} className="kin-hp-step-caret" aria-hidden="true" />
            </button>
          </li>
        );
      })}
    </ul>
  );
}

/** The list's header: how many, and the tally in words. */
export function listTally(views: readonly HelperView[]) {
  const stats = teamStats(views.map((view) => view.state.kind));
  return {
    stats,
    words: tally({ ...stats, stopped: stats.cancelled + stats.interrupted, working: stats.working }),
  };
}

export function ListSegments({ views }: { views: readonly HelperView[] }) {
  return <Segments views={views} />;
}

// ---------- the footer ----------

/**
 * Stopping one helper, in place: "Stop" asks, the question takes the footer's words and its confirm button arms for half a second
 * (so a double click stops nothing), and the outcome is said. `subagent.stop` goes for this helper alone; one with no run id can't be
 * named to T3, and the footer says so.
 */
export function useStopOne(threadId: string, view: HelperView) {
  const [asked, setStage] = useState<StopStage>("idle");
  // It ended on its own while the question was open: nothing left to stop, so the question is gone.
  const stage: StopStage = asked === "confirm" && !view.state.active ? "idle" : asked;
  const [note, setNote] = useState<"" | "done" | "failed" | "unreachable">("");
  const ids = useRef(new Map<string, string>());
  const ask = () => {
    setNote("");
    setStage("confirm");
  };
  const cancel = () => setStage("idle");
  useEffect(() => {
    if (note !== "done") return;
    const timer = window.setTimeout(() => setNote(""), 6000);
    return () => window.clearTimeout(timer);
  }, [note]);
  const confirm = async () => {
    if (stage === "sending") return;
    const { targets, unreachable } = stopTargets(threadId, [view]);
    if (targets.length === 0) {
      setStage("idle");
      setNote(unreachable > 0 ? "unreachable" : "");
      return;
    }
    setStage("sending");
    const outcome = await stopAll(targets, (command) => t3.dispatch(command, { timeoutMs: 30_000 }), ids.current, uuid);
    void runtimeWork(threadId)
      .refresh()
      .catch(() => {});
    setStage("idle");
    setNote(outcome.failed.length > 0 ? "failed" : "done");
  };
  return { stage, note, ask, cancel, confirm };
}

/**
 * Where Stop lives. When it goes (the helper stopped or ended) while the focus is on it, the focus would fall to the page and Escape
 * would stop closing the panel: it goes to the panel instead.
 */
function StopSlot({ children }: { children: ReactNode }) {
  const slot = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    const element = slot.current;
    return () => {
      if (element?.contains(document.activeElement))
        element.closest<HTMLElement>(".kin-hp")?.focus({ preventScroll: true });
    };
  }, []);
  return (
    <span ref={slot} className="kin-hp-stop">
      {children}
    </span>
  );
}

export function PanelFoot({
  bot,
  view,
  threadId,
  archived,
  offline,
  copy,
  onOpenChat,
}: {
  bot: Bot;
  view: HelperView;
  threadId: string;
  archived: boolean;
  offline: boolean;
  /** The answer, to put a Copy button beside "Open conversation" (the Result tab). */
  copy: string;
  onOpenChat: () => void;
}) {
  const stop = useStopOne(threadId, view);
  const canStop = !archived && view.state.active;
  // When Stop appears or goes, the buttons beside it slide into its place: for a moment they don't answer, so a click that was on its way
  // to Stop never lands on Open conversation.
  const armed = useArmed(`${canStop}|${copy ? 1 : 0}`);
  const asking = stop.stage !== "idle";
  const openable = !!view.target && !view.gone;
  const words = asking
    ? `${t("team.stopAll.title", { count: 1 })} ${t("team.stopAll.hint")}`
    : stop.note === "failed"
      ? t("team.stopAll.failedOne")
      : stop.note === "unreachable"
        ? t("panel.stop.unreachable")
        : stop.note === "done"
          ? t("team.stopAll.done", { count: 1 })
          : archived
            ? t("panel.archived")
            : t("panel.foot.change", { bot: bot.name });
  return (
    <footer className="kin-hp-foot" data-asking={asking ? "" : undefined}>
      <p className="kin-hp-foot-text" role={stop.note ? "status" : undefined} data-note={stop.note || undefined}>
        {words}
      </p>
      <div className="kin-hp-foot-actions">
        {asking ? null : copy ? <CopyAnswer text={copy} inert={armed} /> : null}
        {asking ? null : (
          <button type="button" className="kin-ht-btn" disabled={!openable} inert={armed} onClick={onOpenChat}>
            {t("panel.openChat")}
          </button>
        )}
        {canStop ? (
          <StopSlot>
            <StopControls
              stage={stop.stage}
              offline={offline}
              label={t("panel.stop")}
              onAsk={stop.ask}
              onCancel={stop.cancel}
              onConfirm={() => void stop.confirm()}
            />
          </StopSlot>
        ) : null}
      </div>
    </footer>
  );
}
