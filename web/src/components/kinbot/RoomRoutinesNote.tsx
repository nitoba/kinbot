// Said where a room is about to be deleted: the routines that answer in it, which go on elsewhere (server/room-routines.mts), and those
// that watch it, which stop. Starting a room over deletes conversations too: its discussions', and with an older T3 the room's own.
import { useEffect } from "react";
import { getLocale, t } from "../../lib/i18n";
import { loadRoutineTriggers, useRoutineTriggers } from "../../lib/kinbot/routineTriggers";
import { useApp } from "../../store";

export function RoomRoutinesNote({
  roomId,
  className,
  startOver = false,
}: {
  roomId: string;
  className?: string;
  startOver?: boolean;
}) {
  const room = useApp((s) => s.rooms[roomId]);
  const tasks = useApp((s) => s.tasks);
  const triggers = useRoutineTriggers((s) => s.views);
  useEffect(() => void loadRoutineTriggers(), []);
  const keeps = useApp((s) => startOver && s.runtimeFeatures.freshContext);
  const threads = new Set([...(room?.threadIds ?? []), ...(room?.members ?? []).map((member) => member.threadId)]);
  // The room's own conversations go on when it only starts over.
  if (keeps) for (const { threadId } of room?.members ?? []) threads.delete(threadId);
  const watches = tasks.filter((task) => {
    const trigger = triggers[task.id]?.trigger;
    return !startOver && trigger?.kind === "quiet" && trigger.where.type === "room" && trigger.where.id === roomId;
  });
  // One that watches it stops, wherever it answers: said once.
  const answers = tasks.filter((task) => {
    if (watches.includes(task)) return false;
    const answer = triggers[task.id]?.answer;
    const here = answer?.type === "room" && answer.id === roomId;
    // Started over, the room is still there for one Kinbot has answer in it.
    if (startOver && here) return false;
    return here || !!(task.threadId && threads.has(task.threadId));
  });
  if (!answers.length && !watches.length) return null;
  const said = (list: typeof tasks) => ({
    count: list.length,
    names: new Intl.ListFormat(getLocale()).format(list.map((task) => `“${task.title}”`)),
  });
  return (
    <div role="note" className={className}>
      {answers.length > 0 && <p>{t("rooms.deleteRoutines", said(answers))}</p>}
      {watches.length > 0 && <p>{t("rooms.deleteWatchers", said(watches))}</p>}
    </div>
  );
}
