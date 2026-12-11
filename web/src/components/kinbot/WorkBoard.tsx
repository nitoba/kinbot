// The Work page (delivery 7; "31 · Work" in docs/design). What the bots opened, in three columns that weigh differently:
// Needs you (short cards with one button), Working (large cards in the bot's colour) and Done (compact rows by day, each
// day's failures first). On a phone one column at a time, behind three tabs. The range switch bounds Done; what is live
// is never hidden by it.
import { Fragment, useEffect, useState, type ReactNode } from "react";
import { clsx } from "clsx";
import { ChevronDownIcon, LayoutGridIcon } from "../../icons";
import { t } from "../../lib/i18n";
import { select, useApp } from "../../store";
import {
  dayLabel,
  doneDays,
  OLDER_PAGE,
  pageDone,
  RANGES,
  type Board,
  type BoardColumn,
  type BoardRange,
} from "../../lib/kinbot/workBoard";
import { Pill } from "../ui";
import { PageBar, RangeSwitch } from "./PageBar";
import { ScenePage, useSceneBots } from "./Scene";
import { useOrderGuard } from "./useClickGuard";
import { useWorkBoard } from "./useWorkBoard";
import { loadMoreHistory, showRange, useWorkHistory } from "./workHistory";
import {
  BoardSkeleton,
  Column,
  COLUMN_LABEL,
  DoneCardView,
  EmptyLine,
  NeedsCardView,
  TAB_LABEL,
  WorkingCardView,
} from "./WorkBoardCards";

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
      {t("work.older.showing", { limit: history.limit })}{" "}
      <button type="button" onClick={loadMoreHistory} className="text-fg underline-offset-2 hover:underline">
        {t("work.older.more", { n: Math.min(OLDER_PAGE, history.left) })}
      </button>
    </span>
  );
  const connection = useApp((state) => state.connection);
  const loading = !loaded && connection !== "open";
  const [picked, setPicked] = useState<BoardColumn | null>(null);
  const done = pageDone(board.done, pages);
  // The board is live: while a press is on its way to a button, the card under it can give its place to another.
  const guards: Record<BoardColumn, ReturnType<typeof useOrderGuard>> = {
    needs: useOrderGuard(board.needs.map((item) => `${item.id}:${item.ask}`)),
    working: useOrderGuard(board.working.map((item) => item.id)),
    done: useOrderGuard(
      done.shown.map((item) => item.id),
      range,
    ),
  };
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
        <div className="work-done-list">
          {doneDays(done.shown).map(({ day, cards }) => (
            <Fragment key={day}>
              {/* Today alone needs no heading: it is the range's own name. */}
              {range !== "today" && <h3 className="work-day">{dayLabel(day, now)}</h3>}
              {cards.map((item) => (
                <DoneCardView key={item.id} item={item} />
              ))}
            </Fragment>
          ))}
          {done.remaining > 0 && (
            <button type="button" onClick={() => setPaging({ range, pages: pages + 1 })} className="work-more">
              {t("work.showMore", { n: done.more })}
              <ChevronDownIcon size={14} aria-hidden="true" />
            </button>
          )}
        </div>
        {older}
      </>
    ),
  };
  const empty: Record<BoardColumn, ReactNode> = {
    needs: t("work.empty.needs"),
    working: t("work.empty.working"),
    done: (
      <>
        {t("work.empty.done", { since: sinceOf(range)?.since ?? "" })}
        {older}
      </>
    ),
  };

  return (
    <div className="work-page flex min-h-0 min-w-0 flex-1 flex-col">
      <PageBar
        icon={LayoutGridIcon}
        title={t("work.title")}
        sub={t("work.subtitle")}
        narrow={narrow}
        back={t("work.back")}
        onBack={onBack}
      >
        {!narrow && <RangeSwitch label={t("work.range")} options={RANGES} value={range} onChange={setRange} />}
      </PageBar>

      {narrow && (
        <div className="shrink-0 px-4 pt-3 pb-2.5">
          <div role="tablist" aria-label={t("work.columns")} className="work-tabs">
            {COLUMNS.map((column) => (
              <button
                key={column}
                type="button"
                role="tab"
                id={`work-tab-${column}`}
                aria-selected={tab === column}
                aria-controls="work-panel"
                onClick={() => setPicked(column)}
                data-active={tab === column ? "" : undefined}
                className={clsx(
                  "work-tab min-h-11",
                  tab !== column && column === "needs" && counts.needs ? "text-warn-text" : undefined,
                )}
              >
                {TAB_LABEL[column]} <span className="tabular text-[12px] font-normal text-muted">{counts[column]}</span>
              </button>
            ))}
          </div>
          {tab === "done" && (
            <RangeSwitch
              label={t("work.range")}
              options={RANGES}
              value={range}
              onChange={setRange}
              className="mt-2.5"
            />
          )}
        </div>
      )}

      <div
        className={clsx(
          "scroll-thin flex min-h-0 flex-1 flex-col overflow-y-auto",
          (loading || !nothing) && "p-3 sm:p-5",
        )}
      >
        {loading ? (
          <div className={clsx(!narrow && "work-grid")}>
            {(narrow ? [tab] : COLUMNS).map((column) => (
              <section key={column} aria-label={COLUMN_LABEL[column]} className="work-column">
                <BoardSkeleton />
              </section>
            ))}
          </div>
        ) : nothing ? (
          <NothingRunning />
        ) : narrow ? (
          <div
            role="tabpanel"
            id="work-panel"
            aria-labelledby={`work-tab-${tab}`}
            className="work-column-body"
            {...guards[tab]}
          >
            {counts[tab] === 0 ? <EmptyLine>{empty[tab]}</EmptyLine> : body[tab]}
          </div>
        ) : (
          <div className="work-grid min-h-full">
            {COLUMNS.map((column) => (
              <Column key={column} column={column} count={counts[column]} empty={empty[column]} guard={guards[column]}>
                {body[column]}
              </Column>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

/** Nothing live and nothing finished in the range: the bots are resting; "Ask for something" goes to a chat. */
function NothingRunning() {
  const bots = useSceneBots();
  const bot = bots[0];
  return (
    <ScenePage
      bots={bots}
      mood="sleeping"
      title={t("work.rest.title")}
      text={t("work.rest.body")}
      action={bot && <Pill onClick={() => select(bot.slug)}>{t("work.rest.ask")}</Pill>}
    />
  );
}
