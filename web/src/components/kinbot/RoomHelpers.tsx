// A room member's helpers, as the same team cards its own chat shows (#220). The room knows which tasks its run called
// (lib/roomDelegation.ts); the cards read the member thread's own subagent rows, grouped by the chat's rule.
import { useMemo, useState } from "react";
import { useApp } from "../../store";
import { splitTeams } from "../../lib/kinbot/helpers";
import { sameFields } from "../../lib/kinbot/useHelperViews";
import type { DelegatedRow } from "../../lib/roomDelegation";
import type { TurnItem } from "../../lib/types";
import { HelperTeam } from "./HelperTeam";

/**
 * The subagent rows behind a delegation, in the thread's order. A task with no row of its own is read from the task: that stand-in
 * is kept in `made` and stays the same object until the task changes, so an event elsewhere in the room doesn't redraw the card.
 */
function rowsOf(
  row: DelegatedRow,
  items: Record<string, TurnItem> | undefined,
  made: Map<string, TurnItem>,
): TurnItem[] {
  const recorded = Object.values(items ?? {}).filter((item) => item.type === "subagent");
  return row.tasks
    .map((task, at) => {
      const found = recorded.find((item) =>
        task.subagentId ? item.subagentId === task.subagentId : item.childThreadId === task.childThreadId,
      );
      if (found) return found;
      const standIn = {
        ...task,
        id: `${row.id}:${task.subagentId || task.childThreadId || at}`,
        type: "subagent",
        runId: row.runId,
        threadId: row.threadId,
        ordinal: at,
      } as unknown as TurnItem;
      const held = made.get(standIn.id);
      if (held && sameFields(held, standIn)) return held;
      made.set(standIn.id, standIn);
      return standIn;
    })
    .toSorted((a, b) => a.ordinal - b.ordinal);
}

export function RoomHelpers({ row, answered }: { row: DelegatedRow; answered: boolean }) {
  const bot = useApp((s) => s.bots[row.member.slug]);
  const items = useApp((s) => s.threadData[row.threadId]?.items);
  const [made] = useState(() => new Map<string, TurnItem>());
  const teams = useMemo(() => {
    const members = rowsOf(row, items, made);
    // A stand-in's place is not one of the thread's, so nothing in the thread is between it and its neighbours.
    const all = Object.values(items ?? {});
    return splitTeams(members, members.some((member) => made.has(member.id)) ? [] : all);
  }, [row, items, made]);
  if (!bot) return null;
  return teams.map((members) => (
    <HelperTeam
      key={members[0]!.id}
      entry={{ kind: "team", id: members[0]!.id, members, runId: members[0]!.runId, answered }}
      bot={bot}
      threadId={row.threadId}
    />
  ));
}
