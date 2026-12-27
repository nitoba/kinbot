// A room's long work: what a bot left running, with the time counting, its last lines and "Stop"; and how it ended. And a turn that was
// cut, with "Go on from here". What the work is called is the bot's own words, in quotes and never as the card's.
import { useEffect, useRef, useState } from "react";
import type { WorkOutput } from "../../../../shared/long-work.mts";
import {
  BellIcon,
  CheckIcon,
  CircleHelpIcon,
  ClockIcon,
  RefreshCwIcon,
  SquareIcon,
  TerminalIcon,
  TriangleAlertIcon,
} from "../../icons";
import { fmt, t } from "../../lib/i18n";
import type { RoomTurn } from "../../lib/rooms";
import { clockTime } from "../../lib/messageTime";
import { clock, goOnTurn, lasted, limitWords, readWork, stopWork, type RoomLongWork } from "../../lib/kinbot/roomWork";
import { useArmed } from "../../lib/kinbot/useArmed";
import { toast } from "../../store";
import { Pill, Spinner } from "../ui";
import { Tile } from "./finish";

const said = (error: unknown, otherwise: string) =>
  error instanceof Error && error.message ? error.message : otherwise;

function Counting({ since }: { since: string }) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);
  const ran = now - Date.parse(since);
  return (
    <span className="kin-work-clock" role="timer" aria-label={t("roomWork.elapsed", { time: lasted(ran) })}>
      {clock(ran)}
    </span>
  );
}

const READ_AGAIN_MS = 5_000;
function LastLines({ roomId, work }: { roomId: string; work: RoomLongWork }) {
  const [read, setRead] = useState<WorkOutput | "failed" | null>(null);
  const box = useRef<HTMLPreElement>(null);
  const over = !!work.end;
  useEffect(() => {
    let gone = false;
    const look = () =>
      readWork(roomId, work.id).then(
        (output) => !gone && setRead(output),
        () => !gone && setRead((had) => had ?? "failed"),
      );
    void look();
    const timer = over ? undefined : window.setInterval(() => void look(), READ_AGAIN_MS);
    return () => {
      gone = true;
      window.clearInterval(timer);
    };
  }, [roomId, work.id, over]);
  const text = read && read !== "failed" ? read.text : null;
  useEffect(() => {
    if (text && box.current) box.current.scrollTop = box.current.scrollHeight;
  }, [text]);
  if (!read) return <Spinner size={16} />;
  if (!text)
    return (
      <p className="kin-work-none">
        {t(
          read === "failed"
            ? "roomWork.outputFailed"
            : text === null
              ? "roomWork.unread"
              : over
                ? "roomWork.emptyOver"
                : "roomWork.empty",
        )}
      </p>
    );
  return (
    <pre ref={box} tabIndex={0} aria-label={t("roomWork.outputOf")} className="kin-work-lines scroll-thin">
      {text}
    </pre>
  );
}

const LOOKS = {
  done: { tone: "success", Icon: CheckIcon, title: "roomWork.done" },
  failed: { tone: "danger", Icon: TriangleAlertIcon, title: "roomWork.failed" },
  stopped: { tone: undefined, Icon: SquareIcon, title: "roomWork.stopped" },
  ended: { tone: undefined, Icon: CheckIcon, title: "roomWork.ended" },
  lost: { tone: "warn", Icon: CircleHelpIcon, title: "roomWork.lost" },
} as const;

export function RoomWorkCard({
  roomId,
  work,
  name,
  notices,
}: {
  roomId: string;
  work: RoomLongWork;
  name: string;
  /** Whether the room tells the person when a bot answers. */
  notices: boolean;
}) {
  const [open, setOpen] = useState(false);
  const what = work.what ? `“${work.what.replaceAll(/[“”]/gu, '"')}”` : t("roomWork.untitled");
  if (work.end) {
    const { tone, Icon, title } = LOOKS[work.end];
    const time = lasted(Date.parse(work.endedAt ?? work.startedAt) - Date.parse(work.startedAt));
    return (
      <section className="kin-cut kin-work fade-up" data-tone={tone} data-work={work.end} role="status">
        <Tile size={42} tint={tone}>
          <Icon size={19} />
        </Tile>
        <div className="kin-cut-copy">
          <h3>{t(title, { time })}</h3>
          <p>
            {name}: {what}
          </p>
          {(work.end === "ended" || work.end === "lost") && (
            <p>{t(work.end === "ended" ? "roomWork.endedText" : "roomWork.lostText", { name })}</p>
          )}
        </div>
        {open && <LastLines roomId={roomId} work={work} />}
        <div className="kin-cut-actions">
          <Pill variant="tonal" aria-expanded={open} onClick={() => setOpen(!open)}>
            {t(open ? "roomWork.hide" : "roomWork.last")}
          </Pill>
        </div>
      </section>
    );
  }
  return (
    <section className="kin-cut kin-work fade-up" data-tone="warn" data-work="running" aria-label={what}>
      <Tile size={42} tint="warn">
        <TerminalIcon size={19} />
      </Tile>
      <div className="kin-cut-copy">
        <h3>{what}</h3>
        <p>{t("roomWork.running", { name, time: clockTime(new Date(work.startedAt)) })}</p>
      </div>
      <Counting since={work.startedAt} />
      {open ? (
        <LastLines roomId={roomId} work={work} />
      ) : (
        <ul className="kin-work-notes">
          <li>
            <CheckIcon size={17} aria-hidden="true" />
            {t("roomWork.closeApp")}
          </li>
          <li>
            <BellIcon size={17} aria-hidden="true" />
            {t(notices ? "roomWork.comesBack" : "roomWork.comesBackQuiet", { name })}
          </li>
        </ul>
      )}
      <Running roomId={roomId} work={work} name={name} open={open} onOpen={() => setOpen(!open)} />
    </section>
  );
}

