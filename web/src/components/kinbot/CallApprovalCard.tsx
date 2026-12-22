// The card of an approval the gateway holds ("Acesso fino", section 48 of the design): one exact call of an app. The header
// and every label are Kinbot's; every value comes from the gateway's copy of the call and is drawn as plain text, never as
// markup, so nothing the bot or an app wrote can pass for the card's own words.
import { useEffect, useState } from "react";
import type { CallApprovalView, CallSubject, CallValue, FieldKind } from "../../../../shared/call-approvals.mts";
import {
  BanIcon,
  CircleAlertIcon,
  ClockIcon,
  HourglassIcon,
  LockIcon,
  ShieldAlertIcon,
  TriangleAlertIcon,
  XIcon,
} from "../../icons";
import { fmt, t } from "../../lib/i18n";
import {
  answerCall,
  blockedKey,
  dismissBlocked,
  loadCallApprovals,
  useCallApprovals,
} from "../../lib/kinbot/callApprovals";
import { useNow } from "../../lib/kinbot/useNow";
import { useApp } from "../../store";
import { Pill } from "../ui";
import { DrawnCheck } from "./OptionRow";
import { Receipt } from "./Receipt";
import { IconTile, RichBody, RichCard, RichFooter, RichHeader } from "./RichCard";
import { StatusFace } from "./StatusFace";

type ToolSubject = Extract<CallSubject, { kind: "tool" }>;

/** An amount as a person writes money; with no currency said, the number alone. */
export function amountText(amount: number, currency?: string, whole = false) {
  const digits = whole && Number.isInteger(amount) ? { minimumFractionDigits: 0 } : {};
  try {
    if (currency) return fmt.money(amount, currency, { ...digits, maximumFractionDigits: 8 });
  } catch {
    // A currency code Intl doesn't know is written beside the number.
    return `${currency} ${fmt.number(amount, { maximumFractionDigits: 8 })}`;
  }
  return fmt.number(amount, { minimumFractionDigits: 2, ...digits, maximumFractionDigits: 8 });
}

const valueText = (value: CallValue | null) =>
  value === null
    ? t("call.changed.none")
    : value.amount !== undefined
      ? amountText(value.amount, value.currency)
      : value.date
        ? fmt.date(new Date(`${value.date}T00:00:00Z`), "date", "UTC")
        : value.value;

function labelOf(kind: FieldKind | "other", path: string, subject: ToolSubject) {
  const leaf = path
    .split(".")
    .at(-1)!
    .replace(/\[\d+\]$/, "")
    .toLowerCase();
  switch (kind) {
    case "to":
      return t(leaf === "cc" ? "call.field.cc" : leaf === "bcc" ? "call.field.bcc" : "call.field.to");
    case "amount":
      return t("call.field.amount");
    case "when":
      return t(/due|vencimento/.test(leaf) ? "call.field.due" : "call.field.when");
    case "from":
      return t(subject.marks.includes("pays") ? "call.field.payWith" : "call.field.from");
    case "code":
      return t("call.field.code");
    default:
      return path;
  }
}

const recipientText = (recipient: string, others: number) =>
  others ? t("call.andMore", { recipient, count: others }) : recipient;

/** The amount that changed since the request before, when that is what did. */
const changedAmount = (subject: ToolSubject) =>
  subject.changed.find(
    (change) => change.kind === "amount" && change.before?.amount !== undefined && change.after?.amount !== undefined,
  );

function headOf(request: CallApprovalView, subject: ToolSubject) {
  const bot = request.bot.name;
  const plainTitle = subject.marks.includes("pays")
    ? t("call.title.pays", { bot })
    : subject.marks.includes("sends")
      ? t("call.title.sends", { bot })
      : subject.marks.includes("deletes")
        ? t("call.title.deletes", { bot })
        : t("call.title.write", { bot });
  const sub = t("call.sub", { app: subject.appName, tool: subject.toolTitle });
  if (!subject.changed.length || !subject.before) return { title: plainTitle, sub, changed: false };
  const amount = changedAmount(subject);
  const title = amount
    ? t("call.changed.amount", { before: valueText(amount.before), after: valueText(amount.after) })
    : t("call.changed.values");
  const why =
    subject.before !== "approved"
      ? t("call.changed.asked")
      : amount
        ? t("call.changed.approved", { before: valueText(amount.before) })
        : t("call.changed.approvedOther");
  return { title, sub: `${plainTitle} · ${subject.appName} · ${subject.toolTitle}. ${why}`, changed: true };
}

/** Every argument of the call, as the gateway wrote it. */
function Details({ subject, open }: { subject: ToolSubject; open: boolean }) {
  if (!subject.details.length) return null;
  return (
    <details className="kin-disclosure kin-call-details" open={open}>
      <summary>{t("call.details")}</summary>
      <dl className="kin-call-fields" data-mono="">
        {subject.details.map((row) => (
          <div key={row.path}>
            <dt>{row.path}</dt>
            <dd>{row.value}</dd>
          </div>
        ))}
      </dl>
    </details>
  );
}

