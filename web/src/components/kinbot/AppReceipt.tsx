// "What I did in your apps" (section 53 of the design): the first part of "What I did", always open, with what the bot changed in
// apps without asking. Each line is Undo (Kinbot does it), Ask to undo (the bot tries, in a turn of its own) or can't be undone. What
// can't be undone, or isn't known, is never folded away. The words here are Kinbot's; what an app or a bot wrote is plain text.
import { clsx } from "clsx";
import { useId, useMemo, useState, type ReactNode } from "react";
import type { ReceiptLine } from "../../../../shared/receipt.mts";
import {
  CalendarDaysIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  CircleAlertIcon,
  CircleCheckIcon,
  ClockIcon,
  ListChecksIcon,
  LockIcon,
  MailIcon,
  MailOpenIcon,
  MessageSquareTextIcon,
  PencilIcon,
  RefreshCwIcon,
  Table2Icon,
  TerminalIcon,
  TriangleAlertIcon,
  Undo2Icon,
  UnplugIcon,
  WifiOffIcon,
  WrenchIcon,
} from "../../icons";
import { fmt, t } from "../../lib/i18n";
import { botTokens } from "../../lib/kinbot/botTokens";
import {
  clearRefusal,
  markAsked,
  undoLine,
  useReceipts,
  useReceiptStore,
  type ReceiptBook,
} from "../../lib/kinbot/receipts";
import { runIsActive } from "../../lib/kinbot/workLog";
import {
  backText,
  clock,
  countText,
  detailText,
  eventWhen,
  firstLines,
  linesByRun,
  linesOfReply,
  untilOf,
  whatText,
  whenText,
} from "../../lib/kinbot/receiptWords";
import { blockAnchors } from "../../lib/kinbot/whatIDidPlace";
import { usePhone } from "../../lib/kinbot/usePhone";
import { openSettings, sendMessage, toast, useApp } from "../../store";
import type { Bot } from "../../lib/types";
import { Modal } from "../ui";
import { ShimmerText } from "./Shimmer";
import { useWorkLog } from "./WorkLog";

type Who = { slug: string; name: string; color?: string };
/** Sends the bot a message of the person's; absent where the page can't. `now` false: the words are only put in the composer. */
type Ask = { send: (text: string) => Promise<void>; now: boolean };

const TILE: Record<ReceiptLine["what"]["kind"], { icon: typeof MailIcon; color: string }> = {
  event: { icon: CalendarDaysIcon, color: "blue" },
  "mail-sent": { icon: MailIcon, color: "red" },
  "mail-draft": { icon: MailOpenIcon, color: "amber" },
  "mail-marked": { icon: MailOpenIcon, color: "amber" },
  sheet: { icon: Table2Icon, color: "green" },
  program: { icon: TerminalIcon, color: "purple" },
  tool: { icon: WrenchIcon, color: "gray" },
  hidden: { icon: WrenchIcon, color: "gray" },
};
function Tile({ line: { what } }: { line: ReceiptLine }) {
  const kind =
    what.kind !== "hidden"
      ? what.kind
      : what.of === "event" || what.of === "program"
        ? what.of
        : what.of === "mail"
          ? "mail-marked"
          : "tool";
  const { icon: Icon, color } = TILE[kind];
  return (
    <span className="kin-rcp-tile" style={botTokens(color)} aria-hidden="true">
      <Icon size={20} />
    </span>
  );
}

/** A quiet line under the title, with its icon and tone. */
function Status({ icon, tone, children }: { icon: ReactNode; tone?: "ok" | "warn" | "bad"; children: ReactNode }) {
  return (
    <p className="kin-rcp-status" data-tone={tone}>
      {icon}
      <span>{children}</span>
    </p>
  );
}

/** What a line has to say before anything else happens to it: what it is, why, and at most two ways on. */
function Panel({
  icon,
  tone,
  title,
  text,
  children,
}: {
  icon: ReactNode;
  tone?: "warn" | "bad";
  title: string;
  text: ReactNode;
  children?: ReactNode;
}) {
  return (
    <div className="kin-rcp-panel" data-tone={tone} role={tone ? "alert" : "status"}>
      <span className="kin-rcp-panel-icon" aria-hidden="true">
        {icon}
      </span>
      <div className="min-w-0 flex-1">
        <p className="kin-rcp-panel-title">{title}</p>
        <div className="kin-rcp-panel-text">{text}</div>
        {children && <div className="kin-rcp-actions">{children}</div>}
      </div>
    </div>
  );
}

