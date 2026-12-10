// The line under a bot's answer when a turn saved or wants to save a memory (issue #66, board `17 · Memory · In the chat`):
// "Remembered 1 thing · See" and, amber, "Wants to keep 1 thing from a web page · Review". Under the answer, never inside it. The
// first can be turned off in Memory settings; the second always shows, because something waits for you.
import { BrainIcon, ChevronRightIcon, GlobeIcon } from "../../icons";
import { useEffect, useState } from "react";
import { outsideWords, type MemoryTurnSummary, type OutsideKind } from "../../../../shared/memory-review.mts";
import { memoryReviewApi, onMemoryEvent } from "../../lib/kinbot/memoryReview";
import type { Bot } from "../../lib/types";
import { openMemory } from "../../store";
import { t } from "../../lib/i18n";

type Turn = MemoryTurnSummary & { showInChat: boolean };
const cache = new Map<string, Turn>();

const things = (count: number) => t("memChips.things", { count });

/** "from a web page" when all of it came from one kind of place; "from outside content" when it came from several. */
function fromWords(pending: MemoryTurnSummary["pending"]): string {
  const kinds = new Set<OutsideKind | null>(pending.map((entry) => entry.outside));
  return kinds.size === 1 ? outsideWords([...kinds][0]) : t("memChips.outside");
}

export function MemoryChips({ bot, threadId, runId }: { bot: Bot; threadId: string; runId: string }) {
  const key = `${bot.slug}:${threadId}:${runId}`;
  const [turn, setTurn] = useState<Turn | null>(cache.get(key) ?? null);
  useEffect(() => {
    let alive = true;
    let wait: number | undefined;
    const load = () =>
      memoryReviewApi
        .turn(bot.slug, threadId, runId)
        .then((next) => {
          // An answer that isn't a turn summary (an older gateway, a stub) shows nothing rather than breaking the chat.
          if (!next || !Array.isArray(next.saved) || !Array.isArray(next.pending)) return;
          cache.set(key, next);
          if (alive) setTurn(next);
        })
        .catch(() => {});
    void load();
    const off = onMemoryEvent((event) => {
      if (event.slug !== bot.slug) return;
      window.clearTimeout(wait);
      wait = window.setTimeout(() => void load(), 250);
    });
    return () => {
      alive = false;
      window.clearTimeout(wait);
      off();
    };
  }, [bot.slug, threadId, runId, key]);
  if (!turn) return null;
  const saved = turn.showInChat ? turn.saved : [];
  if (saved.length === 0 && turn.pending.length === 0) return null;
  return (
    <div className="kin-mr-chips mt-1.5 flex flex-col items-start gap-1.5 pl-1" aria-label={t("memChips.label")}>
      {saved.length > 0 && (
        <button
          type="button"
          onClick={() => openMemory(bot.slug)}
          className="kin-mr-chip inline-flex min-h-8 items-center gap-1.5 rounded-full border border-line bg-card px-3 text-[12.5px] text-muted hover:bg-hover"
        >
          <BrainIcon size={13} aria-hidden="true" className="kin-mr-brain text-success-text" />
          {t("memChips.remembered", { things: things(saved.length) })}{" "}
          <span className="font-medium text-success-text">{t("words.see")}</span>
          <ChevronRightIcon size={12} aria-hidden="true" />
        </button>
      )}
      {turn.pending.length > 0 && (
        <button
          type="button"
          onClick={() => openMemory(bot.slug)}
          className="kin-mr-chip inline-flex min-h-8 items-center gap-1.5 rounded-full border border-warn bg-warn-bg px-3 text-[12.5px] text-warn-text"
        >
          <GlobeIcon size={13} aria-hidden="true" />
          {t("memChips.wants", { things: things(turn.pending.length), from: fromWords(turn.pending) })}{" "}
          <span className="font-semibold">{t("words.review")}</span>
          <ChevronRightIcon size={12} aria-hidden="true" />
        </button>
      )}
    </div>
  );
}
