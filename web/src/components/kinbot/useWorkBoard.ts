// The Work board, read from the same overview the sidebar, the Needs you page and Kinbot's Work page share.
import { useEffect, useMemo } from "react";
import { loadDismissed } from "../../lib/kinbot/needsDismissedSync";
import { useDismissed } from "../../lib/kinbot/needsDismissed";
import { requestInfo } from "../../lib/kinbot/needsYou";
import { buildBoard, type BoardRange } from "../../lib/kinbot/workBoard";
import type { Machine } from "../../lib/types";
import { useApp } from "../../store";
import { useWorkRows } from "../useWorkOverview";
import { useNow } from "./useNeedsYou";

const NO_MACHINES: Machine[] = [];

export function useWorkBoard(range: BoardRange) {
  const rows = useWorkRows();
  const machines = useApp((state) => state.machines) ?? NO_MACHINES;
  const data = useApp((state) => state.threadData);
  const now = useNow();
  // A failure dismissed on any device leaves Needs you (the board reads it through `needsKindOf`) and shows in Done.
  const dismissed = useDismissed((state) => state.dismissed);
  useEffect(() => void loadDismissed(), []);
  const board = useMemo(
    () =>
      buildBoard({
        rows,
        machines,
        now,
        range,
        dismissed,
        // A request's own title ("Revert pool on prod") lives in its thread's items, once they are loaded.
        requestInfo: (row) =>
          row.group === "needs" && row.request.kind === "inline"
            ? requestInfo(data[row.id]?.items, row.request.id)
            : undefined,
      }),
    [rows, machines, now, range, data, dismissed],
  );
  return { board, now, loaded: rows.length > 0 };
}
