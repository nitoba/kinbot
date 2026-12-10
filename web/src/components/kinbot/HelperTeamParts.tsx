// The pieces of the team card that are not a helper: the header's stop buttons, the segments, the footer with its slots,
// the ten-or-more summary and the one-line receipt.
import { useEffect, useRef, type CSSProperties, type KeyboardEvent } from "react";
import { Avatar } from "../Avatar";
import { ChevronDownIcon, GitForkIcon, SquareIcon } from "../../icons";
import { t } from "../../lib/i18n";
import { useStepArming } from "../../lib/kinbot/useStepArming";
import { segmentOf, type ReceiptFacts } from "../../lib/kinbot/helpers";
import { elapsed } from "../../lib/kinbot/workLog";
import { fmt } from "../../lib/i18n";
import type { HelperView } from "../../lib/kinbot/useHelperViews";
import type { Bot } from "../../lib/types";
import { FaceChip, HelperFace } from "./HelperFace";

export type StopStage = "idle" | "confirm" | "sending";

/** Longer than a question's rows wait: a slow double click (about half a second) must not stop anyone. */
const STOP_ARM_MS = 500;

/**
 * "Stop all", and the question that replaces it in the same place. The button that confirms appears where "Stop all" was, so
 * for a moment after it appears a click on it does nothing (`useStepArming`): a double click on "Stop all" never stops anything.
 * Escape and "Cancel" go back; the focus follows.
 */
