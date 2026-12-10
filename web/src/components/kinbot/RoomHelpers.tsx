// A room member's helpers, as the same team cards its own chat shows (#220). The room knows which tasks its run called
// (lib/roomDelegation.ts); the cards read the member thread's own subagent rows, grouped by the chat's rule.
import { useMemo } from "react";
import { useApp } from "../../store";
import { splitTeams } from "../../lib/kinbot/helpers";
import type { DelegatedRow } from "../../lib/roomDelegation";
import type { TurnItem } from "../../lib/types";
import { HelperTeam } from "./HelperTeam";

/** The subagent rows behind a delegation, in the thread's order. A task with no row of its own is read from the task. */
function rowsOf(row: DelegatedRow, items: Record<string, TurnItem> | undefined): TurnItem[] {
  const recorded = Object.values(items ?? {}).filter((item) => item.type === "subagent");
  return row.tasks
    .map((task, at) => {
      const found = recorded.find((item) =>
        task.subagentId ? item.subagentId === task.subagentId : item.childThreadId === task.childThreadId,
      );
      return (
        found ??
        ({
          ...task,
          id: `${row.id}:${task.subagentId || task.childThreadId || at}`,
          type: "subagent",
          runId: row.runId,
          threadId: row.threadId,
          ordinal: at,
        } as unknown as TurnItem)
      );
    })
    .toSorted((a, b) => a.ordinal - b.ordinal);
}

export function RoomHelpers({ row, answered }: { row: DelegatedRow; answered: boolean }) {
  const bot = useApp((s) => s.bots[row.member.slug]);
  const items = useApp((s) => s.threadData[row.threadId]?.items);
  const teams = useMemo(() => splitTeams(rowsOf(row, items) as (TurnItem & { startedAt: unknown })[]), [row, items]);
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
