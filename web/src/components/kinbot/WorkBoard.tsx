// The Work page (delivery 7; "06 · Work" in docs/design). What the bots opened, in three columns: Needs you,
// Working and Done. On a phone one column at a time, behind three tabs. The range switch bounds Done; what is live
// is never hidden by it.
import { useEffect, useState, type ReactNode } from "react";
import { clsx } from "clsx";
import { ArrowLeftIcon, LayoutGridIcon } from "../../icons";
import { useApp } from "../../store";
import {
  OLDER_PAGE,
  pageDone,
  RANGES,
  type Board,
  type BoardColumn,
  type BoardRange,
} from "../../lib/kinbot/workBoard";
import { Avatar } from "../Avatar";
import { useWorkBoard } from "./useWorkBoard";
import { loadMoreHistory, showRange, useWorkHistory } from "./workHistory";
import { BoardSkeleton, Column, COLUMN_LABEL, DoneCardView, NeedsCardView, WorkingCardView } from "./WorkBoardCards";

const COLUMNS: BoardColumn[] = ["needs", "working", "done"];
const sinceOf = (range: BoardRange) => RANGES.find((candidate) => candidate.id === range);

/** The tab a phone opens on: what is stuck on you, else what is moving, else what finished. */
const firstFilled = (board: Board): BoardColumn =>
  board.needs.length ? "needs" : board.working.length ? "working" : "done";

