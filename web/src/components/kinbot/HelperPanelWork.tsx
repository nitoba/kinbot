// The Work tab of a helper's panel (board "37 · Helpers · Panel"): what the bot asked, the steps in plain words with the technical
// detail a click away, the text being written, and, when the helper waits on someone, what it waits on. Everything a helper wrote
// (what was asked of it, its reason, its question, its text, the targets of its steps) is plain text, never inside a card with
// Kinbot's seal: the one sealed card here is the approval request, and the helper's own reason sits above it (#226).
import { memo, useId, useState } from "react";
import {
  CircleAlertIcon,
  ChevronRightIcon,
  FileTextIcon,
  GitBranchIcon,
  GlobeIcon,
  HandIcon,
  MonitorOffIcon,
  PanelsTopLeftIcon,
  SearchIcon,
  SquareIcon,
  SquarePenIcon,
  TerminalIcon,
  WifiOffIcon,
  WrenchIcon,
  XIcon,
} from "../../icons";
import { t } from "../../lib/i18n";
import { coarse, helperLine } from "../../lib/kinbot/helpers";
import { ASK_LINES, finishedSteps, stepWords, type PanelNotice } from "../../lib/kinbot/helperPanelModel";
import { callTime, type StepState } from "../../lib/kinbot/toolCall";
import type { HelperView } from "../../lib/kinbot/useHelperViews";
import { elapsed, type StepKind, type WorkStep } from "../../lib/kinbot/workLog";
import type { Entry } from "../../lib/transcript";
import type { Bot } from "../../lib/types";
import { Avatar } from "../Avatar";
import { useHoldsEnter } from "../../lib/kinbot/useEnterApproves";
import { ApprovalCard } from "./ApprovalCard";
import { Says } from "./HelperAsk";
import { MaskedText } from "./SecretMark";
import { ShimmerText } from "./Shimmer";
import { CallBody, hasBody } from "./ToolBodies";

const KIND_ICON: Record<StepKind, typeof TerminalIcon> = {
  command: TerminalIcon,
  edit: SquarePenIcon,
  read: FileTextIcon,
  search: SearchIcon,
  web: SearchIcon,
  fetch: GlobeIcon,
  tool: WrenchIcon,
  app: PanelsTopLeftIcon,
  agent: GitBranchIcon,
};
const STATE_ICON = { failed: XIcon, waiting: HandIcon, stopped: SquareIcon } as const;

// ---------- what was asked ----------

/** "Atlas asked", and its words. Long requests fold to four lines; the panel never grows because of what was asked. */
export function AskedBlock({ bot, text }: { bot: Bot; text: string }) {
  const id = useId();
  const [open, setOpen] = useState(false);
  const long = text.split("\n").length > ASK_LINES || text.length > 240;
  return (
    <section className="kin-hp-asked" aria-labelledby={`${id}-who`}>
      <Avatar shape={bot.shape} color={bot.color} material={bot.material} picture={bot.avatarImage} size={28} still />
      <h3 className="kin-hp-asked-who" id={`${id}-who`}>
        {t("panel.asked", { bot: bot.name })}
      </h3>
      {text ? (
        <>
          <p className="kin-hp-asked-text" data-folded={long && !open ? "" : undefined} id={`${id}-text`}>
            {/* Folded, the paragraphs run together: a blank line would take one of the four and leave a lone "…". */}
            <MaskedText text={long && !open ? text.replace(/\s*\n+\s*/g, " ") : text} interactive={false} />
          </p>
          {long ? (
            <button
              type="button"
              className="kin-hp-link"
              aria-expanded={open}
              aria-controls={`${id}-text`}
              onClick={() => setOpen((value) => !value)}
            >
              {t(open ? "panel.showLess" : "panel.showAll")}
            </button>
          ) : null}
        </>
      ) : (
        <p className="kin-hp-asked-text" data-empty="">
          {t("panel.asked.none", { bot: bot.name })}
        </p>
      )}
    </section>
  );
}

// ---------- the state's line ----------

const NOTICE_ICON = {
  archived: SquareIcon,
  offline: WifiOffIcon,
  gone: CircleAlertIcon,
  away: MonitorOffIcon,
  remote: GitBranchIcon,
  silent: CircleAlertIcon,
  failed: CircleAlertIcon,
  stopped: SquareIcon,
} as const;

