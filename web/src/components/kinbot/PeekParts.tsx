// The parts of the collapsed sidebar's hover card that say what a bot needs and has been doing (Guide · Sidebar):
// the ask (with the answers the card can send itself), the activity list with its live work, and the counts. Each part
// draws only what lib/kinbot/peek.ts found; nothing here is a placeholder.
import { BrainIcon, CheckIcon, ClockIcon, HandIcon, MessageSquareIcon, XIcon } from "../../icons";
import { useMemo, useSyncExternalStore } from "react";
import { answerQuestion, toast, useApp } from "../../store";
import { questionDraft } from "../../lib/questionDrafts";
import { elapsed, peekCounts, type PeekActivity, type PeekAsk } from "../../lib/kinbot/peek";
import { routineOwner } from "../../lib/routineAlerts";
import { timeAgo } from "../../lib/projects";
import type { Bot } from "../../lib/types";
import { useWorkingPhrase } from "./ChatItems";
import { ShimmerText } from "./Shimmer";
import { useNow } from "./useNeedsYou";
import { useMemoryCount } from "../../lib/kinbot/useMemoryCount";
import { t } from "../../lib/i18n";

type Quick = NonNullable<PeekAsk["quick"]>;

/**
 * The quick answers. They go through the question's draft, the same one the chat's question card sends through, so a
 * second click (here or in the chat) sends nothing, and the chat's card shows the choice as sending, then sent.
 */
function QuickAnswers({ ask, quick }: { ask: PeekAsk; quick: Quick }) {
  const draft = useMemo(
    () => questionDraft({ threadId: ask.threadId, requestId: ask.requestId, itemId: quick.itemId }, quick.questions),
    [ask.threadId, ask.requestId, quick],
  );
  const { answers, response } = useSyncExternalStore(draft.subscribe, draft.getSnapshot, draft.getSnapshot);
  const busy = response === "submitting" || response === "submitted";
  const send = (value: string) => {
    if (!draft.editable) return;
    const next = { [quick.questionId]: value };
    draft.selectAnswers(next);
    void draft
      .send(() => answerQuestion(ask.threadId, ask.requestId, next))
      .then((sent) => {
        if (!sent) toast(t("peekParts.answerFailed"));
      });
  };
  if (response === "submitted")
    return (
      <span
        className="kin-peek-sent inline-flex h-7 items-center gap-1 text-[12.5px] font-medium text-fg"
        role="status"
      >
        <CheckIcon size={13} aria-hidden="true" /> {t("words.sentDone")}
      </span>
    );
  return quick.options.map((option) => (
    <button
      key={option.value}
      type="button"
      disabled={busy}
      aria-pressed={answers[quick.questionId] === option.value}
      onClick={() => send(option.value)}
      className="kin-peek-chip h-7 rounded-lg border border-line bg-elevated px-2.5 text-[12.5px] text-fg hover:bg-hover disabled:opacity-60"
    >
      {option.label}
    </button>
  ));
}

/** What waits on the user: amber, the question or what the bot wants to do, and the way to answer. */
export function PeekAskBlock({ ask, onOpen }: { ask: PeekAsk; onOpen: (threadId: string) => void }) {
  const question = ask.kind === "question";
  return (
    <div className="kin-peek-ask rounded-xl border border-warn bg-warn-bg px-3 py-2.5" data-kind={ask.kind}>
      <div className="flex items-center gap-1.5 text-[12px] font-semibold text-warn-text">
        <HandIcon size={13} aria-hidden="true" />
        <span>{question ? t("peekParts.waits") : t("peekParts.wants")}</span>
        {ask.count > 1 && (
          <span className="tabular ml-auto font-normal">{t("peekParts.more", { count: ask.count - 1 })}</span>
        )}
      </div>
      <p className="mt-1 line-clamp-2 text-[13px] leading-[18px] text-fg">{ask.title ?? ask.chatTitle}</p>
      <div className="mt-2 flex flex-wrap gap-1.5">
        {ask.quick && <QuickAnswers ask={ask} quick={ask.quick} />}
        <button
          type="button"
          onClick={() => onOpen(ask.threadId)}
          className="kin-peek-chip h-7 rounded-lg border border-line bg-elevated px-2.5 text-[12.5px] text-fg hover:bg-hover"
        >
          {question ? t("peekParts.answer") : t("peekParts.review")}
        </button>
      </div>
    </div>
  );
}

