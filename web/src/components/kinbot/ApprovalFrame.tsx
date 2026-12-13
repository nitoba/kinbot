// The look of an approval card (frame 01 · Conversation; on a phone, frame 02; board 27 · Requests · Cards): amber while it
// waits on you, the bot's face and "Atlas wants to run a command", the command in an inset panel, then the decisions, and
// once answered one receipt row with the command a click away. Under the seal there is only the request: who asks, what for, and the exact command or file. What the bot or a helper wrote to
// justify it is drawn above the card by ApprovalCard (#226). This file only draws; Cards.tsx still owns the request,
// the response lifecycle and what each button sends (respondRequest).
import { t } from "../../lib/i18n";
import { clsx } from "clsx";
import {
  BanIcon,
  CheckIcon,
  CircleAlertIcon,
  ClockIcon,
  ShieldAlertIcon,
  ShieldCheckIcon,
  WifiOffIcon,
  XIcon,
} from "../../icons";
import { type ReactNode, useContext, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { expiryState } from "../../../../shared/approval-expiry.mts";
import { approvalTitle, expiresLabel, optionLabel, optionRole } from "../../lib/kinbot/approvalCard";
import { useEnterApproves } from "../../lib/kinbot/useEnterApproves";
import { botOfProject } from "../../lib/kinbot/access";
import type { ApprovalDecision, ApprovalOption } from "../../lib/runtimeRequests";
import { useApp } from "../../store";
import { needsHold, type HoldPhase } from "../../lib/kinbot/holdToApprove";
import { Avatar } from "../Avatar";
import { HoldApprove } from "./HoldApprove";
import { ApprovalKeys, ApprovalSlot, EnterApproves } from "./approvalKeys";
import { DrawnCheck } from "./OptionRow";
import { Receipt } from "./Receipt";
import { RequestSeal } from "./RequestSeal";
import { CopyButton, IconTile, InsetPanel, RichBody, RichCard, RichFooter, RichHeader, Settle } from "./RichCard";
import { Spinner } from "./Shimmer";
import { StatusFace } from "./StatusFace";
import { Strip } from "./Strip";
import { useNow } from "./WorkLog";

/** How a request ended, for the receipt it leaves. */
export type ApprovalOutcome =
  "approved" | "declined" | "allowed-rule" | "blocked-never" | "expired" | "cancelled" | "unavailable" | "resolved";

const RECEIPT_TONE = {
  approved: "success",
  declined: "neutral",
  "allowed-rule": "success",
  "blocked-never": "danger",
  expired: "neutral",
  cancelled: "neutral",
  unavailable: "neutral",
  resolved: "neutral",
} as const;

function receiptTitle(outcome: ApprovalOutcome, requestKind: string | undefined) {
  const command = requestKind === "command";
  switch (outcome) {
    case "approved":
      return t(command ? "receipt.command.approved" : "receipt.request.approved");
    case "declined":
      return t(command ? "receipt.command.declined" : "receipt.request.declined");
    case "allowed-rule":
      return t("receipt.allowedRule");
    case "blocked-never":
      return t("receipt.blockedNever");
    case "expired":
      return t("receipt.expired");
    case "cancelled":
      return t("receipt.cancelled");
    case "unavailable":
      return t("receipt.unavailable");
    default:
      return t("receipt.resolved");
  }
}

function ReceiptIcon({ outcome }: { outcome: ApprovalOutcome }) {
  switch (outcome) {
    case "approved":
    case "resolved":
      return <DrawnCheck size={18} />;
    case "allowed-rule":
      return <ShieldCheckIcon size={18} />;
    case "blocked-never":
      return <BanIcon size={18} />;
    case "expired":
      return <ClockIcon size={18} />;
    case "unavailable":
      return <CircleAlertIcon size={18} />;
    default:
      return <XIcon size={18} />;
  }
}

export function ApprovalFrame({
  threadId,
  requestKind,
  command,
  wrapAnywhere,
  pending,
  outcome,
  options,
  disabled,
  offline,
  sent,
  onAct,
  always,
  hint,
  error,
  expiresAt,
  ruleNote,
  levelNote,
  old,
  anchor,
  byHelper = false,
}: {
  threadId: string;
  /** A helper of the bot asks: "A helper of Atlas wants to…". The name it gave itself is outside the seal. */
  byHelper?: boolean;
  /** The element id the card wears, so a call waiting on it can scroll here ("See below"). */
  anchor?: string;
  requestKind: string | undefined;
  command: string | undefined;
  /** A command an agent sends unbroken (Antigravity) wraps at any character. */
  wrapAnywhere?: boolean;
  pending: boolean;
  /** How it ended; the receipt is drawn from it once the request stops waiting. */
  outcome: ApprovalOutcome;
  options: ApprovalOption[];
  disabled: boolean;
  /** T3 can't be reached. Answers are never queued (DESIGN.md, 2026-12-04), so `disabled` is already true: this says why. */
  offline?: boolean;
  /** Which answer is on its way (from whatever started it: a button, a key, the Always menu): only its button says "Sending". */
  sent: ApprovalDecision | null;
  onAct: (decision: ApprovalDecision) => Promise<boolean>;
  /** The "Always" control (Always allow, Never allow, Full access: only here, never on a line of their own). */
  always: ReactNode;
  /** What the footer says in place of the expiry while the answer goes out. */
  hint?: ReactNode;
  /** The red line when the answer didn't go out. */
  error?: ReactNode;
  /** When the request stops waiting, if T3 says: "expires in 28 min" at the row's start. */
  expiresAt?: string | null;
  /** (#62) What the gateway answered for the person, in words ("Blocked by your Never rule: ..."). Shown once it answered. */
  ruleNote?: ReactNode;
  /** Why it was answered without asking (the bot's access level). It is the reason the person looks for on the receipt, so it
   * stays on the row, not behind Show. */
  levelNote?: ReactNode;
  /** (#63) The card has waited so long the bot may have moved on; says so and offers Dismiss. */
  old?: ReactNode;
}) {
  const bot = useApp((state) => botOfProject(state.bots, state.threads[threadId]?.projectId));
  const helperOf = bot ? t("approval.helperOf", { bot: bot.name }) : t("approval.aHelper");
  const headline = approvalTitle(byHelper ? helperOf : bot?.name, requestKind);
  const keys = useContext(ApprovalKeys);
  const slot = useContext(ApprovalSlot);
  const latest = useRef({ onAct, disabled });
  useEffect(() => {
    latest.current = { onAct, disabled };
  });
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
  // (#63) The time left ticks every 10 s inside the last minutes, and turns to the warning colour with a sentence, not only a colour.
  const now = useNow(pending && !!expiresAt, 10_000);
  const expires = pending ? expiresLabel(expiresAt, now) : null;
  const expiry = pending ? expiryState(expiresAt, now) : "none";
  const sending = disabled && !offline && !!hint;
  const sendingThis = (option: ApprovalOption) => sending && sent === option.decision;
  // (#301) Every approval but a file's: a finger holds to approve, and the bot's face follows the hold.
  const hold = pending && needsHold(requestKind);
  const [holdPhase, setHoldPhase] = useState<HoldPhase>("idle");
  // The main button's words, the same whether a finger must hold it or not: the check in the phone's bar, the ↵ where it works.
  const yesContent = (option: ApprovalOption) => (
    <>
      {slot && <CheckIcon size={17} aria-hidden="true" />}
      {optionLabel(option, options.indexOf(option), requestKind)}
      {((keys && pending && noDecision) || (enterHint && !disabled)) && (
        <kbd aria-hidden="true" className="kin-approval-key ml-1 max-sm:hidden">
          ↵
        </kbd>
      )}
    </>
  );
  const sendingContent = (
    <>
      <Spinner size={13} />
      {t("request.sending")}
    </>
  );
  const button = (option: ApprovalOption, index: number) => {
    const role = optionRole(option, options.indexOf(option));
    if (hold && role === "yes")
      return (
        <div
          key={`${option.decision}:${index}`}
          data-primary=""
          data-role-slot={role}
          className={clsx("min-w-0", slot && "w-full")}
        >
          <HoldApprove
            decision={option.decision}
            label={yesContent(option)}
            disabled={disabled}
            busy={sendingThis(option) ? sendingContent : undefined}
            approve={() => void onAct(option.decision)}
            onPhase={setHoldPhase}
            className={clsx(
              "kin-approval-btn inline-flex h-9 items-center justify-center gap-1.5 rounded-[10px] px-4 text-[13px] font-semibold disabled:opacity-50 max-sm:h-12 max-sm:w-full max-sm:text-[15px]",
              slot && "h-12 w-full text-[15px]",
              "rich-primary",
            )}
          />
          {option.warning && <div className="mt-1 max-w-48 text-[12px] text-muted">{option.warning}</div>}
        </div>
      );
    return (
      <div
        key={`${option.decision}:${index}`}
        data-primary={role === "yes" ? "" : undefined}
        data-role-slot={role}
        className={clsx("min-w-0", slot && "w-full")}
      >
        <button
          type="button"
          disabled={disabled}
          aria-busy={sendingThis(option) ? true : undefined}
          data-decision={option.decision}
          data-role={role}
          onClick={() => void onAct(option.decision)}
          className={clsx(
            "kin-approval-btn inline-flex h-9 items-center justify-center gap-1.5 rounded-[10px] px-4 text-[13px] font-semibold disabled:opacity-50 max-sm:h-12 max-sm:w-full max-sm:text-[15px]",
            slot && "h-12 w-full text-[15px]",
            role === "yes" && "rich-primary",
            role === "no" && "rich-outline",
            role === "other" && "rich-soft font-medium",
          )}
        >
          {sendingThis(option)
            ? sendingContent
            : role === "yes"
              ? yesContent(option)
              : optionLabel(option, options.indexOf(option), requestKind)}
        </button>
        {option.warning && <div className="mt-1 max-w-48 text-[12px] text-muted">{option.warning}</div>}
      </div>
    );
  };
  // On the Needs you page on a phone the decisions sit in the page's bottom bar, not in the card. The bar is outside the
  // card, so the block wears the card's tokens (the amber) itself: without them Approve has no fill.
  const bar =
    slot &&
    pending &&
    createPortal(
      <div data-kin-trusted="" data-tone="warn" className="rich-tokens flex flex-col gap-2.5">
        {yes.map(button)}
        <div className="grid grid-cols-2 gap-2.5 [&>div>button]:w-full [&>div>button]:justify-center [&>div>button]:min-h-12">
          {no.map(button)}
          <div>{always}</div>
        </div>
        {other.map(button)}
      </div>,
      slot,
    );
  const isCommand = requestKind === "command";
  const commandPanel = command ? (
    <InsetPanel
      label={t(isCommand ? "request.command" : "request.body")}
      action={<CopyButton text={command} label={t(isCommand ? "request.copy" : "request.copyBody")} />}
    >
      <pre style={wrapAnywhere ? { overflowWrap: "anywhere" } : undefined} className="kin-approval-command">
        {command}
      </pre>
    </InsetPanel>
  ) : null;
  const key = pending ? "pending" : "resolved";
  if (!pending) {
    const firstLine = command?.split("\n")[0];
    return (
      <Settle stateKey={key}>
        <Receipt
          id={anchor}
          aria-label={headline}
          data-kin-trusted="" // #118: a theme's CSS never reaches an approval card
          data-state="resolved"
          className="kin-approval"
          tone={RECEIPT_TONE[outcome]}
          icon={<ReceiptIcon outcome={outcome} />}
          title={receiptTitle(outcome, requestKind)}
          subtitle={firstLine}
          note={
            levelNote || old ? (
              <>
                {levelNote && (
                  <Strip role="status" data-level-note="" className="kin-approval-level-note">
                    {levelNote}
                  </Strip>
                )}
                {old}
              </>
            ) : undefined
          }
          details={
            commandPanel || ruleNote ? (
              <>
                {commandPanel}
                {ruleNote && (
                  <Strip role="status" data-rule-note="" className="kin-approval-rule-note">
                    {ruleNote}
                  </Strip>
                )}
              </>
            ) : undefined
          }
        />
      </Settle>
    );
  }
  const hasFooter = !!(slot || expires || expiry === "expired" || hint) || yes.length + no.length + other.length > 0;
  return (
    <Settle stateKey={key}>
      <RichCard
        id={anchor}
        aria-label={headline}
        data-kin-trusted="" // #118: a theme's CSS never reaches an approval card
        data-state="pending"
        tone="warn"
        color={bot?.color}
        waiting
        className="kin-approval"
      >
        <RichHeader
          tile={
            <IconTile bare={!!bot}>
              {bot && hold && holdPhase !== "idle" ? (
                <Avatar
                  shape={bot.shape}
                  color={bot.color}
                  material={bot.material}
                  picture={bot.avatarImage}
                  size={38}
                  state={holdPhase === "done" ? "happy" : "excited"}
                />
              ) : bot ? (
                <StatusFace bot={bot} status="waiting" size={38} badge={false} />
              ) : (
                <ShieldAlertIcon size={20} aria-hidden="true" />
              )}
            </IconTile>
          }
          title={headline}
          aside={<RequestSeal />}
        />
        <RichBody>
          {commandPanel}
          {offline && (
            <Strip tone="warn" role="status" icon={<WifiOffIcon size={14} />} className="kin-approval-offline">
              {t("approval.offline")}
            </Strip>
          )}
          {error}
          {old}
          {bar}
        </RichBody>
        {hasFooter && (
          <RichFooter
            primaryFirst
            seal={<RequestSeal />}
            hint={
              hint ??
              (expires ? (
                <span
                  role="status"
                  data-expiry={expiry}
                  data-soon={expiry === "soon" ? "" : undefined}
                  className={clsx(
                    "tabular inline-flex items-center gap-2",
                    expiry === "soon" && "kin-expiry-soon font-medium text-warn-text",
                  )}
                >
                  <ClockIcon size={14} aria-hidden="true" />
                  {expires}
                  {expiry === "soon" && ` · ${t("approval.answerSoon")}`}
                </span>
              ) : expiry === "expired" ? (
                <span role="status" data-expiry="expired" className="font-medium text-danger-text">
                  {t("approval.expired")}
                </span>
              ) : undefined)
            }
          >
            {!slot && (
              <>
                {yes.map(button)}
                {no.map(button)}
                {other.map(button)}
                <div data-always="" className="min-w-0">
                  {always}
                </div>
              </>
            )}
          </RichFooter>
        )}
      </RichCard>
    </Settle>
  );
}