/** One line that says what is special about the helper: failed (and why, in its own words), stopped, no news, offline, off. */
export function NoticeStrip({ notice, view }: { notice: Exclude<PanelNotice, null>; view: HelperView }) {
  if (notice === "archived") return null; // the footer says it
  const Icon = NOTICE_ICON[notice];
  const reason = view.record.progress || view.record.result;
  const words =
    notice === "failed" ? (
      reason ? (
        <>
          <span className="sr-only">{t("panel.notice.failed")}: </span>
          <MaskedText text={reason} interactive={false} />
        </>
      ) : (
        t("panel.notice.failedNoReason")
      )
    ) : notice === "stopped" ? (
      t(view.state.kind === "interrupted" ? "panel.notice.interrupted" : "panel.notice.stopped")
    ) : notice === "silent" ? (
      t("panel.notice.silent", { time: elapsed(coarse(view.state.silentMs ?? 0)) })
    ) : notice === "away" ? (
      t("panel.notice.away", { machine: view.machine ?? "" })
    ) : notice === "remote" ? (
      t("panel.notice.remote", { machine: view.machine ?? "" })
    ) : (
      t(notice === "offline" ? "panel.notice.offline" : "panel.notice.gone")
    );
  return (
    <p className="kin-hp-notice" data-notice={notice} role="status">
      <Icon size={15} aria-hidden="true" />
      <span>{words}</span>
    </p>
  );
}

// ---------- what it waits on ----------

/**
 * A helper that waits: on the person's approval (Kinbot's sealed request, the helper's reason above it), on the person's question
 * (its words, plain, and where to answer), or on its bot (not the person's). Nothing here is drawn when the conversation is
 * archived or the connection is down: an approval is never answered from a page that can't send it.
 */
export function WaitsBlock({
  view,
  bot,
  approvals,
  child,
  asking,
  armed,
}: {
  view: HelperView;
  bot: Bot;
  approvals: readonly Extract<Entry, { kind: "approval" }>[];
  child: string | null;
  /** What the helper asked, when it is a question (its own words). */
  asking: string;
  armed: boolean;
}) {
  const kind = view.state.kind;
  // The panel's card is the second one that could take ↵: while it waits, ↵ answers neither, here or in the chat.
  useHoldsEnter(kind === "needs-you" && approvals.length > 0 && !!child);
  if (kind === "needs-you" && approvals.length > 0 && child)
    return (
      // Inert for a moment after it appears: a click that was on its way to something else never approves.
      <div className="kin-hp-wait" data-wait="approval" inert={armed}>
        {approvals.map((entry) => (
          <ApprovalCard key={entry.id} entry={entry} threadId={child} helper={view.name} anchor={false} />
        ))}
      </div>
    );
  if (kind === "needs-you")
    return (
      <div className="kin-hp-wait" data-wait="question">
        <Says named name={view.name} text={asking || view.record.progress} />
        <p className="kin-hp-notice" data-notice="question" role="status">
          <HandIcon size={15} aria-hidden="true" />
          <span>
            {view.machine
              ? t("helper.status.needsOn", { machine: view.machine })
              : view.question === "approval"
                ? t("helper.wantsApproval")
                : t("panel.question")}
          </span>
        </p>
      </div>
    );
  if (kind === "waits-bot")
    return (
      <div className="kin-hp-wait" data-wait="bot">
        <Says named name={view.name} text={asking || view.record.progress} />
        <p className="kin-hp-notice" data-notice="bot" role="status">
          <span>{t("panel.waitsBot", { bot: bot.name })}</span>
        </p>
      </div>
    );
  return null;
}

// ---------- the steps ----------

function StepNode({ step, state }: { step: WorkStep; state: StepState }) {
  const Icon = state === "done" || state === "running" ? KIND_ICON[step.kind] : STATE_ICON[state];
  return (
    <span className="kin-hp-node" aria-hidden="true">
      <Icon size={14} />
    </span>
  );
}

/** How long a finished step took, or what it ended in. Nothing for a step that is still going: its words shimmer. */
function stepMeta(step: WorkStep, state: StepState): string {
  if (state === "waiting") return t("panel.step.waits");
  if (state === "failed" && step.exitCode !== null && step.exitCode !== 0)
    return t("panel.step.exit", { code: step.exitCode });
  return step.ms !== null && state !== "running" ? callTime(step.ms, elapsed) : "";
}