function ActivityRow({ item, onOpen }: { item: PeekActivity; onOpen: (threadId: string) => void }) {
  const working = item.kind === "working";
  const phrase = useWorkingPhrase(item.threadId, working);
  // The elapsed time of live work ticks each second, only while the card is open on a working bot.
  const now = useNow(working ? 1000 : 3_600_000);
  const Icon = item.kind === "working" ? MessageSquareIcon : item.kind === "failed" ? XIcon : CheckIcon;
  const text = working
    ? phrase
      ? `${phrase}…`
      : t("peekParts.workingOn", { title: item.title })
    : `${item.kind === "failed" ? t("words.failed") : t("words.finished")} · ${item.title}`;
  const when = working ? (item.at ? elapsed(now - Date.parse(item.at)) : "") : item.at ? timeAgo(item.at, now) : "";
  return (
    <li>
      <button
        type="button"
        onClick={() => onOpen(item.threadId)}
        className="kin-peek-row flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left hover:bg-hover"
        data-kind={item.kind}
      >
        <span className="kin-peek-icon grid size-5 shrink-0 place-items-center rounded-md bg-fill-1 text-text-subtle">
          <Icon size={12} aria-hidden="true" />
        </span>
        <span key={text} className="kin-swap min-w-0 flex-1 truncate text-[12.5px] text-fg">
          {working ? <ShimmerText className="kin-chat-live">{text}</ShimmerText> : text}
        </span>
        <span className="tabular shrink-0 text-[11px] text-text-subtle">{when}</span>
      </button>
    </li>
  );
}

/** ACTIVITY: the chats working now (live), then the latest runs that ended. */
export function PeekActivityList({ items, onOpen }: { items: PeekActivity[]; onOpen: (threadId: string) => void }) {
  if (!items.length) return null;
  return (
    <section aria-label={t("peekParts.activity")} className="kin-peek-activity">
      <h3 className="px-2 pb-1 text-[10.5px] font-semibold tracking-[0.06em] text-text-subtle uppercase">
        {t("peekParts.activity")}
      </h3>
      <ul className="flex flex-col gap-0.5">
        {items.map((item) => (
          <ActivityRow key={`${item.threadId}:${item.kind}`} item={item} onOpen={onOpen} />
        ))}
      </ul>
    </section>
  );
}

const COUNT_ICON = { chats: MessageSquareIcon, routines: ClockIcon, memories: BrainIcon } as const;

/** "4 chats · 1 routine · 12 memories": the routines a bot owns and what it remembers, read when the card opens. */
export function PeekCounts({ bot, chats }: { bot: Bot; chats: number }) {
  const tasks = useApp((state) => state.tasks);
  const bots = useApp((state) => state.bots);
  const records = useApp((state) => state.routineAlerts);
  const routines = useMemo(() => {
    const roster = Object.values(bots);
    return tasks.filter((task) => {
      const owner = routineOwner(task, roster, records);
      return owner.kind === "bot" && owner.bot.slug === bot.slug;
    }).length;
  }, [tasks, bots, records, bot.slug]);
  const memories = useMemoryCount(bot.slug);
  const parts = peekCounts(chats, routines, memories);
  if (!parts.length) return null;
  return (
    <p
      className="kin-peek-counts flex flex-wrap items-center gap-x-3 gap-y-1 px-2 text-[11.5px] text-text-subtle"
      aria-label={t("peekParts.counts")}
    >
      {parts.map((part) => {
        const Icon = COUNT_ICON[part.id];
        return (
          <span key={part.id} className="inline-flex items-center gap-1">
            <Icon size={11} aria-hidden="true" />
            {part.text}
          </span>
        );
      })}
    </p>
  );
}
