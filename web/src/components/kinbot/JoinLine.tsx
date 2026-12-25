// "You added Pesquisa to #infra · it can read this channel from now on · Undo". A bot an @ brought in from
// outside joins before the message is sent, so the person sees what it will read and can take it back.
import { useState } from "react";
import { Avatar } from "../Avatar";
import { loadRoom, loadRooms, toast, useApp } from "../../store";
import { undoJoin } from "../../lib/kinbot/roomDiscussionsApi";
import type { JoinSummary } from "../../lib/kinbot/roomDiscussions";
import { t } from "../../lib/i18n";

export function JoinLine({ roomId, roomName, join }: { roomId: string; roomName: string; join: JoinSummary }) {
  const bot = useApp((s) => s.bots[join.slug]);
  const [busy, setBusy] = useState(false);
  const name = bot?.name ?? join.slug;
  const undo = async () => {
    if (busy) return;
    setBusy(true);
    try {
      await undoJoin(roomId, join.id);
      await Promise.all([loadRooms().catch(() => {}), loadRoom(roomId, true)]);
    } catch (cause) {
      toast(cause instanceof Error ? cause.message : t("joinLine.undoFailed", { name }));
      void loadRooms().catch(() => {});
    } finally {
      setBusy(false);
    }
  };
  return (
    <div
      data-join-line={join.id}
      className="fade-up mt-2 flex items-center gap-2 max-sm:flex-wrap max-sm:justify-end max-sm:gap-y-0 pl-[42px] text-[12px] text-muted"
    >
      <Avatar shape={bot?.shape ?? "sphere"} color={bot?.color ?? "gray"} picture={bot?.avatarImage} size={16} />
      <span className="min-w-0 max-sm:flex-[999_1_calc(100%-2rem)]">
        {t("joinLine.added", { name, room: roomName })}
      </span>
      {join.canUndo && (
        <button
          type="button"
          disabled={busy}
          onClick={() => void undo()}
          className="kf-hit shrink-0 rounded px-1 font-semibold text-[var(--text-subtle)] hover:text-fg focus-visible:outline-2 focus-visible:outline-[var(--focus)] disabled:opacity-50"
        >
          {t("words.undo")}
        </button>
      )}
    </div>
  );
}