/** One step. A memo: the steps keep their objects, so a word the helper writes doesn't draw the whole list again. */
const StepRow = memo(function StepRow({ step, armed }: { step: WorkStep; armed: boolean }) {
  const id = useId();
  const [open, setOpen] = useState(false);
  const state = step.state;
  const words = t(stepWords(step.kind, state));
  // The line under the words is the record's own (a command, a page, a path); a step that failed says why in red instead.
  const detail = state === "failed" ? (step.error ?? step.chip) : step.chip;
  const expandable = hasBody(step);
  const meta = stepMeta(step, state);
  const inner = (
    <>
      <StepNode step={step} state={state} />
      <span className="kin-hp-step-text">
        <span className="kin-hp-step-words" data-live={state === "running" ? "" : undefined}>
          {state === "running" ? <ShimmerText>{words}</ShimmerText> : words}
        </span>
        {detail ? (
          <code className="kin-hp-step-detail">
            <MaskedText text={helperLine(detail)} interactive={false} />
          </code>
        ) : null}
      </span>
      {meta ? <span className="kin-hp-step-meta">{meta}</span> : null}
      {expandable ? <ChevronRightIcon size={14} className="kin-hp-step-caret" aria-hidden="true" /> : null}
    </>
  );
  return (
    <li className="kin-hp-step" data-state={state} data-kind={step.kind}>
      {expandable ? (
        <button
          type="button"
          className="kin-hp-step-row"
          aria-expanded={open}
          aria-controls={`${id}-body`}
          onClick={() => {
            if (!armed) setOpen((value) => !value);
          }}
        >
          {inner}
        </button>
      ) : (
        <div className="kin-hp-step-row">{inner}</div>
      )}
      {expandable && open ? (
        <div className="kin-hp-step-body" id={`${id}-body`}>
          <CallBody step={step} />
        </div>
      ) : null}
    </li>
  );
});

/**
 * The steps in the order T3 recorded them, each a sentence, with its technical detail on demand. While the helper writes, the
 * last row says so. A step T3 did not record is not here: no step is made up to fill the list.
 */
export function StepsList({
  steps,
  loaded,
  unavailable,
  writing,
  hasMore,
  onOlder,
  onRetry,
  armed,
}: {
  steps: readonly WorkStep[];
  /** The helper's conversation has arrived. */
  loaded: boolean;
  /** Why there is no conversation to read: T3 doesn't send this helper's steps, its work is gone, its computer is off, or it could not be opened. */
  unavailable: "noThread" | "gone" | "away" | "failed" | null;
  writing: boolean;
  hasMore: boolean;
  onOlder: () => void;
  onRetry: () => void;
  armed: boolean;
}) {
  const done = finishedSteps(steps);
  return (
    <section className="kin-hp-steps" aria-label={t("panel.steps.list")}>
      <header className="kin-hp-steps-head">
        <h3>{t("panel.steps")}</h3>
        {done > 0 ? <span>{t("panel.steps.done", { count: done })}</span> : null}
      </header>
      {hasMore ? (
        <button type="button" className="kin-hp-link" onClick={onOlder}>
          {t("panel.steps.older")}
        </button>
      ) : null}
      {steps.length > 0 || writing ? (
        <ol className="kin-hp-steplist">
          {steps.map((step) => (
            <StepRow key={step.id} step={step} armed={armed} />
          ))}
          {writing ? (
            <li className="kin-hp-step" data-state="running" data-kind="writing">
              <div className="kin-hp-step-row">
                <span className="kin-hp-node" data-accent="" aria-hidden="true">
                  <SquarePenIcon size={14} />
                </span>
                <span className="kin-hp-step-text">
                  <span className="kin-hp-step-words">{t("panel.steps.writing")}</span>
                </span>
                <span className="kin-hp-step-meta">{t("panel.steps.now")}</span>
              </div>
            </li>
          ) : null}
        </ol>
      ) : unavailable === "failed" ? null : !loaded && !unavailable ? (
        <div className="kin-hp-skel" aria-hidden="true">
          <i data-round="" />
          <i />
        </div>
      ) : (
        <p className="kin-hp-quiet">
          {t(
            unavailable === "gone"
              ? "panel.steps.gone"
              : unavailable === "away"
                ? "panel.steps.away"
                : unavailable
                  ? "panel.steps.noThread"
                  : "panel.steps.none",
          )}
        </p>
      )}
      {unavailable === "failed" ? <Unread onRetry={onRetry} /> : null}
    </section>
  );
}

/** Its conversation could not be opened: that is not "no steps" or "no files", so it says so, with another try. */
export function Unread({ onRetry }: { onRetry: () => void }) {
  return (
    <div className="kin-hp-unread" role="status">
      <p className="kin-hp-quiet">{t("panel.unread")}</p>
      <button type="button" className="kin-ht-btn" onClick={onRetry}>
        {t("panel.unread.retry")}
      </button>
    </div>
  );
}

// ---------- the text it is writing ----------

/** What the helper is writing this moment, as it comes: plain text with a caret. The caret rests when the tab is hidden or the panel is off screen. */
export function WritingBlock({ text }: { text: string }) {
  return (
    <section className="kin-hp-writing" aria-label={t("panel.writing")}>
      <h3>
        <SquarePenIcon size={14} aria-hidden="true" />
        {t("panel.writing")}
      </h3>
      <p className="kin-hp-text" data-helper-words="">
        <MaskedText text={text} interactive={false} />
        <u aria-hidden="true" />
      </p>
    </section>
  );
}
