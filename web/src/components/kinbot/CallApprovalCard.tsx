// The card of an approval the gateway holds ("Acesso fino", section 48 of the design): one exact call of an app. The header
// and every label are Kinbot's; every value comes from the gateway's copy of the call and is drawn as plain text, never as
// markup, so nothing the bot or an app wrote can pass for the card's own words.
import { useEffect, useState } from "react";
import type { CallApprovalView, CallSubject } from "../../../../shared/call-approvals.mts";
import { BanIcon, CircleAlertIcon, ClockIcon, HourglassIcon, LockIcon, ShieldAlertIcon, XIcon } from "../../icons";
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

const titleOf = (request: CallApprovalView, subject: ToolSubject) => {
  const bot = request.bot.name;
  if (subject.marks.includes("pays")) return t("call.title.pays", { bot });
  if (subject.marks.includes("sends")) return t("call.title.sends", { bot });
  if (subject.marks.includes("deletes")) return t("call.title.deletes", { bot });
  return t("call.title.write", { bot });
};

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
        ? `${request.bot.name} · ${subject.appName} · ${subject.toolTitle}`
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

/** The values of a call in plain words, then every argument. */
export function CallValues({ subject, open }: { subject: ToolSubject; open?: boolean }) {
  return (
    <>
      {(subject.times ?? 1) > 1 && <p className="kin-call-times">{t("call.times", { count: subject.times! })}</p>}
      <Details subject={subject} open={open ?? !subject.fields.length} />
    </>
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
  const title = titleOf(request, subject);
  return (
    <RichCard
      aria-label={title}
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
          <IconTile bare={!!bot}>
            {bot ? <StatusFace bot={bot} status="waiting" size={38} badge={false} /> : <ShieldAlertIcon size={20} />}
          </IconTile>
        }
        title={title}
        subtitle={t("call.sub", { app: subject.appName, tool: subject.toolTitle })}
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
          {sending === "approve" ? t("call.sending") : t("call.approve")}
        </button>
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
