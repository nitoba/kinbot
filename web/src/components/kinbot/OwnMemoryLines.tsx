// Two lines about a bot's memory in two parts, in the conversation and for the owner's eyes alone (section 50 of the design). In a room, what
// the bot didn't know there and knows with them (`server/own-memory-hint.mts` makes it, for this page only). In a chat of theirs, that the
// session began without their part, and how to have it read again.
import { useEffect, useState } from "react";
import { BrainIcon, CircleCheckIcon, LockIcon, UsersIcon } from "../../icons";
import { t } from "../../lib/i18n";
import { onMemoryEvent } from "../../lib/kinbot/memoryReview";
import { memoryTwoApi, quoted, type MemoryHint } from "../../lib/kinbot/memoryTwo";
import { botTokens } from "../../lib/kinbot/botTokens";
import type { Bot } from "../../lib/types";
import { toast, useApp } from "../../store";
import { Pill } from "../ui";
import { MoveDialog } from "./MemoryTwoDialogs";
import { StateCard } from "./MemoryTwoParts";
import { MaskedText } from "./SecretMark";

const say = (cause: unknown) => toast(cause instanceof Error && cause.message ? cause.message : t("memView.doFailed"));

/** One turn's line: give it the turn as its `key`, so that another turn starts from nothing. */
export function OwnMemoryHint({ roomId, turnId }: { roomId: string; turnId: string }) {
  const [hint, setHint] = useState<MemoryHint | null>(null);
  const [asking, setAsking] = useState(false);
  const [done, setDone] = useState(false);
  const bot = useApp((state) => (hint ? state.bots[hint.slug] : undefined));
  useEffect(() => {
    let alive = true;
    memoryTwoApi.hint(roomId).then(
      (found) => alive && setHint(found?.turnId === turnId ? found : null),
      () => {}, // a line that doesn't come is no news
    );
    return () => {
      alive = false;
    };
  }, [roomId, turnId]);
  if (!hint || !bot) return null;
  const { slug, entry, readers } = hint;
  if (done)
    return (
      <div className="mem2-line" style={botTokens(bot.color)}>
        <StateCard
          icon={CircleCheckIcon}
          tone="success"
          title={t("memTwo.did.common", { count: 1 })}
          actions={
            <Pill
              variant="tonal"
              onClick={() => void memoryTwoApi.move(slug, [entry.id], "mine").then(() => setDone(false), say)}
            >
              {t("words.undo")}
            </Pill>
          }
        >
          {t("memTwo.did.common.body", { quote: quoted(entry.text) })}
        </StateCard>
      </div>
    );
  return (
    <aside
      className="mem2-line mem2-hint"
      style={botTokens(bot.color)}
      aria-label={t("memTwo.hint", { name: bot.name })}
    >
      <LockIcon size={18} aria-hidden="true" />
      <div className="min-w-0 flex-1">
        <p className="text-[14px] leading-5 font-medium">{t("memTwo.hint", { name: bot.name })}</p>
        <p className="mem2-quiet">
          “<MaskedText text={entry.text} interactive={false} />”
        </p>
      </div>
      <div className="mem2-state-actions">
        <Pill
          variant="soft"
          onClick={() => {
            setHint(null);
            void memoryTwoApi.notNow(roomId, hint).catch(() => {});
          }}
        >
          {t("memTwo.hint.notNow")}
        </Pill>
        <Pill onClick={() => setAsking(true)}>
          <UsersIcon size={15} aria-hidden="true" /> {t("memTwo.makeCommon")}
        </Pill>
      </div>
      {asking && (
        <MoveDialog
          bot={bot}
          entries={[entry]}
          to="common"
          readers={readers}
          onClose={() => setAsking(false)}
          onMove={async () => {
            try {
              await memoryTwoApi.move(slug, [entry.id], "common");
              setDone(true);
            } catch (cause) {
              say(cause);
            }
            setAsking(false);
          }}
        />
      )}
    </aside>
  );
}

export function OwnMemoryMissed({ bot, threadId }: { bot: Bot; threadId: string }) {
  const [missed, setMissed] = useState(false);
  const [busy, setBusy] = useState(false);
  const { slug, name } = bot;
  // Asked when the chat opens, when a turn of it ends, and when the gateway says something of this bot's memory changed.
  const turn = useApp((state) => state.threads[threadId]?.latestRunCompletedAt ?? null);
  useEffect(() => {
    let alive = true;
    const look = () =>
      memoryTwoApi.missed(slug, threadId).then(
        (now) => alive && setMissed(now),
        () => {},
      );
    void look();
    const off = onMemoryEvent((event) => event.slug === slug && void look());
    return () => {
      alive = false;
      off();
    };
    // `turn`: a turn that ended is a reason to look again.
    // oxlint-disable-next-line react/exhaustive-effect-dependencies
  }, [slug, threadId, turn]);
  if (!missed) return null;
  const again = async () => {
    setBusy(true);
    try {
      await memoryTwoApi.readAgain(slug, threadId);
      setMissed(false);
      toast(t("memTwo.missed.ready", { name }));
    } catch (cause) {
      say(cause);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="mem2-missed" style={botTokens(bot.color)}>
      <StateCard
        icon={BrainIcon}
        tone="warn"
        title={t("memTwo.missed", { name })}
        actions={
          <Pill loading={busy} onClick={() => void again()}>
            {t("memTwo.missed.again")}
          </Pill>
        }
      >
        {t("memTwo.missed.body")}
      </StateCard>
    </div>
  );
}
