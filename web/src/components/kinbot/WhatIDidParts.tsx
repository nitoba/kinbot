// The pieces of "What I did" (issue #64, board `18 · What I did`): a row (the kind's icon, the label, what the check
// found, the tick that draws itself), the note that Redo sends, and the two small links that join a turn to its redo
// ("Redone below ↓" and "redo of 10:43"). The block that holds them is WhatIDid.tsx; what a row says is lib/kinbot/whatIDid.ts.
import { clsx } from "clsx";
import {
  CircleAlertIcon,
  FileTextIcon,
  FileUpIcon,
  FileXIcon,
  GlobeIcon,
  MessageSquareTextIcon,
  RotateCcwIcon,
  SendIcon,
  SquarePenIcon,
  TerminalIcon,
  WrenchIcon,
  XIcon,
} from "../../icons";
import { useContext, useEffect, useRef, useState, type CSSProperties } from "react";
import type { EvidenceRow } from "../../lib/kinbot/whatIDid";
import { reducedMotion } from "../../lib/kinbot/faceMotion";
import type { RedoLink } from "./WorkLog";
import { WorkspaceFileContext } from "../WorkspaceResource";
import { MaskedText } from "./SecretMark";
import { ChangeIcon, ChangeUndo } from "./ChangeCard";
import { fmt, t } from "../../lib/i18n";

/** The element id of a turn's head: "redo of 10:43" and "Redone below ↓" scroll to it. */
export const turnAnchor = (runId: string) => `kin-turn-${runId}`;
export const redoAnchor = (itemId: string) => `kin-redo-${itemId}`;

/** "10:43", the way the boards write the time a turn started. */
export const clock = (at: string) => {
  const ms = Date.parse(at);
  return Number.isFinite(ms) ? fmt.date(new Date(ms), "time") : t("fmt.earlier");
};

/** Scrolls to an element of the conversation and lets the jump highlight say where it landed. */
export function scrollToTurn(id: string) {
  const element = document.getElementById(id);
  if (!element) return false;
  element.scrollIntoView({ behavior: reducedMotion() ? "auto" : "smooth", block: "start" });
  element.classList.remove("chat-jump-highlight");
  void element.offsetWidth;
  element.classList.add("chat-jump-highlight");
  window.setTimeout(() => element.classList.remove("chat-jump-highlight"), 2000);
  return true;
}

/** The check mark: its stroke draws itself, left to right, 180 ms (the storyboard's "Checked"). */
export function Tick() {
  return (
    <svg className="kin-did-tick" width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <path
        d="M3.5 8.5l3 3 6-7"
        stroke="currentColor"
        strokeWidth="1.8"
        strokeLinecap="round"
        strokeLinejoin="round"
        pathLength={1}
      />
    </svg>
  );
}

const ICONS = { command: TerminalIcon, page: GlobeIcon, message: SendIcon, tool: WrenchIcon } as const;

function RowIcon({ row }: { row: EvidenceRow }) {
  if (row.change) return <ChangeIcon subject={row.change.subject} size={16} />;
  if (row.kind !== "file") {
    const Kind = ICONS[row.kind];
    return <Kind size={16} />;
  }
  if (row.status === "warn") return <FileXIcon size={16} />;
  if (row.fileKind === "created") return <FileUpIcon size={16} />;
  if (row.fileKind === "edited") return <SquarePenIcon size={16} />;
  return <FileTextIcon size={16} />;
}

/** What the right edge of a row shows: the tick of a row that checked out, a cross for one that failed, nothing for the rest. */
function Mark({ row }: { row: EvidenceRow }) {
  if (row.status === "ok") return <Tick />;
  if (row.status === "fail") return <XIcon size={15} aria-label={t("words.failed")} className="kin-did-cross" />;
  if (row.status === "pending") return <span className="kin-did-pending" aria-hidden="true" />;
  return <span className="kin-did-mark-gap" aria-hidden="true" />;
}

