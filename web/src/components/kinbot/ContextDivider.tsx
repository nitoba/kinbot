// What summarizing leaves in the chat (#65): "Summarized here · 168k → 12k" on a line, with "See summary" when T3 kept
// the summary's text, and the two rows that link chats ("Continued from …" at the top of the new chat, "Continued in …"
// under the last message of the old one). All history stays above the divider; the divider folds open when it arrives.
import { ArrowLeftIcon, ArrowRightIcon, SparklesIcon } from "../../icons";
import { useEffect, useState } from "react";
import { loadChatLinks, useChatLinks } from "../../lib/kinbot/chatLinks";
import { tokensLabel } from "../../lib/kinbot/contextUsage";
import type { Bot } from "../../lib/types";
import { selectThread, useApp } from "../../store";
import { t } from "../../lib/i18n";

export function ContextDivider({
  before,
  after,
  summary,
}: {
  before: number | null;
  after: number | null;
  summary: string | null;
}) {
  const [shown, setShown] = useState(false);
  const counts =
    before !== null && after !== null
      ? ` · ${tokensLabel(before)} → ${tokensLabel(after)}`
      : after !== null
        ? t("ctx.tokensNow", { tokens: tokensLabel(after) })
        : "";
  return (
    <div className="kin-ctx-divider" role="separator" aria-label={t("ctx.summarized", { counts })}>
      <div className="kin-ctx-divider-line">
        <span className="kin-ctx-divider-pill">
          <SparklesIcon size={12} aria-hidden="true" />
          <span>{t("ctx.summarized", { counts })}</span>
          {summary && (
            <button
              type="button"
              className="kin-ctx-divider-link"
              aria-expanded={shown}
              onClick={() => setShown((value) => !value)}
            >
              {shown ? t("ctx.hideSummary") : t("ctx.seeSummary")}
            </button>
          )}
        </span>
      </div>
      {summary && shown && <p className="kin-ctx-divider-summary">{summary}</p>}
    </div>
  );
}

function ChatLink({ bot, threadId, title }: { bot: Bot; threadId: string; title: string }) {
  return (
    <button type="button" className="kin-ctx-chatlink" onClick={() => selectThread(bot, threadId)}>
      {title}
    </button>
  );
}

/** The first row of a chat that continues another: "← Continued from Production server · Atlas got a short summary". */
export function ContinuedFromRow({ bot, threadId, title }: { bot: Bot; threadId: string; title: string }) {
  const live = useApp((state) => state.threads[threadId]?.title);
  return (
    <p className="kin-ctx-link-row">
      <ArrowLeftIcon size={14} aria-hidden="true" />
      <span>{t("ctx.continuedFrom")}</span>
      <ChatLink bot={bot} threadId={threadId} title={live || title} />
      <span className="kin-ctx-link-note">{t("ctx.gotSummary", { name: bot.name })}</span>
    </p>
  );
}

/** Under the last message of a chat that was continued: "→ Continued in Production server · 2". */
export function ContinuedInRow({ bot, threadId }: { bot: Bot; threadId: string }) {
  const to = useChatLinks((state) => state.links[threadId]);
  const title = useApp((state) => (to ? state.threads[to]?.title : undefined));
  useEffect(() => {
    if (threadId) void loadChatLinks();
  }, [threadId]);
  if (!to) return null;
  return (
    <p className="kin-ctx-link-row">
      <ArrowRightIcon size={14} aria-hidden="true" />
      <span>{t("ctx.continuedIn")}</span>
      <ChatLink bot={bot} threadId={to} title={title || t("ctx.newChat")} />
    </p>
  );
}
