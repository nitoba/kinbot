// fork: the Work board, read from the same overview the sidebar, the Needs you page and Threebot's Work page share.
import { useMemo } from "react";
import { requestInfo } from "../../lib/fork/needsYou";
import { buildBoard, type BoardRange } from "../../lib/fork/workBoard";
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
  const board = useMemo(
    () =>
      buildBoard({
        rows,
        machines,
        now,
        range,
        // A request's own title ("Revert pool on prod") lives in its thread's items, once they are loaded.
        requestInfo: (row) =>
          row.group === "needs" && row.request.kind === "inline"
            ? requestInfo(data[row.id]?.items, row.request.id)
            : undefined,
      }),
    [rows, machines, now, range, data],
  );
  return { board, now, loaded: rows.length > 0 };
}
