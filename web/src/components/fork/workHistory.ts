// fork: how far back the open Work board looks, for the Work overview. Done for 7 or 30 days needs the projections of
// parent threads last touched before today (a native subagent's outcome lives only there), so the board says which
// range it shows and the overview loads those parents, `OLDER_PAGE` more each time the person asks. Nothing older is
// loaded while the board is closed or on Today.
import { create } from "zustand";
import { OLDER_PAGE, type BoardRange } from "../../lib/fork/workBoard";

type WorkHistory = {
  /** The open board's range; null while no board is open. */
  range: BoardRange | null;
  /** How many older parents the board wants loaded. */
  limit: number;
  /** Older parents in the range that the overview found but left unloaded. */
  left: number;
};

const closed: WorkHistory = { range: null, limit: OLDER_PAGE, left: 0 };
export const useWorkHistory = create<WorkHistory>(() => closed);

export const showRange = (range: BoardRange | null) => useWorkHistory.setState(range ? { ...closed, range } : closed);
export const loadMoreHistory = () => useWorkHistory.setState((state) => ({ limit: state.limit + OLDER_PAGE }));
export const reportHistoryLeft = (left: number) => {
  if (useWorkHistory.getState().left !== left) useWorkHistory.setState({ left });
};