export function EvidenceRowView({
  row,
  index,
  big,
  botName,
  onAsk,
  onRedo,
}: {
  row: EvidenceRow;
  botName: string;
  /** Its place in the open block: the rows come in one after another, 30 ms apart. */
  index: number;
  /** A phone's row is 44 px, with the meta under the label. */
  big: boolean;
  onAsk: ((row: EvidenceRow) => void) | undefined;
  onRedo: (() => void) | undefined;
}) {
  const workspace = useContext(WorkspaceFileContext);
  const warn = row.status === "warn";
  const asText = row.kind === "command" || row.kind === "tool";
  const label =
    row.openPath && workspace ? (
      <button
        type="button"
        className="kin-did-link"
        onClick={() => workspace.openFile(row.openPath!)}
        title={t("didParts.openLibrary", { label: row.label })}
      >
        {row.label}
      </button>
    ) : (
      <span className={clsx("kin-did-label", asText && row.kind === "command" && "font-mono")} title={row.label}>
        <MaskedText text={row.label} interactive={false} />
        {/* (#67) a masked secret in a command shows as dots */}
      </span>
    );
  return (
    <li
      className={clsx("kin-did-row", big && "kin-did-row-big")}
      data-status={row.status}
      data-kind={row.kind}
      style={{ "--i": Math.min(index, 14) } as CSSProperties}
    >
      <span className="kin-did-icon" aria-hidden="true">
        <RowIcon row={row} />
      </span>
      <span className="kin-did-main">
        <span className="kin-did-line">
          {label}
          {row.detail && !big && <span className="kin-did-detail">{row.detail}</span>}
        </span>
        {big
          ? (row.note || row.detail || row.meta) && (
              <span className="kin-did-sub">{row.note ?? [row.detail, row.meta].filter(Boolean).join(" · ")}</span>
            )
          : row.note && <span className="kin-did-note">{row.note}</span>}
      </span>
      {row.change ? <ChangeUndo changeId={row.change.id} /> : !big && <span className="kin-did-meta">{row.meta}</span>}
      <span className="kin-did-mark">{!warn && <Mark row={row} />}</span>
      {warn && onAsk && onRedo && (
        <span className="kin-did-actions">
          <button type="button" className="kin-did-action" onClick={() => onAsk(row)}>
            <MessageSquareTextIcon size={14} aria-hidden="true" />{" "}
            <span className="block min-w-0 truncate">{t("didParts.ask", { name: botName })}</span>
          </button>
          <button type="button" className="kin-did-action" onClick={onRedo}>
            <RotateCcwIcon size={14} aria-hidden="true" /> {t("words.redo")}
          </button>
        </span>
      )}
    </li>
  );
}

/** "This isn't right": what is wrong, in the person's words, goes with the task. Redo runs it as a new turn in this chat. */
export function RedoForm({
  botName,
  busy,
  error,
  initial,
  onRedo,
  onCancel,
}: {
  botName: string;
  busy: boolean;
  error: string | null;
  initial: string;
  onRedo: (note: string) => void;
  onCancel: () => void;
}) {
  const [note, setNote] = useState(initial);
  const field = useRef<HTMLTextAreaElement>(null);
  useEffect(() => field.current?.focus({ preventScroll: false }), []);
  const ready = note.trim().length > 0 && !busy;
  return (
    <form
      className="kin-did-form"
      aria-label={t("didParts.whatWrong")}
      onSubmit={(event) => {
        event.preventDefault();
        if (ready) onRedo(note);
      }}
      onKeyDown={(event) => {
        if (event.key === "Escape") {
          event.stopPropagation();
          onCancel();
        } else if (event.key === "Enter" && (event.metaKey || event.ctrlKey) && ready) onRedo(note);
      }}
    >
      <label htmlFor="kin-did-note" className="kin-did-form-label">
        {t("didParts.whatWrongTo", { name: botName })}
      </label>
      <textarea
        id="kin-did-note"
        ref={field}
        value={note}
        rows={3}
        maxLength={2000}
        onChange={(event) => setNote(event.target.value)}
        className="kin-did-field scroll-thin"
        placeholder={t("didParts.example")}
      />
      {error && (
        <p role="alert" className="kin-did-error">
          <CircleAlertIcon size={13} aria-hidden="true" /> {error}
        </p>
      )}
      <div className="kin-did-form-foot">
        <button type="submit" className="kin-did-primary" disabled={!ready}>
          <RotateCcwIcon size={14} aria-hidden="true" /> {busy ? t("words.sending") : t("words.redo")}
        </button>
        <button type="button" className="kin-did-secondary" onClick={onCancel}>
          {t("words.cancel")}
        </button>
        <span className="kin-did-hint">{t("didParts.newTurn")}</span>
      </div>
    </form>
  );
}

/** In the head of a redo's turn: "redo of 10:43 · “The PDF report is missing…”", the first part a link to that turn. */
export function RedoOf({ link }: { link: RedoLink }) {
  const note = link.note.replace(/\s+/g, " ");
  return (
    <>
      {" · "}
      <button type="button" className="kin-did-backlink" onClick={() => scrollToTurn(turnAnchor(link.ofRunId))}>
        {t("didParts.redoOf", { time: clock(link.ofAt) })}
      </button>
      {note && (
        <span className="kin-did-quote" title={link.note}>
          {" · "}“{note.length > 60 ? `${note.slice(0, 59)}…` : note}”
        </span>
      )}
    </>
  );
}