export function WorkBoardPage({ onBack }: { onBack?: () => void }) {
  const narrow = !!onBack;
  const [range, setRange] = useState<BoardRange>("today");
  // Done pages inside the range: a new range starts again at the first page.
  const [paging, setPaging] = useState({ range, pages: 1 });
  const pages = paging.range === range ? paging.pages : 1;
  const { board, now, loaded } = useWorkBoard(range);
  // The overview loads older parents only for the range the open board shows.
  useEffect(() => {
    showRange(range);
    return () => showRange(null);
  }, [range]);
  const history = useWorkHistory();
  // Older parents load a page at a time: when the range holds more, the column says what it shows.
  const older = history.range === range && history.left > 0 && (
    <span className="block px-1 py-2 text-[12.5px] text-muted">
      Showing subagents from the last {history.limit} threads.{" "}
      <button type="button" onClick={loadMoreHistory} className="text-fg underline-offset-2 hover:underline">
        Load {Math.min(OLDER_PAGE, history.left)} more
      </button>
    </span>
  );
  const connection = useApp((state) => state.connection);
  const loading = !loaded && connection !== "open";
  const [picked, setPicked] = useState<BoardColumn | null>(null);
  const done = pageDone(board.done, pages);
  const counts: Record<BoardColumn, number> = {
    needs: board.needs.length,
    working: board.working.length,
    done: board.done.length,
  };
  const nothing = !counts.needs && !counts.working && !counts.done && !older;

  // The first tab is chosen once the board has something to say, then it stays where the person put it.
  if (picked === null && !loading && !nothing) setPicked(firstFilled(board));
  const tab = picked ?? firstFilled(board);

  const body: Record<BoardColumn, ReactNode> = {
    needs: board.needs.map((item) => <NeedsCardView key={item.id} item={item} now={now} />),
    working: board.working.map((item) => <WorkingCardView key={item.id} item={item} now={now} />),
    done: (
      <>
        {done.shown.map((item) => (
          <DoneCardView key={item.id} item={item} now={now} />
        ))}
        {done.remaining > 0 && (
          <button
            type="button"
            onClick={() => setPaging({ range, pages: pages + 1 })}
            className="min-h-10 px-1 py-2 text-left text-[12.5px] text-muted hover:text-fg"
          >
            Show {done.more} more {sinceOf(range)?.since}
          </button>
        )}
        {older}
      </>
    ),
  };
  const empty: Record<BoardColumn, ReactNode> = {
    needs: "Nothing is waiting on you.",
    working: "Nothing is running.",
    done: (
      <>
        Nothing has finished {sinceOf(range)?.since}.{older}
      </>
    ),
  };

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col">
      <header className="flex shrink-0 items-center gap-3 border-b border-line px-3 py-2.5 sm:px-5">
        {narrow ? (
          <button
            className="grid size-11 shrink-0 place-items-center rounded-full hover:bg-hover"
            aria-label="Back"
            onClick={onBack}
          >
            <ArrowLeftIcon size={20} aria-hidden="true" />
          </button>
        ) : (
          <span
            aria-hidden="true"
            className="grid size-9 shrink-0 place-items-center rounded-[11px] bg-fill-2 text-muted"
          >
            <LayoutGridIcon size={18} />
          </span>
        )}
        <div className="min-w-0 flex-1">
          <h1 className="font-display text-[20px] leading-6 font-semibold">Work</h1>
          {!narrow && (
            <p className="truncate text-[12.5px] text-muted">
              What your bots opened: subagents, delegated threads and worktrees
            </p>
          )}
        </div>
        {!narrow && <RangeSwitch range={range} onPick={setRange} />}
      </header>

      {narrow && (
        <div className="shrink-0 px-4 pt-3 pb-2.5">
          <div role="tablist" aria-label="Column" className="flex gap-0.5 rounded-xl bg-fill-1 p-[3px]">
            {COLUMNS.map((column) => (
              <button
                key={column}
                type="button"
                role="tab"
                id={`work-tab-${column}`}
                aria-selected={tab === column}
                aria-controls="work-panel"
                onClick={() => setPicked(column)}
                className={clsx(
                  "flex min-h-11 flex-1 items-center justify-center gap-1.5 rounded-[9px] text-[13.5px] font-semibold",
                  tab === column
                    ? "bg-fill-2 text-fg"
                    : column === "needs" && counts.needs
                      ? "text-warn-text"
                      : "text-muted",
                )}
              >
                {COLUMN_LABEL[column]}{" "}
                <span className="tabular text-[12px] font-normal text-muted">{counts[column]}</span>
              </button>
            ))}
          </div>
          {tab === "done" && <RangeSwitch range={range} onPick={setRange} className="mt-2.5" />}
        </div>
      )}

      <div className="scroll-thin min-h-0 flex-1 overflow-y-auto p-3 sm:p-4">
        {loading ? (
          <div className={clsx("grid gap-3.5", !narrow && "grid-cols-3")}>
            {(narrow ? [tab] : COLUMNS).map((column) => (
              <section
                key={column}
                aria-label={COLUMN_LABEL[column]}
                className="rounded-xl border border-line bg-sidebar p-2.5"
              >
                <BoardSkeleton />
              </section>
            ))}
          </div>
        ) : nothing ? (
          <NothingRunning />
        ) : narrow ? (
          <div role="tabpanel" id="work-panel" aria-labelledby={`work-tab-${tab}`} className="flex flex-col gap-2.5">
            {counts[tab] === 0 ? <p className="px-1 py-2 text-[13px] text-muted">{empty[tab]}</p> : body[tab]}
          </div>
        ) : (
          <div className="grid min-h-full grid-cols-3 gap-3.5">
            {COLUMNS.map((column) => (
              <Column key={column} column={column} count={counts[column]} empty={empty[column]}>
                {body[column]}
              </Column>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

function RangeSwitch({
  range,
  onPick,
  className,
}: {
  range: BoardRange;
  onPick: (range: BoardRange) => void;
  className?: string;
}) {
  return (
    <div
      role="group"
      aria-label="Time range"
      className={clsx("inline-flex shrink-0 gap-0.5 rounded-lg bg-fill-1 p-[3px]", className)}
    >
      {RANGES.map(({ id, label }) => (
        <button
          key={id}
          type="button"
          aria-pressed={range === id}
          onClick={() => onPick(id)}
          className={clsx(
            "min-h-7 rounded-md px-3 text-[12.5px] font-medium max-sm:min-h-11",
            range === id ? "bg-fill-2 text-fg" : "text-muted hover:text-fg",
          )}
        >
          {label}
        </button>
      ))}
    </div>
  );
}

/** Nothing live and nothing finished in the range: say so, with a bot's face. */
function NothingRunning() {
  const bot = useApp((state) => Object.values(state.bots).find((candidate) => !candidate.hidden));
  return (
    <div role="status" className="mx-auto flex max-w-[360px] flex-col items-center gap-2 px-4 py-16 text-center">
      {bot && (
        <Avatar
          shape={bot.shape}
          color={bot.color}
          material={bot.material}
          picture={bot.avatarImage}
          size={48}
          state="sleeping"
        />
      )}
      <h2 className="font-display text-[14px] font-semibold">Nothing running</h2>
      <p className="text-[12.5px] leading-5 text-muted">
        When a bot starts a subagent, delegates or opens a worktree, it shows up here.
      </p>
    </div>
  );
}