export function StopControls({
  stage,
  offline,
  label,
  onAsk,
  onCancel,
  onConfirm,
}: {
  stage: StopStage;
  offline: boolean;
  /** What the idle button says ("Stop all"; "Stop" for a lone helper). */
  label: string;
  onAsk: () => void;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  const armed = useStepArming(stage === "idle" ? 0 : 1, STOP_ARM_MS);
  const ask = useRef<HTMLButtonElement>(null);
  const cancel = useRef<HTMLButtonElement>(null);
  const was = useRef<StopStage>(stage);
  useEffect(() => {
    // Focus goes to the safe button when the question opens, and back to where it came from when it closes unanswered.
    if (stage === "confirm") cancel.current?.focus();
    else if (was.current === "confirm" && stage === "idle") ask.current?.focus();
    was.current = stage;
  }, [stage]);
  const onKey = (event: KeyboardEvent) => {
    if (event.key === "Escape" && stage === "confirm") {
      event.stopPropagation();
      onCancel();
    }
  };
  if (stage === "idle")
    return (
      <button
        ref={ask}
        type="button"
        className="kin-ht-btn"
        disabled={offline}
        aria-label={label}
        title={offline ? t("team.stopAll.offline") : label}
        onClick={onAsk}
      >
        <SquareIcon size={13} aria-hidden="true" />
        <span className="kin-ht-btn-label">{label}</span>
      </button>
    );
  return (
    <span className="kin-ht-ask" onKeyDown={onKey}>
      <button ref={cancel} type="button" className="kin-ht-btn" disabled={stage === "sending"} onClick={onCancel}>
        {t("team.stopAll.cancel")}
      </button>
      <button
        type="button"
        className="kin-ht-btn"
        data-danger=""
        disabled={stage === "sending" || offline}
        aria-busy={stage === "sending"}
        onClick={() => {
          if (armed()) return;
          onConfirm();
        }}
      >
        {stage === "sending" ? t("team.stopAll.sending") : t("team.stopAll.confirm")}
      </button>
    </span>
  );
}

/** One segment per helper under the header: it shows state only (full, moving, empty), never a share of the work. */
export function Segments({ views, empty = false }: { views: readonly HelperView[]; empty?: boolean }) {
  return (
    <div className="kin-ht-bar" aria-hidden="true">
      {views.map((view) => {
        const segment = segmentOf(empty ? "queued" : view.state.kind);
        return <i key={view.id} data-tone={segment.tone} data-fill={segment.fill} />;
      })}
    </div>
  );
}

/** The card's final shape while the list of threads is still on its way, so nothing jumps when it arrives. */
export function Skeleton({ count }: { count: number }) {
  return (
    <div className="kin-ht-skel" aria-hidden="true">
      <span className="kin-ht-skel-head">
        <i data-round="" />
        <span>
          <i />
          <i />
        </span>
      </span>
      {count > 1 && count < 10 ? (
        <span className="kin-ht-skel-cards" data-compact={count > 4 ? "" : undefined}>
          {Array.from({ length: count }, (_, at) => (
            <i key={at} />
          ))}
        </span>
      ) : null}
    </div>
  );
}

/** The footer: the bot puts the answers together when everyone is back; a slot per helper fills as they return. */
export function TeamFooter({
  bot,
  views,
  joining,
  short = false,
}: {
  bot: Bot;
  views: readonly HelperView[];
  joining: boolean;
  /** A phone: the sentence is cut to what fits. */
  short?: boolean;
}) {
  const back = returned(views);
  return (
    <footer className="kin-ht-foot">
      <GitForkIcon size={15} className="kin-ht-fork" aria-hidden="true" />
      <span className="kin-ht-foot-text">
        {t(joining ? "team.foot.joining" : short ? "team.foot.waitingShort" : "team.foot.waiting", { bot: bot.name })}
      </span>
      <span className="kin-ht-slots" aria-hidden="true">
        {views.map((view, at) => {
          const filled = back[at];
          return (
            <i key={view.id} className="kin-ht-slot" data-helper-slot={at} data-filled={filled ? "" : undefined}>
              {filled ? (
                <span className="kin-ht-slot-face" key={filled.id}>
                  <Avatar
                    shape={filled.shape}
                    color={filled.color}
                    material={bot.material}
                    size={22}
                    state="happy"
                    still
                  />
                </span>
              ) : null}
            </i>
          );
        })}
      </span>
      <b
        className="kin-ht-count"
        aria-label={t("team.foot.countLabel", { done: back.filter(Boolean).length, total: views.length })}
      >
        {t("team.foot.count", { done: back.filter(Boolean).length, total: views.length })}
      </b>
    </footer>
  );
}

/** The helpers that came back, by slot: the first to finish takes the first slot. Slots with no one yet are undefined. */
export function returned(views: readonly HelperView[]): (HelperView | undefined)[] {
  const done = views
    .filter((view) => view.state.kind === "done")
    .toSorted((a, b) => (a.record.completedAt ?? Infinity) - (b.record.completedAt ?? Infinity) || a.n - b.n);
  return views.map((_, at) => done[at]);
}

/** Ten helpers or more: every face in a grid, with its badge; each opens its helper. */
export function FaceGrid({
  views,
  bot,
  onOpen,
}: {
  views: readonly HelperView[];
  bot: Bot;
  onOpen: (id: string, from?: Element) => void;
}) {
  return (
    <ul className="kin-ht-faces" style={{ "--cols": Math.min(12, Math.ceil(views.length / 2)) } as CSSProperties}>
      {views.map((view) => (
        <li key={view.id}>
          <button
            type="button"
            className="kin-ht-face"
            data-helper={view.id}
            data-kind={view.state.kind}
            title={view.name}
            aria-label={t("helper.face.label", { name: view.name, status: kindWord(view) })}
            onClick={(event) => onOpen(view.id, event.currentTarget)}
          >
            <HelperFace
              shape={view.shape}
              color={view.color}
              material={bot.material}
              kind={view.state.kind}
              size={34}
              still
            />
          </button>
        </li>
      ))}
    </ul>
  );
}

/** A state in a word, for a face that has no card around it. */
function kindWord(view: HelperView): string {
  switch (view.state.kind) {
    case "queued":
      return t("helper.status.queued");
    case "starting":
      return t("helper.status.starting");
    case "working":
    case "retrying":
      return t("helper.status.working");
    case "silent":
      return t("helper.status.silent", { time: elapsed(view.state.silentMs ?? 0) });
    case "needs-you":
      return t("helper.status.needs");
    case "waits-bot":
    case "waiting":
      return t("helper.status.waiting");
    case "done":
      return t("helper.status.done");
    case "failed":
      return t("helper.status.failed");
    case "stopped":
      return t("helper.status.stopped");
    case "interrupted":
      return t("helper.status.interrupted");
  }
}

/**
 * The tally of ten or more, in words: "8 done · 3 working · 1 needs you · 1 failed". Only what is not zero. Read aloud it is
 * joined by commas, since a screen reader may say the dot.
 */
export function tally(
  counts: {
    done: number;
    working: number;
    needs: number;
    waits: number;
    failed: number;
    stopped: number;
    queued: number;
  },
  separator = " · ",
): string {
  const parts = [
    counts.done && t("team.count.done", { count: counts.done }),
    counts.working && t("team.count.working", { count: counts.working }),
    counts.needs && t("team.count.needs", { count: counts.needs }),
    counts.waits && t("team.count.waits", { count: counts.waits }),
    counts.queued && t("team.count.queued", { count: counts.queued }),
    counts.failed && t("team.count.failed", { count: counts.failed }),
    counts.stopped && t("team.count.stopped", { count: counts.stopped }),
  ].filter(Boolean);
  return parts.join(separator);
}

/** How long the team took, spelled out: "41 seconds", "2 minutes and 5 seconds", "1 hour and 2 minutes". */
function spelled(ms: number): string {
  const seconds = Math.max(1, Math.floor(ms / 1000));
  const minutes = Math.floor(seconds / 60);
  const hours = Math.floor(minutes / 60);
  return fmt.list(
    [
      hours && t("time.hours", { count: hours }),
      minutes % 60 && t("time.minutes", { count: minutes % 60 }),
      !hours && seconds % 60 && t("time.seconds", { count: seconds % 60 }),
    ].filter((part): part is string => !!part),
  );
}

/** The card after the bot answered: one line. "See" opens the team again in place. */
export function Receipt({
  bot,
  views,
  facts,
  open,
  onToggle,
  onOpen,
}: {
  bot: Bot;
  views: readonly HelperView[];
  facts: ReceiptFacts;
  open: boolean;
  onToggle: () => void;
  /** A click on a helper's face opens that helper's panel; the rest of the row shows the team. */
  onOpen?: (id: string, from?: Element) => void;
}) {
  const allDone = facts.done === facts.total;
  // The receipt's badge says how it went: something failed, you stopped it, or it all came back.
  const chip = facts.failed > 0 ? "failed" : facts.done === 0 ? "stopped" : "done";
  const title = allDone
    ? t("team.receipt.title", { count: facts.total })
    : facts.done === 0
      ? t("team.receipt.noneDone")
      : t("team.receipt.partial", { done: facts.done, total: facts.total });
  const sub = facts.failure
    ? facts.failure.reason
      ? t("team.receipt.failedAt", { name: facts.failure.name, reason: facts.failure.reason })
      : t("team.receipt.failedName", { name: facts.failure.name })
    : facts.cancelled > 0 && !allDone
      ? t("team.receipt.stopped", { count: facts.cancelled })
      : [
          facts.durationMs !== null ? spelled(facts.durationMs) : null,
          facts.tokens !== null
            ? t("team.receipt.tokens", {
                tokens: fmt.number(facts.tokens, { notation: "compact", maximumFractionDigits: 1 }),
              })
            : null,
        ]
          .filter(Boolean)
          .join(" · ");
  return (
    <button
      type="button"
      className="kin-ht-receipt-row"
      aria-expanded={open}
      aria-label={`${title}${sub ? `. ${sub}` : ""}. ${open ? t("team.receipt.hide") : t("team.receipt.show")}`}
      onClick={onToggle}
    >
      <span className="kin-ht-receipt-face">
        <Avatar
          shape={bot.shape}
          color={bot.color}
          material={bot.material}
          picture={bot.avatarImage}
          size={40}
          state={chip === "failed" ? "failed" : chip === "stopped" ? "sleeping" : "happy"}
          still
        />
        <FaceChip kind={chip} size={40} />
      </span>
      <span className="kin-ht-receipt-text">
        <b>{title}</b>
        {sub ? <small>{sub}</small> : null}
      </span>
      <span className="kin-ht-receipt-faces" data-many={views.length > 4 ? "" : undefined} aria-hidden="true">
        {views.map((view) => (
          // A face is a shortcut for the pointer: it opens that helper. The keyboard has the row (the team opens, and each card opens its panel).
          <span
            key={view.id}
            className="kin-ht-receipt-face-hit"
            data-helper-hit={view.id}
            title={view.name}
            onClick={
              onOpen
                ? (event) => {
                    event.stopPropagation();
                    onOpen(view.id, event.currentTarget.closest("button") ?? event.currentTarget);
                  }
                : undefined
            }
          >
            {view.state.kind === "done" ? (
              <Avatar shape={view.shape} color={view.color} material={bot.material} size={22} state="happy" still />
            ) : (
              <i className="kin-ht-ring" />
            )}
          </span>
        ))}
      </span>
      <span className="kin-ht-receipt-see">
        <span className="kin-ht-receipt-see-label">{open ? t("team.seeLess") : t("team.see")}</span>
        <ChevronDownIcon size={14} data-open={open ? "" : undefined} aria-hidden="true" />
      </span>
    </button>
  );
}
