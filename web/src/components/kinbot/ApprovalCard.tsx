// The approval card of a conversation, a room and Needs you: it reads the request (T3's item and its runtime request), says
// how the person's answer goes out (once, and only for the request they were shown) and hands the drawing to ApprovalFrame.
import { useState } from "react";
import { t } from "../../lib/i18n";
import { botOfProject } from "../../lib/kinbot/access";
import { sameApproval } from "../../lib/kinbot/approvalGuard";
import { describeScope, useApprovalRules } from "../../lib/kinbot/approvalRules";
import { staleKind } from "../../lib/kinbot/staleRequests";
import { approvalAnchor } from "../../lib/kinbot/toolCall"; // a call waiting on this card scrolls to it
import { approvalDecision, approvalOptions, requestStatus, type ApprovalDecision } from "../../lib/runtimeRequests";
import type { Entry } from "../../lib/transcript";
import { respondRequest, toast, useApp } from "../../store";
import { AlwaysForBot } from "./AccessLevel";
import { ApprovalFrame, type ApprovalOutcome } from "./ApprovalFrame";
import { ResponseError, ResponseHint, useRequestResponse } from "./requestResponse";
import { StaleRequest } from "./StaleRequest";
import { useNow } from "./WorkLog";

const kindLabel = (kind: string) =>
  kind === "command" ||
  kind === "file-change" ||
  kind === "file-read" ||
  kind === "permission" ||
  kind === "mcp-elicitation"
    ? t(`approval.kind.${kind}`)
    : undefined;

type ApprovalProps = {
  entry: Extract<Entry, { kind: "approval" }>;
  threadId: string;
  /** (#226) The helper that asks: the title names it and its own words stay out of this card (see ApprovalFrame). */
  asker?: string;
  /** The panel draws a card the conversation draws too: it leaves out the element id the other one owns. */
  anchor?: false;
};
export function ApprovalCard(props: ApprovalProps) {
  return (
    <ApprovalRequestCard key={`${props.threadId}:${props.entry.item.id}:${props.entry.item.requestId}`} {...props} />
  );
}

function ApprovalRequestCard({ entry, threadId, asker, anchor }: ApprovalProps) {
  const { item, request } = entry;
  const status = requestStatus(item, request);
  const pending = status === "pending";
  const response = useRequestResponse(pending);
  const offline = useApp((state) => state.offline); // An approval is never queued, so it can't be answered while T3 can't be reached
  const bot = useApp((state) => botOfProject(state.bots, state.threads[threadId]?.projectId));
  const updatedAt = useApp((state) => state.threads[threadId]?.updatedAt);
  const requestId = request?.id ?? item.requestId;
  const gateway = useApprovalRules((state) => state.decisions[requestId]); // (#62) What the gateway answered with a rule
  const now = useNow(pending, 60_000);
  const decided = approvalDecision(item, request);
  const options = approvalOptions(item.options);
  const outcome: ApprovalOutcome =
    gateway?.effect === "never"
      ? "blocked-never"
      : gateway?.effect === "allow"
        ? "allowed-rule"
        : status === "expired"
          ? "expired"
          : status === "cancelled" || decided === "cancel"
            ? "cancelled"
            : status === "unavailable"
              ? "unavailable"
              : decided === "decline"
                ? "declined"
                : decided
                  ? "approved"
                  : "resolved";
  // Which answer went out, whatever started it (a button, a key, the Always menu), so only that button says "Sending".
  const [sent, setSent] = useState<ApprovalDecision | null>(null);
  // (#63) The answer goes out for the request the person was shown. If T3 changed what it asks since, nothing is sent.
  const act = (decision: ApprovalDecision) => {
    setSent(decision);
    return response.send(async () => {
      if (!sameApproval(item, useApp.getState().threadData[threadId]?.items[item.id])) {
        toast(t("card.changed"));
        throw new Error("The request changed"); // i18n-ok: never shown
      }
      await respondRequest(threadId, requestId, decision);
    });
  };
  const stale = staleKind(request, request?.createdAt ?? item.startedAt, now);
  const staleOnCard = stale ?? (status === "unavailable" ? "dead" : null);
  return (
    // The card is drawn by ApprovalFrame; the request, its response and what each button sends stay here
    <ApprovalFrame
      threadId={threadId}
      asker={asker}
      anchor={anchor === false ? undefined : approvalAnchor(item.id)}
      requestKind={item.requestKind}
      title={item.title || kindLabel(item.requestKind)}
      reason={item.reason}
      command={item.prompt}
      wrapAnywhere={item.requestKind === "command" && item.nativeItemRef?.driver === "antigravity"}
      pending={pending}
      outcome={outcome}
      options={options}
      disabled={response.disabled || offline}
      offline={offline}
      sent={sent}
      onAct={act}
      always={
        <AlwaysForBot
          threadId={threadId}
          item={item}
          answer={(decision) => act(decision)}
          disabled={response.disabled || offline}
        />
      }
      hint={
        pending && (response.state === "submitting" || response.state === "submitted") ? (
          <ResponseHint pending={pending} state={response.state} />
        ) : undefined
      }
      error={<ResponseError pending={pending} state={response.state} />}
      expiresAt={
        typeof item.expiresAt === "string" ? item.expiresAt : undefined
      } /* "expires in 28 min" when T3 sends a time */
      ruleNote={
        gateway?.effect === "never" ? (
          <>
            {t("card.rule.never")}
            {gateway.scope ? <>: {describeScope(gateway.scope)}</> : null}.{" "}
            {t("card.rule.neverTold", { bot: bot?.name ?? t("approval.theBot") })}
          </>
        ) : gateway?.effect === "allow" ? (
          <>
            {t("card.rule.allow")}
            {gateway.scope ? <>: {describeScope(gateway.scope)}</> : null}.
          </>
        ) : null
      }
      levelNote={
        gateway?.effect === "level" ? <>{t("card.rule.level", { bot: bot?.name ?? t("card.theBot") })}</> : null
      }
      old={
        staleOnCard && bot ? (
          <StaleRequest
            kind={staleOnCard}
            botName={bot.name}
            waitedMs={Math.max(0, now - Date.parse(request?.createdAt ?? item.startedAt ?? ""))}
            threadId={threadId}
            at={updatedAt}
          />
        ) : null
      }
    />
  );
}