/** The values of a call in plain words, what changed, then every argument. All of it is the gateway's copy of the call. */
function CallValues({ subject, open }: { subject: ToolSubject; open?: boolean }) {
  return (
    <>
      {(subject.times ?? 1) > 1 && <p className="kin-call-times">{t("call.times", { count: subject.times! })}</p>}
      {subject.changed.length > 0 && subject.before && (
        <div className="kin-call-changed">
          <strong>{t("call.changed.list")}</strong>
          <ul>
            {subject.changed.map((change) => (
              <li key={change.path}>
                <span>{labelOf(change.kind, change.path, subject)}: </span>
                <del>{valueText(change.before)}</del> → <ins>{valueText(change.after)}</ins>
              </li>
            ))}
          </ul>
        </div>
      )}
      {subject.fields.length > 0 && (
        <dl className="kin-call-fields">
          {subject.fields.map((field) => (
            <div key={`${field.kind}:${field.path}`} data-field={field.kind}>
              <dt>{labelOf(field.kind, field.path, subject)}</dt>
              <dd>{valueText(field)}</dd>
            </div>
          ))}
        </dl>
      )}
      {/* What is inside an e-mail sent whole is shown without being asked for. */}
      <Details
        subject={subject}
        open={open ?? (!subject.fields.length || subject.details.some((row) => row.path.includes("›")))}
      />
    </>
  );
}

/** "R$ 1.240,00 to AWS", or who did what in which app when the call says neither. */
function receiptOf(request: CallApprovalView, subject: ToolSubject) {
  const amount = subject.fields.find((field) => field.kind === "amount");
  const to = subject.fields.find((field) => field.kind === "to");
  const what = amount ? valueText(amount) : `${request.bot.name} · ${subject.appName} · ${subject.toolTitle}`;
  return to ? t("call.receipt.to", { what, to: to.value }) : what;
}

/** What the answered card leaves behind: who, when, and the values that were approved. */
function Settled({ request }: { request: CallApprovalView }) {
  const time = request.decidedAt ? fmt.date(new Date(request.decidedAt), "time") : "";
  const name = request.decidedBy?.trim();
  const approved = request.state === "approved" || request.state === "used";
  const title =
    request.state === "expired"
      ? t("call.expired.title")
      : approved
        ? name
          ? t("call.approved", { name, time })
          : t("call.approvedNoName", { time })
        : name
          ? t("call.denied", { name, time })
          : t("call.deniedNoName", { time });
  const { subject } = request;
  const summary =
    request.state === "expired"
      ? t("call.expired.text")
      : subject.kind === "tool"
        ? receiptOf(request, subject)
        : `${request.bot.name} · ${subject.title}`;
  return (
    <Receipt
      className="kin-approval kin-call"
      data-kin-trusted=""
      data-state={request.state}
      tone={approved ? "success" : "neutral"}
      icon={
        approved ? (
          <DrawnCheck size={18} />
        ) : request.state === "expired" ? (
          <HourglassIcon size={18} />
        ) : (
          <XIcon size={18} />
        )
      }
      title={title}
      subtitle={summary}
      details={subject.kind === "tool" ? <CallValues subject={subject} open /> : undefined}
    />
  );
}