function Button({
  children,
  icon,
  look = "soft",
  onClick,
  disabled,
  label,
  expanded,
}: {
  children: ReactNode;
  icon?: ReactNode;
  look?: "soft" | "line" | "warn";
  onClick: () => void;
  disabled?: boolean;
  /** The whole of what it does, for who hears the page. */
  label?: string;
  expanded?: boolean;
}) {
  return (
    <button
      type="button"
      className="kin-rcp-btn"
      data-look={look}
      onClick={onClick}
      disabled={disabled}
      aria-label={label}
      aria-expanded={expanded}
    >
      {icon}
      <span>{children}</span>
    </button>
  );
}

/** Where the line stands in going back, in a panel of its own; null when there is nothing to say yet. */
function UndoPanel({ line, bot, offline }: { line: ReceiptLine; bot: Who; offline: boolean }) {
  const [open, setOpen] = useState(false);
  const refused = useReceiptStore((state) => state.refused[line.id]);
  const { undo } = line;
  const app = line.app.name;
  // Once the day is over there is nothing left to press here.
  const again = () =>
    line.late ? null : (
      <Button onClick={() => void undoLine(line.id)} disabled={offline} icon={<RefreshCwIcon size={15} />}>
        {t("receipt.again")}
      </Button>
    );
  if (refused === "signed-out")
    return (
      <Panel
        icon={<UnplugIcon size={18} />}
        tone="warn"
        title={t("receipt.signedOut", { app })}
        text={t("receipt.signedOutWhy", { when: whenText(line.until!) })}
      >
        <Button
          look="warn"
          onClick={() => {
            clearRefusal(line.id);
            openSettings("connectors");
          }}
        >
          {t("receipt.connect", { app })}
        </Button>
        {again()}
      </Panel>
    );
  if (refused === "app-level")
    return (
      <Panel
        icon={<LockIcon size={18} />}
        tone="warn"
        title={t("receipt.level", { bot: bot.name })}
        text={t("receipt.levelWhy", { bot: bot.name })}
      >
        {again()}
      </Panel>
    );
  if (refused === "unreachable" || refused === "unsent")
    return (
      <Panel
        icon={<CircleAlertIcon size={18} />}
        tone="bad"
        title={t("receipt.unreachable", { app })}
        text={t(refused === "unsent" ? "receipt.pressFailed" : "receipt.unreachableWhy")}
      >
        {again()}
      </Panel>
    );
  if (!undo || (line.late && undo.state === "moved")) return null;
  if (undo.state === "failed" || undo.state === "unknown")
    return (
      <Panel
        icon={undo.state === "failed" ? <CircleAlertIcon size={18} /> : <TriangleAlertIcon size={18} />}
        tone={undo.state === "failed" ? "bad" : "warn"}
        title={t(`receipt.${undo.state}`)}
        text={t(`receipt.${undo.state}Why`, { app })}
      >
        {again()}
      </Panel>
    );
  if (undo.state === "moved")
    return (
      <Panel
        icon={<PencilIcon size={18} />}
        tone="warn"
        title={undo.movedAt ? t("receipt.movedAt", { time: clock(undo.movedAt) }) : t("receipt.moved")}
        text={
          <>
            {undo.overlap ? t("receipt.movedOverlap") : t("receipt.movedApart", { bot: bot.name })}
            {open && line.what.kind === "event" && (
              <dl className="kin-rcp-change">
                <dt>{t("receipt.movedLeft", { bot: bot.name })}</dt>
                <dd>
                  {[t("receipt.quoted", { text: line.what.title }), eventWhen(line.what.start)]
                    .filter(Boolean)
                    .join(" · ")}
                </dd>
                <dt>{t("receipt.movedNow")}</dt>
                <dd>
                  {[t("receipt.quoted", { text: undo.now?.title ?? "" }), eventWhen(undo.now?.start)]
                    .filter(Boolean)
                    .join(" · ")}
                </dd>
              </dl>
            )}
          </>
        }
      >
        <Button look="warn" onClick={() => setOpen((value) => !value)} expanded={open}>
          {t(open ? "receipt.movedHide" : "receipt.movedShow")}
        </Button>
        <Button look="line" onClick={() => void undoLine(line.id, undo.seen)} disabled={offline}>
          {t("receipt.movedAnyway")}
        </Button>
      </Panel>
    );
  return null;
}

