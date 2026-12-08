// fork: the look of an approval card (frame 01 · Conversation; on a phone, frame 02): amber while it waits on you, the
// bot's face and "Atlas wants to run a command", the command in a mono band, then the decisions. This file only draws;
// Cards.tsx still owns the request, the response lifecycle and what each button sends (respondRequest).
import { clsx } from "clsx";
import { Check, ShieldAlert } from "lucide-react";
import { type ReactNode, useContext, useEffect, useRef } from "react";
import { createPortal } from "react-dom";
import { expiryState } from "../../../../shared/fork-approval-expiry.mts";
import { approvalTitle, expiresLabel, optionLabel, optionRole } from "../../lib/fork/approvalCard";
import { useEnterApproves } from "../../lib/fork/useEnterApproves";
import { botOfProject } from "../../lib/fork/access";
import type { ApprovalDecision, ApprovalOption } from "../../lib/runtimeRequests";
import { useApp } from "../../store";
import { ApprovalKeys, ApprovalSlot, EnterApproves } from "./approvalKeys";
import { StatusFace } from "./StatusFace";
import { useNow } from "./WorkLog";

export function ApprovalFrame({
  threadId,
  requestKind,
  title,
  reason,
  command,
  wrapAnywhere,
  pending,
  statusLabel,
  options,
  disabled,
  offline,
  onAct,
  always,
  feedback,
  expiresAt,
  rule,
  ruleNote,
  old,
  anchor,
}: {
  threadId: string;
  /** The element id the card wears, so a call waiting on it can scroll here ("See below"). */
  anchor?: string;
  requestKind: string | undefined;
  /** What T3 titled the request ("Run `git revert`"): shown when the card has nothing else to say. */
  title: string | undefined;
  reason: string | undefined;
  command: string | undefined;
  /** A command an agent sends unbroken (Antigravity) wraps at any character. */
  wrapAnywhere?: boolean;
  pending: boolean;
  statusLabel: string;
  options: ApprovalOption[];
  disabled: boolean;
  /** T3 can't be reached. Answers are never queued (DESIGN.md, 2026-12-04), so `disabled` is already true: this says why. */
  offline?: boolean;
  onAct: (decision: ApprovalDecision) => Promise<boolean>;
  /** The "Always for <bot>" control. */
  always: ReactNode;
  feedback: ReactNode;
  /** When the request stops waiting, if T3 says: "expires in 28 min" at the row's end. */
  expiresAt?: string | null;
  /** fork (#62): the scope the card would remember, with "Always allow" and "Never allow". Shown while the card waits. */
  rule?: ReactNode;
  /** fork (#62): what the gateway answered for the person, in words ("Blocked by your Never rule: ..."). Shown once it answered. */
  ruleNote?: ReactNode;
  /** fork (#63): the card has waited so long the bot may have moved on; says so and offers Dismiss. */
  old?: ReactNode;
}) {
  const bot = useApp((state) => botOfProject(state.bots, state.threads[threadId]?.projectId));
  const headline = approvalTitle(bot?.name, requestKind);
  const keys = useContext(ApprovalKeys);
  const slot = useContext(ApprovalSlot);
  const latest = useRef({ onAct, disabled });
  useEffect(() => {
    latest.current = { onAct, disabled };
  });
  const subtitle = reason || (command ? "" : title);
  const yes = options.filter((option, index) => optionRole(option, index) === "yes");
  const no = options.filter((option, index) => optionRole(option, index) === "no");
  const other = options.filter((option, index) => optionRole(option, index) === "other");
  const yesDecision = yes[0]?.decision;
  const noDecision = no[0]?.decision;
  const noLabel = no[0] ? optionLabel(no[0], options.indexOf(no[0]), requestKind) : null;
  // A page that owns the keys gets the two answers while the card waits; the card's own state still guards them.
  useEffect(() => {
    if (!keys || !pending || !yesDecision) return;
    const answer = (decision: ApprovalDecision) => async () =>
      !latest.current.disabled && (await latest.current.onAct(decision));
    keys({
      approve: () => void answer(yesDecision)(),
      decline: noDecision && noLabel ? { label: noLabel, send: answer(noDecision) } : null,
    });
    return () => keys(null);
  }, [keys, pending, yesDecision, noDecision, noLabel]);
  // The conversation has no page to own the keys: ↵ approves here while this is the only card waiting.
  const inConversation = useContext(EnterApproves);
  const enterHint = useEnterApproves(inConversation && !keys && pending && !!yesDecision && !!noDecision, () => {
    if (!latest.current.disabled && yesDecision) void latest.current.onAct(yesDecision);
  });
  // fork (#63): the time left ticks every 10 s inside the last minutes, and turns to the warning colour with a sentence, not only a colour.
  const now = useNow(pending && !!expiresAt, 10_000);
  const expires = pending ? expiresLabel(expiresAt, now) : null;
  const expiry = pending ? expiryState(expiresAt, now) : "none";
  const button = (option: ApprovalOption, index: number) => {
    const role = optionRole(option, options.indexOf(option));
    return (
      <div key={`${option.decision}:${index}`} className={clsx("min-w-0", role !== "other" && "max-sm:flex-1")}>
        <button
          type="button"
          disabled={disabled}
          data-decision={option.decision}
          data-role={role}
          onClick={() => void onAct(option.decision)}
          className={clsx(
            "kin-approval-btn inline-flex h-9 items-center justify-center rounded-lg px-4 text-[13px] font-semibold disabled:opacity-50",
            slot && "h-12 w-full gap-2 text-[15px]",
            role === "yes" && "bg-warn text-on-warn max-sm:h-12 max-sm:w-full max-sm:text-[15px]",
            role === "no" && "border border-line-strong bg-fill-1 text-fg max-sm:h-12 max-sm:w-full max-sm:text-[15px]",
            role === "other" && "bg-fill-1 font-medium text-muted hover:text-fg",
          )}
        >
          {slot && role === "yes" && <Check size={17} aria-hidden="true" />}
          {optionLabel(option, options.indexOf(option), requestKind)}
          {((keys && pending && noDecision) || (enterHint && !disabled)) && role === "yes" && (
            <kbd aria-hidden="true" className="kin-approval-key ml-2 max-sm:hidden">
              ↵
            </kbd>
          )}
        </button>
        {option.warning && <div className="mt-1 max-w-48 text-[12px] text-muted">{option.warning}</div>}
      </div>
    );
  };
  // On the Needs you page on a phone the decisions sit in the page's bottom bar, not in the card.
  const bar =
    slot &&
    pending &&
    createPortal(
      <div data-kin-trusted="" className="flex flex-col gap-2.5">
        {yes.map(button)}
        <div className="grid grid-cols-2 gap-2.5 [&>div>button]:w-full [&>div>button]:justify-center [&>div>button]:min-h-12">
          {no.map(button)}
          <div>{always}</div>
        </div>
        {other.map(button)}
      </div>,
      slot,
    );
  return (
    <section
      id={anchor}
      aria-label={headline}
      data-kin-trusted="" // #118: a theme's CSS never reaches an approval card
      data-state={pending ? "pending" : "resolved"}
      className={clsx(
        "kin-approval fade-up my-2 w-full max-w-[674px] overflow-hidden rounded-[14px] border",
        pending ? "border-warn bg-card" : "border-line bg-card",
      )}
    >
      <header className={clsx("flex items-center gap-3 px-3.5 py-2.5", pending && "bg-warn-bg")}>
        {bot ? (
          <StatusFace bot={bot} status={pending ? "waiting" : "idle"} size={28} badge={false} />
        ) : (
          <ShieldAlert size={18} className="text-warn" aria-hidden="true" />
        )}
        <div className="min-w-0 flex-1">
          <h3 className="truncate text-[14px] font-semibold text-fg">{headline}</h3>
          {subtitle && <p className="truncate text-[12.5px] text-muted">{subtitle}</p>}
        </div>
        {!pending && <span className="shrink-0 text-[12.5px] text-muted">{statusLabel}</span>}
      </header>
      {command && (
        <pre
          style={wrapAnywhere ? { overflowWrap: "anywhere" } : undefined}
          className="kin-approval-command max-h-48 overflow-auto border-y border-line bg-fill-1 px-3.5 py-2 font-mono text-[12.5px] whitespace-pre-wrap"
        >
          {requestKind === "command" && <span className="text-muted">$ </span>}
          {command}
        </pre>
      )}
      {pending && offline && (
        <p role="status" className="kin-approval-offline px-3.5 pt-2.5 text-[12.5px] text-warn-text">
          Can't reach T3 Code. Approve when it's back: answers aren't queued.
        </p>
      )}
      {!pending && ruleNote && (
        <p
          role="status"
          data-rule-note=""
          className="kin-approval-rule-note border-t border-line px-3.5 py-2 text-[12.5px] text-muted"
        >
          {ruleNote}
        </p>
      )}
      {bar}
      {old}
      {pending && !slot && (
        <div className="flex flex-wrap items-center gap-2 px-3 py-3 max-sm:gap-2.5">
          <div className="flex min-w-0 flex-wrap items-start gap-2 max-sm:w-full max-sm:flex-nowrap">
            {yes.map(button)}
            {no.map(button)}
          </div>
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            {other.map(button)}
            {always}
          </div>
          {expires && (
            <span
              role="status"
              data-expiry={expiry}
              className={clsx(
                "tabular ml-auto shrink-0 text-[12px]",
                expiry === "soon" ? "kin-expiry-soon font-medium text-warn-text" : "text-muted",
              )}
            >
              {expires}
              {expiry === "soon" && " · answer soon"}
            </span>
          )}
          {expiry === "expired" && (
            <span
              role="status"
              data-expiry="expired"
              className="ml-auto shrink-0 text-[12px] font-medium text-danger-text"
            >
              Expired. T3 may not take an answer now.
            </span>
          )}
        </div>
      )}
      {pending && !slot && rule}
      {feedback}
    </section>
  );
}