export function CallApprovalCard({ request }: { request: CallApprovalView }) {
  const bot = useApp((state) => state.bots[request.bot.slug]);
  const offline = useApp((state) => state.offline);
  const [sending, setSending] = useState<"approve" | "deny" | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const pending = request.state === "pending";
  const now = useNow(pending, 15_000);
  const left = Math.ceil((Date.parse(request.expiresAt) - now) / 60_000);
  const out = pending && left <= 0;
  // Past its time the gateway says so on its own; asking again here shows it even if that word is lost.
  useEffect(() => {
    if (out) void loadCallApprovals();
  }, [out]);
  if (!pending) return <Settled request={request} />;
  const { subject } = request;
  if (subject.kind !== "tool") return null;
  const answer = (decision: "approve" | "deny", always = false) => {
    setSending(decision);
    setFailed(null);
    answerCall(request.id, decision, always)
      .catch((error: unknown) => setFailed(error instanceof Error ? error.message : t("call.failed")))
      .finally(() => setSending(null));
  };
  const busy = sending !== null || offline || !request.mayAnswer;
  const head = headOf(request, subject);
  const amount = head.changed ? changedAmount(subject)?.after : undefined;
  const limit = request.mayAlways ? subject.limit : null;
  const recipient = limit ? recipientText(limit.recipient, limit.others) : "";
  return (
    <RichCard
      aria-label={head.title}
      data-kin-trusted=""
      data-state="pending"
      data-call={request.id}
      tone="warn"
      color={bot?.color}
      waiting
      className="kin-approval kin-call"
    >
      <RichHeader
        tile={
          <IconTile bare={!!bot && !head.changed}>
            {head.changed ? (
              <TriangleAlertIcon size={20} aria-hidden="true" />
            ) : bot ? (
              <StatusFace bot={bot} status="waiting" size={38} badge={false} />
            ) : (
              <ShieldAlertIcon size={20} aria-hidden="true" />
            )}
          </IconTile>
        }
        title={head.title}
        subtitle={head.sub}
      />
      <RichBody>
        <CallValues subject={subject} />
        {failed && (
          <p role="alert" className="kin-call-failed">
            <CircleAlertIcon size={14} aria-hidden="true" /> {failed}
          </p>
        )}
      </RichBody>
      <RichFooter
        primaryFirst
        hint={
          <span className="kin-call-clock tabular" role="timer">
            <ClockIcon size={14} aria-hidden="true" />
            {left > 1 ? t("call.validFor", { minutes: left }) : t("call.validSoon")}
          </span>
        }
      >
        <button
          type="button"
          className="kin-approval-btn rich-primary kin-call-btn"
          disabled={busy}
          aria-busy={sending === "approve" || undefined}
          onClick={() => answer("approve")}
        >
          {sending === "approve"
            ? t("call.sending")
            : amount
              ? t("call.approveAmount", { amount: valueText(amount) })
              : t("call.approve")}
        </button>
        {limit && (
          <button
            type="button"
            className="kin-approval-btn rich-outline kin-call-btn"
            disabled={busy}
            title={t("call.alwaysHint", { tool: subject.toolTitle })}
            aria-describedby={`always-${request.id}`}
            onClick={() => answer("approve", true)}
          >
            {limit.max
              ? t("call.alwaysUpTo", { recipient, amount: amountText(limit.max.amount, limit.max.currency, true) })
              : t("call.always", { recipient })}
            <span id={`always-${request.id}`} className="sr-only">
              {t("call.alwaysHint", { tool: subject.toolTitle })}
            </span>
          </button>
        )}
        <button
          type="button"
          className="kin-approval-btn rich-outline kin-call-btn"
          disabled={busy}
          aria-busy={sending === "deny" || undefined}
          onClick={() => answer("deny")}
        >
          {sending === "deny" ? t("call.sending") : t("call.deny")}
        </button>
      </RichFooter>
      <p className="kin-call-lock">
        <LockIcon size={14} aria-hidden="true" />
        {t("call.changeAsks")}
      </p>
    </RichCard>
  );
}

/** The conversation whose approvals are drawn: a chat of the bot's, or a room. */
export type CallsPlace = { threadId: string | null } | { roomId: string };
/**
 * Whether a request belongs in this conversation: one it may have been asked from. One nobody can place is on Needs you and in the
 * bot's own chats, never in a room.
 */
const belongs = (request: CallApprovalView, place: CallsPlace) => {
  const from = request.from ?? [];
  return "roomId" in place
    ? from.some((one) => one.roomId === place.roomId)
    : !from.length || from.some((one) => one.threadId === place.threadId);
};

/**
 * The approvals of these bots asked from a conversation (all of them on Needs you, with both left out), and, where a call was refused
 * for lack of access, the way to open it.
 */
export function CallRequests({
  bots,
  place,
  onOpenAccess,
}: {
  bots?: readonly string[];
  place?: CallsPlace;
  onOpenAccess?: (slug: string) => void;
}) {
  const requests = useCallApprovals((state) => state.requests);
  const blocked = useCallApprovals((state) => state.blocked);
  const dismissed = useCallApprovals((state) => state.dismissed);
  useEffect(() => void loadCallApprovals(), []);
  const mine = requests.filter(
    (request) => (!bots || bots.includes(request.bot.slug)) && (!place || belongs(request, place)),
  );
  const refused = blocked.filter(
    (call) => (bots?.includes(call.bot.slug) ?? false) && !dismissed.includes(blockedKey(call)),
  );
  if (!mine.length && !refused.length) return null;
  return (
    <div className="kin-calls" role="group" aria-label={t("call.list")}>
      {mine.map((request) => (
        <CallApprovalCard key={request.id} request={request} />
      ))}
      {onOpenAccess &&
        refused.map((call) => (
          <div key={blockedKey(call)} className="kin-call-blocked kf-card" data-kin-trusted="" role="status">
            <span aria-hidden="true" className="kin-call-blocked-icon">
              <BanIcon size={18} />
            </span>
            <span className="kin-call-blocked-copy">
              <strong>{t("call.blocked.title", { bot: call.bot.name, tool: call.toolTitle })}</strong>
              <span>{t("call.blocked.text")}</span>
            </span>
            <span className="kin-call-blocked-actions">
              <Pill variant="soft" onClick={() => onOpenAccess(call.bot.slug)}>
                {t("call.blocked.open")}
              </Pill>
              <Pill variant="ghost" onClick={() => dismissBlocked(call)}>
                {t("call.dismiss")}
              </Pill>
            </span>
          </div>
        ))}
    </div>
  );
}