function Running({
  roomId,
  work,
  name,
  open,
  onOpen,
}: {
  roomId: string;
  work: RoomLongWork;
  name: string;
  open: boolean;
  onOpen: () => void;
}) {
  const [asks, setAsks] = useState(false);
  const [busy, setBusy] = useState(false);
  const armed = useArmed(asks);
  const stopping = busy || !!work.stopping;
  const stop = () => {
    if (stopping || armed) return;
    setBusy(true);
    stopWork(roomId, work.id).then(
      () => setAsks(false),
      (error) => {
        setBusy(false);
        setAsks(false);
        toast(said(error, t("roomWork.stopFailed")));
      },
    );
  };
  if (asks && !stopping)
    return (
      <div className="kin-work-ask" role="group" aria-label={t("roomWork.stopAsk")}>
        <p>
          <b>{t("roomWork.stopAsk")}</b> {t("roomWork.stopText", { name })}
        </p>
        <div className="kin-cut-actions" inert={armed}>
          <Pill variant="tonal" onClick={() => setAsks(false)}>
            {t("roomWork.keep")}
          </Pill>
          <Pill variant="danger" onClick={stop}>
            {t("roomWork.stop")}
          </Pill>
        </div>
      </div>
    );
  return (
    <div className="kin-cut-actions">
      <Pill variant="tonal" aria-expanded={open} onClick={onOpen}>
        {t(open ? "roomWork.hide" : "roomWork.see")}
      </Pill>
      <Pill variant="soft" disabled={stopping} onClick={() => setAsks(true)}>
        <SquareIcon size={13} className="kin-icon-solid" aria-hidden="true" />
        {t(stopping ? "roomWork.stopping" : "roomWork.stop")}
      </Pill>
    </div>
  );
}

export function RoomCutCard({
  roomId,
  turn,
  nameOf,
  onLimit,
}: {
  roomId: string;
  turn: RoomTurn;
  nameOf: (slug: string) => string;
  /** Opens the room's settings, where its limits are. */
  onLimit?: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const cut = turn.cut!;
  const next = [...new Set(turn.next ?? [])].map(nameOf);
  const limit = cut.limit ?? 0;
  const title =
    cut.why === "restart"
      ? t("roomCut.restart", { time: clockTime(new Date(cut.at)) })
      : cut.why === "time"
        ? t("roomCut.time", { limit: limitWords(limit) })
        : cut.why === "member"
          ? t("roomCut.member", { name: next[0] ?? "", limit: limitWords(limit) })
          : t(cut.why === "rounds" ? "roomCut.rounds" : cut.why === "replies" ? "roomCut.replies" : "roomCut.returns", {
              count: limit,
            });
  const go = () => {
    if (busy) return;
    setBusy(true);
    goOnTurn(roomId, turn.id).catch((error) => {
      setBusy(false);
      toast(said(error, t("roomCut.failed")));
    });
  };
  return (
    <section className="kin-cut kin-work fade-up" data-tone="warn" data-cut={cut.why} role="status">
      <Tile size={42} tint="warn">
        {cut.why === "restart" ? <RefreshCwIcon size={19} /> : <ClockIcon size={19} />}
      </Tile>
      <div className="kin-cut-copy">
        <h3>{title}</h3>
        <p>
          {cut.why === "member"
            ? t("roomCut.memberText")
            : next.length
              ? t("roomCut.next", { names: fmt.list(next) })
              : t("roomCut.stays")}
        </p>
      </div>
      <div className="kin-cut-actions">
        <Pill loading={busy} onClick={go}>
          {t("roomCut.goOn")}
        </Pill>
        {onLimit && cut.why !== "restart" && cut.why !== "returns" && (
          <Pill variant="soft" onClick={onLimit}>
            {t("roomCut.limit")}
          </Pill>
        )}
      </div>
    </section>
  );
}
