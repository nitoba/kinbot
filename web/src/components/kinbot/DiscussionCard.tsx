// a discussion in the channel: a card under the reply it hangs from ("Server update · 12 replies · last 4 min ago").
// A discussion that waits for the user shows as an amber card that opens it; a muted one says so.
import { clsx } from "clsx";
import { BellOffIcon, ChevronRightIcon, HandIcon } from "../../icons";
import { useShells } from "../../lib/kinbot/threadParts";
import { openDiscussionPanel, useOpenDiscussion } from "../../lib/kinbot/discussionPanel";
import { cardMeta, pendingRequest, type DiscussionSummary } from "../../lib/kinbot/roomDiscussions";
import { requestKindOf } from "../../lib/kinbot/needsYou";
import { Faces } from "./DiscussionParts";
import { useNow } from "./useNeedsYou";
import { enterOnce } from "../../lib/kinbot/enter";
import { t } from "../../lib/i18n";

export function DiscussionCard({ roomId, discussion }: { roomId: string; discussion: DiscussionSummary }) {
  const threads = useShells(discussion.members.map((member) => member.threadId));
  const now = useNow();
  const open = useOpenDiscussion(roomId) === discussion.id;
  const waiting = pendingRequest(discussion, threads);
  const faces = discussion.members.map((member) => member.slug);
  if (waiting) {
    const what = requestKindOf(waiting.request.kind) === "approval" ? t("words.approval") : t("words.question");
    return (
      <button
        type="button"
        data-discussion-card={discussion.id}
        data-waiting=""
        ref={enterOnce}
        onClick={() => openDiscussionPanel(roomId, discussion.id)}
        className="kin-disc-card kin-disc-card-needs"
      >
        <HandIcon size={14} aria-hidden="true" className="kin-disc-hand shrink-0 text-[var(--warn-text)]" />
        <span className="min-w-0 truncate text-[12.5px] font-semibold text-[var(--warn-text)]">
          {t("discussionCard.waiting", { what, title: discussion.title })}
        </span>
        <span className="shrink-0 text-[12.5px] font-semibold text-fg">{t("words.review")}</span>
        <ChevronRightIcon size={14} aria-hidden="true" className="kin-disc-chevron shrink-0 text-[var(--warn-text)]" />
      </button>
    );
  }
  return (
    <button
      type="button"
      data-discussion-card={discussion.id}
      aria-label={t("discussionCard.open", { title: discussion.title })}
      aria-pressed={open}
      ref={enterOnce}
      onClick={() => openDiscussionPanel(roomId, discussion.id)}
      className={clsx("kin-disc-card", open && "kin-disc-card-open")}
    >
      <Faces slugs={faces} size={18} />
      <span className="min-w-0 truncate text-[12.5px] font-semibold">{discussion.title}</span>
      <span className="flex shrink-0 items-center gap-1 text-[12px] text-muted">
        {discussion.follow === "muted" && <BellOffIcon size={12} aria-hidden="true" />}
        {cardMeta(discussion, now)}
      </span>
      <ChevronRightIcon size={14} aria-hidden="true" className="kin-disc-chevron shrink-0 text-muted" />
    </button>
  );
}

/** The cards under a reply, or alone at the time they were opened; either way they start at the bot bubbles' x. */
export function DiscussionCards({
  roomId,
  discussions,
}: {
  roomId: string;
  discussions: readonly DiscussionSummary[];
}) {
  return (
    <div className="kin-disc-cards mt-1.5 flex flex-col items-start gap-1.5">
      {discussions.map((discussion) => (
        <DiscussionCard key={discussion.id} roomId={roomId} discussion={discussion} />
      ))}
    </div>
  );
}