/** Sends the request to undo as a message of the person's: the bot tries under its usual levels and approvals. */
function AskButton({ line, ask, label, sent }: { line: ReceiptLine; ask: Ask; label: string; sent?: () => void }) {
  const [busy, setBusy] = useState(false);
  const go = async () => {
    setBusy(true);
    try {
      // Only what Kinbot knows of the call goes in it: an app's own words would speak in the person's name.
      await ask.send(
        t(line.what.kind === "mail-sent" ? "receipt.sentText" : "receipt.askText", {
          time: clock(line.at),
          app: line.app.name,
          tool: line.toolTitle,
        }),
      );
      sent?.();
      if (ask.now) await markAsked(line.id).catch(() => {});
    } catch (error) {
      toast(error instanceof Error ? error.message : t("words.sendThatFailed"));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Button onClick={() => void go()} disabled={busy} icon={<MessageSquareTextIcon size={15} />}>
      {busy ? t("receipt.askSending") : label}
    </Button>
  );
}

function Program({ line }: { line: ReceiptLine }) {
  const [open, setOpen] = useState(false);
  const id = useId();
  if (line.what.kind !== "program") return null;
  const { code, cut } = line.what;
  return (
    <>
      <Button look="line" onClick={() => setOpen((value) => !value)} expanded={open} icon={<TerminalIcon size={15} />}>
        {t(open ? "receipt.programHide" : "receipt.programShow")}
      </Button>
      {open && (
        <div id={id} className="kin-rcp-code scroll-thin" tabIndex={0} role="region" aria-label={t("receipt.program")}>
          {code ? <pre>{code}</pre> : <p>{t("receipt.programGone")}</p>}
          {code && cut && <p>{t("receipt.programCut")}</p>}
        </div>
      )}
    </>
  );
}

/** Which of the e-mails didn't go back, one by one. */
function Left({ line }: { line: ReceiptLine }) {
  const [open, setOpen] = useState(false);
  if (line.undo?.state !== "partial" || !line.undo.left.length) return null;
  const { left } = line.undo;
  return (
    <>
      <Button look="line" onClick={() => setOpen((value) => !value)} expanded={open}>
        {open ? t("receipt.leftHide") : t("receipt.leftShow", { count: left.length })}
      </Button>
      {open && (
        <ul className="kin-rcp-left">
          {left.map((one, index) => (
            <li key={index}>
              <span>{one.subject ? t("receipt.quoted", { text: one.subject }) : t("receipt.noSubject")}</span>
              <span className="kin-rcp-left-why">
                {[one.from, t(`receipt.leftWhy.${one.why}`)].filter(Boolean).join(" · ")}
              </span>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}

function Line({
  line,
  bot,
  ask,
  offline,
  place,
}: {
  line: ReceiptLine;
  bot: Who;
  ask: Ask | null;
  offline: boolean;
  /** Where and when, in the bot's day. */
  place?: string;
}) {
  const pressing = useReceiptStore((state) => state.pressing[line.id] === true);
  const refused = useReceiptStore((state) => state.refused[line.id]);
  const [asking, setAsking] = useState(false);
  const { undo } = line;
  const doing = pressing || undo?.state === "doing";
  const back = undo?.state === "done";
  const what = whatText(line);
  const settled = line.outcome === "done";
  const partial = undo?.state === "partial" ? undo : null;
  // Its day may run out with the page open: the gateway says so when it is pressed.
  const late = line.way === "undo" && (line.late || refused === "late");
  const fresh = settled && !undo && !doing && (!refused || late) && line.mayUndo;
  const askable = line.way === "ask" || late;
  const sentMail = line.what.kind === "mail-sent";
  const leftWords = partial
    ? (["deleted", "changed", "failed"] as const).flatMap((why) => {
        const count = partial.left.filter((one) => one.why === why).length;
        return count ? [t(`receipt.left.${why}`, { count })] : [];
      })
    : [];
  return (
    <li className="kin-rcp-line" data-back={back ? "" : undefined} data-way={line.way}>
      <Tile line={line} />
      <div className="kin-rcp-main">
        <div className="kin-rcp-words">
          <p className="kin-rcp-what">
            {doing ? <ShimmerText>{backText(line, "doing")}</ShimmerText> : back ? backText(line, "done") : what}
          </p>
          {doing ? (
            <Status icon={<RefreshCwIcon size={14} />} tone="ok">
              {t("receipt.doingNote")}
            </Status>
          ) : back ? (
            <Status icon={<CircleCheckIcon size={14} />} tone="ok">
              {undo.mine
                ? t("receipt.done.mine", { time: clock(undo.at) })
                : t("receipt.done.by", { name: undo.by ?? t("receipt.some"), time: clock(undo.at) })}
            </Status>
          ) : partial ? (
            <Status icon={<CircleAlertIcon size={14} />} tone="warn">
              {[t("receipt.partial", { back: partial.back, total: partial.total }), ...leftWords].join(" ")}
            </Status>
          ) : undo?.state === "gone" || refused === "gone" ? (
            <Status icon={<CircleCheckIcon size={14} />}>
              {`${t("receipt.gone")}. ${t("receipt.goneWhy", { app: line.app.name })}`}
            </Status>
          ) : (
            <p className="kin-rcp-detail">{detailText(line)}</p>
          )}
          {place && <p className="kin-rcp-detail">{place}</p>}
          {line.outcome === "sent" && <Status icon={<ClockIcon size={14} />}>{t("receipt.going")}</Status>}
          {(line.outcome === "unanswered" || line.outcome === "error") && (
            <Status icon={<TriangleAlertIcon size={14} />} tone="warn">
              {t(`receipt.${line.outcome}`)}
            </Status>
          )}
          {line.what.kind === "hidden" && line.outcome === "done" && (
            <Status icon={<LockIcon size={14} />}>{t("receipt.hiddenWhy")}</Status>
          )}
          {line.asked && !undo && (
            <Status icon={<MessageSquareTextIcon size={14} />}>
              {t("receipt.asked", { bot: bot.name, time: clock(line.asked.at) })}
            </Status>
          )}
        </div>
        <div className="kin-rcp-actions" data-end="">
          {line.what.kind === "program" ? (
            <Program line={line} />
          ) : partial ? (
            <>
              <Left line={line} />
              {partial.again && !line.late && line.mayUndo && !doing && (
                <Button onClick={() => void undoLine(line.id)} disabled={offline}>
                  {t("receipt.again")}
                </Button>
              )}
            </>
          ) : line.way === "undo" && fresh && !late ? (
            <Button
              icon={<Undo2Icon size={16} />}
              onClick={() => void undoLine(line.id)}
              disabled={offline}
              label={t("receipt.undoOf", { what })}
            >
              {t("receipt.undo")}
            </Button>
          ) : askable && fresh && ask && !line.asked ? (
            <Button
              look="line"
              icon={<MessageSquareTextIcon size={16} />}
              onClick={() => setAsking(true)}
              disabled={offline || asking}
              label={t("receipt.askOf", { what })}
            >
              {t("receipt.ask")}
            </Button>
          ) : line.way === "none" && settled && line.what.kind !== "hidden" ? (
            <button
              type="button"
              className="kin-rcp-cant"
              aria-expanded={asking}
              aria-label={t("receipt.cantOf", { what })}
              onClick={() => setAsking((value) => !value)}
            >
              <LockIcon size={15} aria-hidden="true" />
              {t("receipt.cant")}
            </button>
          ) : null}
        </div>
      </div>
      {line.mayUndo && !doing && (line.way === "undo" || refused) && settled && (
        <UndoPanel line={line} bot={bot} offline={offline} />
      )}
      {asking && askable && ask && !line.asked && (
        <Panel
          icon={late ? <ClockIcon size={18} /> : <MessageSquareTextIcon size={18} />}
          title={late ? t("receipt.late") : t("receipt.askTitle", { bot: bot.name })}
          text={t(late ? "receipt.lateWhy" : "receipt.askWhy", { bot: bot.name })}
        >
          <AskButton
            line={line}
            ask={ask}
            label={late ? t("receipt.lateAsk", { bot: bot.name }) : t("receipt.askGo")}
            sent={() => setAsking(false)}
          />
          <Button look="line" onClick={() => setAsking(false)}>
            {t("receipt.askNo")}
          </Button>
        </Panel>
      )}
      {asking && line.way === "none" && (
        <Panel
          icon={<LockIcon size={18} />}
          title={t("receipt.cant")}
          text={sentMail ? t("receipt.sentWhy", { bot: bot.name }) : t("receipt.cantWhy")}
        >
          {sentMail && ask && line.mayUndo && !line.asked && (
            <AskButton line={line} ask={ask} label={t("receipt.sentAgain")} sent={() => setAsking(false)} />
          )}
        </Panel>
      )}
    </li>
  );
}

const useOffline = () => useApp((state) => state.offline);

/** The card: what one turn changed. Nothing at all when it changed nothing. */
export function ReceiptCard({
  lines,
  bot,
  ask,
  room = false,
  extra,
}: {
  lines: readonly ReceiptLine[];
  bot: Who;
  ask: Ask | null;
  /** In a room others read it too: the title says whose it is. */
  room?: boolean;
  extra?: ReactNode;
}) {
  const phone = usePhone();
  const offline = useOffline();
  const [all, setAll] = useState(false);
  const first = useMemo(() => firstLines(lines, phone ? 3 : 5), [lines, phone]);
  if (!lines.length) return null;
  const shown = all ? lines : first;
  const more = first.length < lines.length;
  const until = untilOf(lines);
  const foot = offline
    ? t("receipt.offline")
    : until === "over"
      ? t("receipt.untilOver")
      : until
        ? t(more && phone ? "receipt.untilShort" : "receipt.until", { when: whenText(until.at) })
        : null;
  return (
    <div className="kin-rcp fade-up" data-room={room ? "" : undefined} style={botTokens(bot.color)}>
      <section
        className={clsx("kin-rcp-card", !phone && !room && "kin-did-indent")}
        aria-label={room ? t("receipt.titleRoom", { bot: bot.name }) : t("receipt.title")}
      >
        <header className="kin-rcp-head">
          <ListChecksIcon size={20} aria-hidden="true" className="kin-rcp-head-icon" />
          <div className="min-w-0">
            <h3 className="kin-rcp-title">{room ? t("receipt.titleRoom", { bot: bot.name }) : t("receipt.title")}</h3>
            <p className="kin-rcp-count">{countText(lines)}</p>
          </div>
        </header>
        <ul className="kin-rcp-lines">
          {shown.map((line) => (
            <Line key={line.id} line={line} bot={bot} ask={ask} offline={offline} />
          ))}
        </ul>
        {(foot || more) && (
          <footer className="kin-rcp-foot">
            {more && (
              <button
                type="button"
                className="kin-rcp-all"
                aria-expanded={all}
                onClick={() => setAll((value) => !value)}
              >
                {all ? t("receipt.fewer") : t("receipt.all", { count: lines.length })}
                <ChevronDownIcon size={14} aria-hidden="true" className={clsx(all && "rotate-180")} />
              </button>
            )}
            {foot && (
              <p className="kin-rcp-until">
                {offline ? <WifiOffIcon size={14} aria-hidden="true" /> : <ClockIcon size={14} aria-hidden="true" />}
                <span>{foot}</span>
              </p>
            )}
          </footer>
        )}
      </section>
      {extra}
    </div>
  );
}

/** Midnight here, as the day starts for the person. */
const midnight = () => new Date(new Date().setHours(0, 0, 0, 0)).toISOString();

/** "Everything Atlas did today": the row, and the sheet it opens. */
function DayRow({ bot, here, threadId }: { bot: Who; here: number; threadId: string }) {
  const [open, setOpen] = useState(false);
  const since = midnight();
  const book = useReceipts({ bot: bot.slug, since });
  const offline = useOffline();
  const phone = usePhone();
  const lines = book && book !== "failed" ? book.lines : [];
  const missing =
    book && book !== "failed"
      ? [
          ...book.lost.map((one) => ["lost", one.at] as const),
          ...book.cut.map((one) => ["cut", one.at] as const),
        ].filter(([, at]) => at >= since)
      : [];
  // Only where the day has more than what is right above it.
  if (lines.length <= here && !missing.length) return null;
  const place = (line: ReceiptLine) =>
    `${clock(line.at)} · ${t(
      line.threadId === null
        ? "receipt.place.unknown"
        : line.threadId === threadId
          ? "receipt.place.here"
          : line.roomId
            ? "receipt.place.room"
            : "receipt.place.other",
    )}`;
  const title = t("receipt.day", { bot: bot.name });
  return (
    <>
      <button
        type="button"
        className={clsx("kin-rcp-day", !phone && "kin-did-indent")}
        onClick={() => setOpen(true)}
        aria-label={t("receipt.dayOpen", { bot: bot.name, count: lines.length })}
      >
        <ListChecksIcon size={18} aria-hidden="true" />
        <span className="min-w-0 flex-1">{title}</span>
        {book && book !== "failed" && <span className="kin-rcp-day-count">{fmt.number(lines.length)}</span>}
        <ChevronRightIcon size={16} aria-hidden="true" />
      </button>
      {open && (
        <Modal onClose={() => setOpen(false)} title={title} className="kin-rcp-sheet w-[620px]">
          <div className="kin-rcp-sheet-body" style={botTokens(bot.color)}>
            <p className="kin-rcp-sheet-sub">{t("receipt.daySub")}</p>
            {book === "failed" ? (
              <p role="alert" className="kin-rcp-sheet-note">
                {t("receipt.dayFailed")}
              </p>
            ) : lines.length === 0 ? (
              <p className="kin-rcp-sheet-note">{t("receipt.dayEmpty")}</p>
            ) : (
              <ul className="kin-rcp-lines kin-rcp-day-lines">
                {lines.toReversed().map((line) => (
                  <Line
                    key={line.id}
                    line={line}
                    bot={bot}
                    // Asked in the conversation it was done in, and nowhere else.
                    ask={line.threadId && !line.roomId ? chatAsk(bot.slug, line.threadId) : null}
                    offline={offline}
                    place={place(line)}
                  />
                ))}
              </ul>
            )}
            {missing.map(([why, at]) => (
              <p key={why + at} className="kin-rcp-sheet-note" data-tone="warn">
                {t(`receipt.${why}`, { when: whenText(at) })}
              </p>
            ))}
            <p className="kin-rcp-sheet-note">{t("receipt.dayLimits")}</p>
          </div>
        </Modal>
      )}
    </>
  );
}

const chatAsk = (slug: string, threadId: string): Ask => ({
  now: true,
  send: async (text) => void (await sendMessage(slug, text, [], threadId)),
});

type Log = NonNullable<ReturnType<typeof useWorkLog>>;
type Places = { byRun: Map<string, ReceiptLine[]>; anchors: Map<string, string>; last: string | undefined };
/** Worked out once for every entry of the conversation that asks. */
const known = new WeakMap<Log, { book: ReceiptBook; places: Places }>();
function placesOf(log: Log, book: ReceiptBook): Places {
  const had = known.get(log);
  if (had?.book === book) return had.places;
  const runs = Object.values(log.runs);
  const byRun = linesByRun(book.lines, runs);
  // While the turn runs its steps say what is going on; the receipt comes with its end.
  for (const run of runs) if (runIsActive(run)) byRun.delete(run.id);
  const anchors = blockAnchors(byRun, log.grouped, log.entries);
  // The conversation's last one: the row of the whole day goes under it.
  const order = new Map(log.entries.map((entry) => [entry.id, entry.ordinal]));
  const last = [...anchors.keys()].toSorted((a, b) => order.get(a)! - order.get(b)!).at(-1);
  const places = { byRun, anchors, last };
  known.set(log, { book, places });
  return places;
}

/** In a chat: the receipt of the turn whose last entry this is, before the rest of "What I did". */
export function ChatReceipt({
  entryId,
  bot,
  identity,
  threadId,
  readOnly,
}: {
  entryId: string;
  bot: Bot;
  identity: Pick<Bot, "name" | "color">;
  threadId: string;
  readOnly?: boolean;
}) {
  const log = useWorkLog();
  const book = useReceipts({ thread: threadId });
  const places = log && book && book !== "failed" && book.lines.length ? placesOf(log, book) : null;
  const runId = places?.anchors.get(entryId);
  const lines = runId ? places!.byRun.get(runId) : undefined;
  if (!lines?.length) return null;
  const who = { slug: bot.slug, name: identity.name || bot.name, color: identity.color };
  return (
    <ReceiptCard
      lines={lines}
      bot={who}
      ask={readOnly ? null : chatAsk(bot.slug, threadId)}
      extra={places!.last === entryId ? <DayRow bot={who} here={lines.length} threadId={threadId} /> : null}
    />
  );
}

/** In a room: under a bot's answer, what it did for it. Asking is a message of the room's, so the words go in its composer. */
export function RoomReceipt({
  roomId,
  member,
  at,
  replies,
  fill,
}: {
  roomId: string;
  member: { slug: string; name: string; color?: string };
  at: string;
  replies: readonly { slug: string; at: string }[];
  fill: (text: string) => void;
}) {
  const book = useReceipts({ room: roomId });
  const lines = useMemo(
    () => (book && book !== "failed" ? linesOfReply(book.lines, { slug: member.slug, at }, replies) : []),
    [book, member.slug, at, replies],
  );
  return (
    <ReceiptCard
      lines={lines}
      bot={member}
      room
      ask={{ now: false, send: async (text) => fill(`@${member.name} ${text}`) }}
    />
  );
}
