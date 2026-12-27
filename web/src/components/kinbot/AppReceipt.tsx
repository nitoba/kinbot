// "What I did in your apps" (section 53 of the design): the first part of "What I did", always open, with what the bot changed in
// apps without asking. Each line is Undo (Kinbot does it), Ask to undo (the bot tries, in a turn of its own) or can't be undone. What
// can't be undone, or isn't known, is never folded away. The words here are Kinbot's; what an app or a bot wrote is plain text.
import { Addresses } from "./Addresses";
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
  RepeatIcon,
  SearchXIcon,
  Table2Icon,
  TerminalIcon,
  TriangleAlertIcon,
  Undo2Icon,
  UnplugIcon,
  UsersIcon,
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
  linesLeft,
  linesOfReply,
  linesUnanswered,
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
        {t("appReceipt.again")}
      </Button>
    );
  if (refused === "signed-out")
    return (
      <Panel
        icon={<UnplugIcon size={18} />}
        tone="warn"
        title={t("appReceipt.signedOut", { app })}
        text={t("appReceipt.signedOutWhy", { when: whenText(line.until!) })}
      >
        <Button
          look="warn"
          onClick={() => {
            clearRefusal(line.id);
            openSettings("connectors");
          }}
        >
          {t("appReceipt.connect", { app })}
        </Button>
        {again()}
      </Panel>
    );
  if (refused === "app-level")
    return (
      <Panel
        icon={<LockIcon size={18} />}
        tone="warn"
        title={t("appReceipt.level", { bot: bot.name })}
        text={t("appReceipt.levelWhy", { bot: bot.name })}
      >
        {again()}
      </Panel>
    );
  if (refused === "account-level")
    return (
      <Panel
        icon={<LockIcon size={18} />}
        tone="warn"
        title={t("appReceipt.accountLevel", { bot: bot.name })}
        text={t("appReceipt.accountLevelWhy", { bot: bot.name, app })}
      >
        {again()}
      </Panel>
    );
  if (refused === "other-account")
    return (
      <Panel
        icon={<UnplugIcon size={18} />}
        tone="warn"
        title={t("appReceipt.otherAccount", { app })}
        text={t("appReceipt.otherAccountWhy")}
      >
        <Button look="warn" onClick={() => openSettings("connectors")}>
          {t("appReceipt.connect", { app })}
        </Button>
        {again()}
      </Panel>
    );
  if (refused === "unreachable" || refused === "unsent" || refused === "unsure")
    return (
      <Panel
        icon={refused === "unsure" ? <TriangleAlertIcon size={18} /> : <CircleAlertIcon size={18} />}
        tone={refused === "unsure" ? "warn" : "bad"}
        title={refused === "unreachable" ? t("appReceipt.unreachable", { app }) : t(`appReceipt.${refused}Title`)}
        text={t(refused === "unreachable" ? "appReceipt.unreachableWhy" : `appReceipt.${refused}`)}
      >
        {again()}
      </Panel>
    );
  if (!undo || (line.late && undo.state === "moved")) return null;
  if (undo.state === "wider")
    return (
      <Panel
        icon={undo.why === "guests" ? <UsersIcon size={18} /> : <RepeatIcon size={18} />}
        tone="warn"
        title={t(`appReceipt.wider.${undo.why}`)}
        text={t(`appReceipt.wider.${undo.why}Why`)}
      />
    );
  if (undo.state === "refused" || undo.state === "approve")
    return (
      <Panel
        icon={undo.state === "approve" ? <LockIcon size={18} /> : <CircleAlertIcon size={18} />}
        tone="warn"
        title={t(`appReceipt.${undo.state}`)}
        text={t(`appReceipt.${undo.state}Why`)}
      />
    );
  if (undo.state === "failed" || undo.state === "unknown" || undo.state === "missing")
    return (
      <Panel
        icon={
          undo.state === "failed" ? (
            <CircleAlertIcon size={18} />
          ) : undo.state === "missing" ? (
            <SearchXIcon size={18} />
          ) : (
            <TriangleAlertIcon size={18} />
          )
        }
        tone={undo.state === "failed" ? "bad" : "warn"}
        title={t(`appReceipt.${undo.state}`)}
        text={t(`appReceipt.${undo.state}Why`, { app })}
      >
        {again()}
      </Panel>
    );
  if (undo.state === "moved")
    return (
      <Panel
        icon={<PencilIcon size={18} />}
        tone="warn"
        title={undo.movedAt ? t("appReceipt.movedAt", { time: clock(undo.movedAt) }) : t("appReceipt.moved")}
        text={
          <>
            {undo.overlap ? t("appReceipt.movedOverlap") : t("appReceipt.movedApart", { bot: bot.name })}
            {open && line.what.kind === "event" && (
              <dl className="kin-rcp-change">
                <dt>{t("appReceipt.movedLeft", { bot: bot.name })}</dt>
                <dd>
                  {[t("appReceipt.quoted", { text: line.what.title }), eventWhen(line.what.start)]
                    .filter(Boolean)
                    .join(" · ")}
                </dd>
                <dt>{t("appReceipt.movedNow")}</dt>
                <dd>
                  {[t("appReceipt.quoted", { text: undo.now?.title ?? "" }), eventWhen(undo.now?.start)]
                    .filter(Boolean)
                    .join(" · ")}
                </dd>
              </dl>
            )}
          </>
        }
      >
        <Button look="warn" onClick={() => setOpen((value) => !value)} expanded={open}>
          {t(open ? "appReceipt.movedHide" : "appReceipt.movedShow")}
        </Button>
        <Button look="line" onClick={() => void undoLine(line.id, undo.seen)} disabled={offline}>
          {t("appReceipt.movedAnyway")}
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
        t(line.what.kind === "mail-sent" ? "appReceipt.sentText" : "appReceipt.askText", {
          time: clock(line.at),
          app: line.app.name,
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
      {busy ? t("appReceipt.askSending") : label}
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
        {t(open ? "appReceipt.programHide" : "appReceipt.programShow")}
      </Button>
      {open && (
        <div
          id={id}
          className="kin-rcp-code scroll-thin"
          tabIndex={0}
          role="region"
          aria-label={t("appReceipt.program")}
        >
          {code ? <pre>{code}</pre> : <p>{t("appReceipt.programGone")}</p>}
          {code && cut && <p>{t("appReceipt.programCut")}</p>}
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
        {open ? t("appReceipt.leftHide") : t("appReceipt.leftShow", { count: left.length })}
      </Button>
      {open && (
        <ul className="kin-rcp-left">
          {left.map((one, index) => (
            <li key={index}>
              <span>{one.subject ? t("appReceipt.quoted", { text: one.subject }) : t("appReceipt.noSubject")}</span>
              <span className="kin-rcp-left-why">
                {[one.from, t(`appReceipt.leftWhy.${one.why}`)].filter(Boolean).join(" · ")}
              </span>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}

/** Undo tried, and no use trying again: what is left is asking the bot. */
const WONT = new Set(["wider", "refused", "approve"]);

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
  // Undo tried and not done stays askable: once its day is over, or when Kinbot itself won't.
  const stuck =
    WONT.has(undo?.state ?? "") ||
    refused === "account-level" ||
    (partial !== null && !partial.again && partial.left.some((one) => one.why === "failed")) ||
    (late && !!undo && !["done", "gone", "doing"].includes(undo.state));
  const mayAsk =
    !!ask && !line.asked && settled && !doing && line.mayUndo && (stuck || (fresh && (line.way === "ask" || late)));
  const askButton = mayAsk && (
    <Button
      look="line"
      icon={<MessageSquareTextIcon size={16} />}
      onClick={() => setAsking(true)}
      disabled={offline || asking}
      label={t("appReceipt.askOf", { what })}
    >
      {t("appReceipt.ask")}
    </Button>
  );
  const sentMail = line.what.kind === "mail-sent";
  const leftWords = partial
    ? (["deleted", "changed", "missing", "failed"] as const).flatMap((why) => {
        const count = partial.left.filter((one) => one.why === why).length;
        return count ? [t(`appReceipt.left.${why}`, { count })] : [];
      })
    : [];
  return (
    <li className="kin-rcp-line" data-back={back ? "" : undefined} data-way={line.way}>
      <Tile line={line} />
      <div className="kin-rcp-main">
        <div className="kin-rcp-words">
          <p className="kin-rcp-what">
            {doing ? (
              <ShimmerText>{backText(line, "doing")}</ShimmerText>
            ) : back ? (
              backText(line, "done")
            ) : (
              <Addresses text={what} />
            )}
          </p>
          {doing ? (
            <Status icon={<RefreshCwIcon size={14} />} tone="ok">
              {t("appReceipt.doingNote")}
            </Status>
          ) : back ? (
            <Status icon={<CircleCheckIcon size={14} />} tone="ok">
              {undo.mine
                ? t("appReceipt.done.mine", { time: clock(undo.at) })
                : t("appReceipt.done.by", { name: undo.by ?? t("appReceipt.some"), time: clock(undo.at) })}
            </Status>
          ) : partial ? (
            <Status icon={<CircleAlertIcon size={14} />} tone="warn">
              {[t("appReceipt.partial", { back: partial.back, total: partial.total }), ...leftWords].join(" ")}
            </Status>
          ) : undo?.state === "gone" || refused === "gone" ? (
            <Status icon={<CircleCheckIcon size={14} />}>
              {t(undo?.state === "gone" ? "appReceipt.gone" : "appReceipt.notHere")}
            </Status>
          ) : (
            <p className="kin-rcp-detail">
              <Addresses text={detailText(line)} />
            </p>
          )}
          {place && <p className="kin-rcp-detail">{place}</p>}
          {line.outcome === "sent" && <Status icon={<ClockIcon size={14} />}>{t("appReceipt.going")}</Status>}
          {(line.outcome === "unanswered" || line.outcome === "error" || line.outcome === "waiting") && (
            <Status icon={<TriangleAlertIcon size={14} />} tone="warn">
              {t(`appReceipt.${line.outcome}`)}
            </Status>
          )}
          {!line.mayUndo && line.way !== "none" && line.outcome === "done" && (
            <Status icon={<LockIcon size={14} />}>{t("appReceipt.hiddenWhy")}</Status>
          )}
          {line.asked && (!undo || stuck) && (
            <Status icon={<MessageSquareTextIcon size={14} />}>
              {t("appReceipt.asked", { bot: bot.name, time: clock(line.asked.at) })}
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
                  {t("appReceipt.again")}
                </Button>
              )}
              {askButton}
            </>
          ) : line.way === "undo" && fresh && !late ? (
            <Button
              icon={<Undo2Icon size={16} />}
              onClick={() => void undoLine(line.id)}
              disabled={offline}
              label={t("appReceipt.undoOf", { what })}
            >
              {t("appReceipt.undo")}
            </Button>
          ) : askButton ? (
            askButton
          ) : line.way === "none" && settled && line.what.kind !== "hidden" ? (
            <button
              type="button"
              className="kin-rcp-cant"
              aria-expanded={asking}
              aria-label={t("appReceipt.cantOf", { what })}
              onClick={() => setAsking((value) => !value)}
            >
              <LockIcon size={15} aria-hidden="true" />
              {t("appReceipt.cant")}
            </button>
          ) : null}
        </div>
      </div>
      {line.mayUndo && !doing && (line.way === "undo" || refused || WONT.has(undo?.state ?? "")) && settled && (
        <UndoPanel line={line} bot={bot} offline={offline} />
      )}
      {asking && mayAsk && ask && (
        <Panel
          icon={late ? <ClockIcon size={18} /> : <MessageSquareTextIcon size={18} />}
          title={late ? t("appReceipt.late") : t("appReceipt.askTitle", { bot: bot.name })}
          text={t(late ? "appReceipt.lateWhy" : "appReceipt.askWhy", { bot: bot.name })}
        >
          <AskButton
            line={line}
            ask={ask}
            label={late ? t("appReceipt.lateAsk", { bot: bot.name }) : t("appReceipt.askGo")}
            sent={() => setAsking(false)}
          />
          <Button look="line" onClick={() => setAsking(false)}>
            {t("appReceipt.askNo")}
          </Button>
        </Panel>
      )}
      {asking && line.way === "none" && (
        <Panel
          icon={<LockIcon size={18} />}
          title={t("appReceipt.cant")}
          text={sentMail ? t("appReceipt.sentWhy", { bot: bot.name }) : t("appReceipt.cantWhy")}
        >
          {sentMail && ask && line.mayUndo && !line.asked && (
            <AskButton line={line} ask={ask} label={t("appReceipt.sentAgain")} sent={() => setAsking(false)} />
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
    ? t("appReceipt.offline")
    : until === "over"
      ? t("appReceipt.untilOver")
      : until
        ? t(more && phone ? "appReceipt.untilShort" : "appReceipt.until", { when: whenText(until.at) })
        : null;
  return (
    <div className="kin-rcp fade-up" data-room={room ? "" : undefined} style={botTokens(bot.color)}>
      <section
        className={clsx("kin-rcp-card", !phone && !room && "kin-did-indent")}
        aria-label={room ? t("appReceipt.titleRoom", { bot: bot.name }) : t("appReceipt.title")}
      >
        <header className="kin-rcp-head">
          <ListChecksIcon size={20} aria-hidden="true" className="kin-rcp-head-icon" />
          <div className="min-w-0">
            <h3 className="kin-rcp-title">
              {room ? t("appReceipt.titleRoom", { bot: bot.name }) : t("appReceipt.title")}
            </h3>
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
                {all ? t("appReceipt.fewer") : t("appReceipt.all", { count: lines.length })}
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

/** That there are older lines the answer has no room for: never one that can't be undone. */
function More({ book }: { book: ReceiptBook }) {
  if (!book.more) return null;
  return <p className="kin-rcp-sheet-note">{t("appReceipt.more", { count: book.more.count })}</p>;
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
  const elsewhere = book && book !== "failed" ? book.elsewhere : [];
  const total =
    lines.length +
    elsewhere.reduce((sum, one) => sum + one.count, 0) +
    (book && book !== "failed" ? (book.more?.count ?? 0) : 0);
  const missing =
    book && book !== "failed"
      ? [
          ...book.lost.map((one) => ["lost", one.at] as const),
          ...book.cut.map((one) => ["cut", one.at] as const),
        ].filter(([, at]) => at >= since)
      : [];
  // Only where the day has more than what is right above it.
  if (total <= here && !missing.length) return null;
  const place = (line: ReceiptLine) =>
    `${clock(line.at)} · ${t(
      line.threadId === null
        ? "appReceipt.place.unknown"
        : line.threadId === threadId
          ? "appReceipt.place.here"
          : line.roomId
            ? "appReceipt.place.room"
            : "appReceipt.place.other",
    )}`;
  const title = t("appReceipt.day", { bot: bot.name });
  return (
    <>
      <button
        type="button"
        className={clsx("kin-rcp-day", !phone && "kin-did-indent")}
        onClick={() => setOpen(true)}
        aria-label={t("appReceipt.dayOpen", { bot: bot.name, count: total })}
      >
        <ListChecksIcon size={18} aria-hidden="true" />
        <span className="min-w-0 flex-1">{title}</span>
        {book && book !== "failed" && <span className="kin-rcp-day-count">{fmt.number(total)}</span>}
        <ChevronRightIcon size={16} aria-hidden="true" />
      </button>
      {open && (
        <Modal onClose={() => setOpen(false)} title={title} className="kin-rcp-sheet w-[620px]">
          <div className="kin-rcp-sheet-body" style={botTokens(bot.color)}>
            <p className="kin-rcp-sheet-sub">{t("appReceipt.daySub")}</p>
            {book === "failed" ? (
              <p role="alert" className="kin-rcp-sheet-note">
                {t("appReceipt.dayFailed")}
              </p>
            ) : total === 0 ? (
              <p className="kin-rcp-sheet-note">{t("appReceipt.dayEmpty")}</p>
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
            {book && book !== "failed" && <More book={book} />}
            {elsewhere.length > 0 && (
              <section className="kin-rcp-elsewhere" aria-label={t("appReceipt.elsewhere")}>
                <h3>
                  <LockIcon size={14} aria-hidden="true" /> {t("appReceipt.elsewhere")}
                </h3>
                <ul>
                  {elsewhere.map((one) => (
                    <li key={one.app}>
                      <span>{one.app || t("appReceipt.program")}</span>
                      <span>{t("appReceipt.elsewhereCount", { count: one.count })}</span>
                    </li>
                  ))}
                </ul>
                <p>{t("appReceipt.elsewhereWhy")}</p>
              </section>
            )}
            {missing.map(([why, at]) => (
              <p key={why + at} className="kin-rcp-sheet-note" data-tone="warn">
                {t(`appReceipt.${why}`, { when: whenText(at) })}
              </p>
            ))}
            <p className="kin-rcp-sheet-note">{t("appReceipt.dayLimits")}</p>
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
type Places = {
  byRun: Map<string, ReceiptLine[]>;
  anchors: Map<string, string>;
  last: string | undefined;
  /** What no turn on screen has a place for. */
  left: ReceiptLine[];
};
/** Worked out once for every entry of the conversation that asks. */
const known = new WeakMap<Log, { book: ReceiptBook; places: Places }>();
function placesOf(log: Log, book: ReceiptBook): Places {
  const had = known.get(log);
  if (had?.book === book) return had.places;
  const runs = Object.values(log.runs);
  const byRun = linesByRun(book.lines, runs);
  const shown = new Set<ReceiptLine>();
  // While the turn runs its steps say what is going on; the receipt comes with its end.
  for (const run of runs)
    if (runIsActive(run)) {
      for (const line of byRun.get(run.id) ?? []) shown.add(line);
      byRun.delete(run.id);
    }
  const anchors = blockAnchors(byRun, log.grouped, log.entries);
  // The conversation's last one: the row of the whole day goes under it.
  const order = new Map(log.entries.map((entry) => [entry.id, entry.ordinal]));
  const last = [...anchors.keys()].toSorted((a, b) => order.get(a)! - order.get(b)!).at(-1);
  for (const runId of anchors.values()) for (const line of byRun.get(runId)!) shown.add(line);
  const places = { byRun, anchors, last, left: linesLeft(book.lines, shown, runs) };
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
      extra={
        places!.last === entryId && !places!.left.length ? (
          <DayRow bot={who} here={lines.length} threadId={threadId} />
        ) : null
      }
    />
  );
}

/** At the end of a chat: what no turn has a place for, and the bot's day when no receipt above has it. */
export function ChatReceiptEnd({
  bot,
  identity,
  threadId,
  readOnly,
}: {
  bot: Bot;
  identity: Pick<Bot, "name" | "color">;
  threadId: string;
  readOnly?: boolean;
}) {
  const log = useWorkLog();
  const book = useReceipts({ thread: threadId });
  // Before the conversation is there, everything would seem to have no place in it.
  const loaded = useApp((state) => state.threadData[threadId]?.loaded === true);
  if (!loaded || !log || !book || book === "failed") return null;
  const { left, last } = placesOf(log, book);
  const who = { slug: bot.slug, name: identity.name || bot.name, color: identity.color };
  const day = !last || left.length ? <DayRow bot={who} here={left.length} threadId={threadId} /> : null;
  return (
    <>
      <More book={book} />
      {left.length ? (
        <ReceiptCard lines={left} bot={who} ask={readOnly ? null : chatAsk(bot.slug, threadId)} extra={day} />
      ) : (
        day && <div className="kin-rcp">{day}</div>
      )}
    </>
  );
}

type Member = { slug: string; name: string; color?: string };
type Said = { slug: string; at: string };
/** How asking goes in a room: the words to a bot, sent or put in the composer; null where the person can't write. */
export type RoomAsk = { now: boolean; send: (text: string, member: Member) => Promise<void> } | null;
const askOf = (ask: RoomAsk, member: Member): Ask | null =>
  ask && { now: ask.now, send: (text) => ask.send(text, member) };

/** In a room, or a person's private chat: under a bot's answer, what it did for it. */
export function RoomReceipt({
  roomId,
  member,
  at,
  replies,
  ask,
}: {
  roomId: string;
  member: Member;
  at: string;
  replies: readonly Said[];
  ask: RoomAsk;
}) {
  const book = useReceipts({ room: roomId });
  const lines = useMemo(
    () => (book && book !== "failed" ? linesOfReply(book.lines, { slug: member.slug, at }, replies) : []),
    [book, member.slug, at, replies],
  );
  return <ReceiptCard lines={lines} bot={member} room ask={askOf(ask, member)} />;
}

/** At a room's end: what a bot did in a turn that stopped before its answer. */
export function RoomReceiptEnd({
  roomId,
  members,
  replies,
  busy,
  ask,
}: {
  roomId: string;
  members: readonly Member[];
  replies: readonly Said[];
  /** The bots at work now. */
  busy: ReadonlySet<string>;
  ask: RoomAsk;
}) {
  const book = useReceipts({ room: roomId });
  if (!book || book === "failed") return null;
  const left = linesUnanswered(book.lines, replies, busy);
  return (
    <>
      <More book={book} />
      {[...new Set(left.map((line) => line.bot.slug))].map((slug) => {
        const lines = left.filter((line) => line.bot.slug === slug);
        // One that left the room is known by what the receipt calls it.
        const member = members.find((one) => one.slug === slug) ?? lines[0]!.bot;
        return <ReceiptCard key={slug} lines={lines} bot={member} room ask={askOf(ask, member)} />;
      })}
    </>
  );
}
