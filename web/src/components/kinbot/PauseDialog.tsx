// "Pause Atlas" (section 54): until when, what stops, and what happens to the work under way. A window on a computer, a page on a
// phone. And "Atlas is back": what was left undone, each with its button; nothing here runs by itself but the owner's own messages.
import { useEffect, useMemo, useState, type ReactNode } from "react";
import type { BotPauseView, KeptMessage, MissedRoutine, PauseRunning } from "../../../../shared/bot-pause.mts";
import {
  BotIcon,
  CalendarClockIcon,
  CalendarDaysIcon,
  ClockIcon,
  HourglassIcon,
  LockIcon,
  MessageSquareTextIcon,
  MoonIcon,
  PauseIcon,
  PlayIcon,
  SendIcon,
  UsersIcon,
  XIcon,
} from "../../icons";
import { t } from "../../lib/i18n";
import { botTokens } from "../../lib/kinbot/botTokens";
import { channelsApi } from "../../lib/kinbot/channels";
import { chatTitle } from "../../lib/kinbot/chats";
import { clipText, clockText, untilOf, whenText, type PauseChoice } from "../../lib/kinbot/pause";
import { answerKept, doAllLeft, leaveAll, pauseBot, runMissed } from "../../lib/kinbot/pauseStore";
import { useMinute, usePauseOf } from "../../lib/kinbot/usePause";
import { taskForBot } from "../../lib/routineAlerts";
import { openDialog, toast, useApp } from "../../store";
import type { Bot } from "../../lib/types";
import { Avatar } from "../Avatar";
import { IconButton, Modal, Pill } from "../ui";
import { DatePicker, TimeField } from "./DateField";
import { Row, Rows, Tile } from "./finish";
import { RadioMark } from "./SettingsKit";
import { useBotChats } from "../../lib/kinbot/useBotChats";
import { usePauseAction } from "./PauseCard";

function Shell({
  bot,
  asleep,
  title,
  sub,
  onClose,
  foot,
  children,
}: {
  bot: Bot;
  asleep?: boolean;
  title: string;
  sub: string;
  onClose: () => void;
  foot: ReactNode;
  children: ReactNode;
}) {
  return (
    <Modal onClose={onClose} bare label={title} className="kin-pause-sheet w-full sm:w-[480px]">
      <div className="kin-pause-page" style={botTokens(bot.color)}>
        <header className="kin-pause-head">
          <IconButton onClick={onClose} aria-label={t("pause.close")}>
            <XIcon size={18} />
          </IconButton>
          <Avatar
            shape={bot.shape}
            color={bot.color}
            material={bot.material}
            picture={bot.avatarImage}
            size={40}
            state={asleep ? "sleeping" : "idle"}
          />
          <div className="min-w-0">
            <h2>{title}</h2>
            <p>{sub}</p>
          </div>
        </header>
        <div className="kin-pause-scroll scroll-thin">{children}</div>
        <footer className="kin-pause-foot">{foot}</footer>
      </div>
    </Modal>
  );
}

export function PauseDialog({ slug }: { slug: string }) {
  const bot = useApp((s) => s.bots[slug]);
  return bot ? <PauseForm bot={bot} onClose={() => openDialog(null)} /> : null;
}

const CHOICES = ["hour", "tomorrow", "date", "open"] as const;
const ICONS = { hour: ClockIcon, tomorrow: MoonIcon, date: CalendarDaysIcon, open: PauseIcon };
const LABELS = {
  hour: "pause.hour",
  tomorrow: "pause.tomorrow",
  date: "pause.date",
  open: "pause.forever",
} as const;

function PauseForm({ bot, onClose }: { bot: Bot; onClose: () => void }) {
  const now = useMinute();
  const pause = usePauseOf(bot.slug);
  const [choice, setChoice] = useState<PauseChoice>("tomorrow");
  const [date, setDate] = useState("");
  const [time, setTime] = useState("08:00");
  const [running, setRunning] = useState<PauseRunning>("finish");
  const { busy, run } = usePauseAction();
  const until = untilOf(choice, now, date, time);
  const past = choice === "date" && date !== "" && time !== "" && until === undefined;
  const detail = {
    hour: t("pause.hourAt", { time: clockText(untilOf("hour", now)!) }),
    tomorrow: whenText(untilOf("tomorrow", now)!, now),
    date: choice === "date" && until ? whenText(until, now) : t("pause.pick"),
    open: t("pause.noDate"),
  };
  const chats = useBotChats(bot);
  const working = Object.entries(chats.lives).filter(([, live]) => live?.kind === "working");
  const title = (id: string) =>
    id === bot.mainThreadId ? t("words.main") : chatTitle(useApp.getState().threads[id]?.title);
  const go = () => {
    const end = untilOf(choice, Date.now(), date, time); // an hour from the click, not from the last minute
    if (end === undefined) return;
    run("pause", () =>
      pauseBot(bot.slug, end === null ? null : new Date(end).toISOString(), working.length ? running : "finish").then(
        onClose,
      ),
    );
  };
  return (
    <Shell
      bot={bot}
      title={t("pause.menu", { name: bot.name })}
      sub={t("pause.sub")}
      onClose={onClose}
      foot={
        <>
          <Pill disabled={until === undefined} loading={busy === "pause"} onClick={go}>
            <MoonIcon size={16} aria-hidden="true" />
            {busy === "pause"
              ? t("pause.pausing")
              : choice === "hour"
                ? t("pause.goHour")
                : until
                  ? t("pause.goUntil", { when: whenText(until, now) })
                  : choice === "open"
                    ? t("pause.goOpen")
                    : t("pause.pauseVerb")}
          </Pill>
          <Pill variant="soft" onClick={onClose}>
            {t("pause.cancel")}
          </Pill>
        </>
      }
    >
      <h3 id="pause-until" className="kin-pause-label">
        {t("pause.untilWhen")}
      </h3>
      <div role="radiogroup" aria-labelledby="pause-until" className="kin-pause-choices">
        {CHOICES.map((one) => {
          const Icon = ICONS[one];
          return (
            <button
              key={one}
              type="button"
              role="radio"
              aria-checked={choice === one}
              data-selected={choice === one ? "" : undefined}
              className="kin-pause-choice"
              onClick={() => setChoice(one)}
            >
              <Icon size={18} aria-hidden="true" />
              <span>{t(LABELS[one])}</span>
              <small>{detail[one]}</small>
              <RadioMark on={choice === one} />
            </button>
          );
        })}
        {choice === "date" && (
          <div className="kin-pause-date fade-up">
            <DatePicker
              className="settings-input"
              value={date}
              onChange={setDate}
              clearable={false}
              aria-label={t("pause.day")}
              invalid={past}
            />
            <TimeField
              className="settings-input"
              value={time}
              onChange={setTime}
              aria-label={t("pause.time")}
              invalid={past}
            />
            {past && <p role="alert">{t("pause.past")}</p>}
          </div>
        )}
      </div>
      <h3 className="kin-pause-label">{t("pause.stops")}</h3>
      <WhatStops bot={bot} now={now} />
      {working.length > 0 && pause?.phase !== "paused" && (
        <div className="kin-pause-working fade-up" role="group" aria-label={t("pause.stopNow")}>
          <p>
            <HourglassIcon size={17} aria-hidden="true" />
            {working.length === 1
              ? t("pause.workingOn", { name: bot.name, title: title(working[0]![0]) })
              : t("pause.workingMany", { name: bot.name, count: working.length })}
          </p>
          <div role="radiogroup">
            {(["finish", "stop"] as const).map((one) => (
              <button
                key={one}
                type="button"
                role="radio"
                aria-checked={running === one}
                data-selected={running === one ? "" : undefined}
                onClick={() => setRunning(one)}
              >
                {t(one === "finish" ? "pause.finish" : "pause.stopNow")}
              </button>
            ))}
          </div>
        </div>
      )}
    </Shell>
  );
}

/** Whether a chat app talks to this bot: it was chosen, or none was and it is the main one. */
const answersThere = (bot: Bot, { answers }: { answers: string | null }) =>
  answers ? answers === bot.slug : bot.primary === true;

/** What the pause holds: this bot's routines, its rooms, and the chat apps that talk to it. Only what there is. */
function WhatStops({ bot, now }: { bot: Bot; now: number }) {
  const tasks = useApp((s) => s.tasks);
  const bots = useApp((s) => s.bots);
  const records = useApp((s) => s.routineAlerts);
  const rooms = useApp((s) => s.rooms);
  const [channels, setChannels] = useState<string[]>([]);
  useEffect(() => {
    let live = true;
    channelsApi.readAll().then(
      ({ telegram, whatsapp }) => {
        if (!live) return;
        setChannels([
          ...(telegram.connected && answersThere(bot, telegram) ? ["Telegram"] : []), // i18n-ok: brands
          ...(whatsapp?.session && answersThere(bot, whatsapp) ? ["WhatsApp"] : []), // i18n-ok: brands
        ]);
      },
      () => {},
    );
    return () => {
      live = false;
    };
  }, [bot]);
  const on = useMemo(
    () => tasks.filter((task) => task.enabled && taskForBot(task, bot, Object.values(bots), records)),
    [tasks, bot, bots, records],
  );
  const next = on
    .flatMap((task) => (task.nextRunAt ? [task.nextRunAt] : []))
    .toSorted()
    .at(0);
  const inRooms = Object.values(rooms).filter((room) => room.members.some((member) => member.slug === bot.slug)).length;
  return (
    <Rows className="kin-pause-stops">
      {on.length > 0 && (
        <Row
          lead={<CalendarClockIcon size={18} />}
          title={t("pause.routines", { count: on.length })}
          detail={next ? t("pause.routinesNext", { when: whenText(next, now) }) : t("pause.routinesNone")}
        />
      )}
      {inRooms > 0 && (
        <Row
          lead={<UsersIcon size={18} />}
          title={t("pause.rooms", { count: inRooms })}
          detail={t("pause.roomsSub", { name: bot.name })}
        />
      )}
      {channels.map((channel) => (
        <Row key={channel} lead={<SendIcon size={18} />} title={channel} detail={t("pause.channelSub")} />
      ))}
      <Row lead={<MessageSquareTextIcon size={18} />} title={t("pause.chats")} detail={t("pause.chatsSub")} />
    </Rows>
  );
}

// ---- What was left ----

export function PauseLeftDialog({ slug }: { slug: string }) {
  const bot = useApp((s) => s.bots[slug]);
  const pause = usePauseOf(slug);
  // The last thing was done: there is nothing more to see.
  const gone = !pause;
  useEffect(() => {
    if (gone) openDialog(null);
  }, [gone]);
  return bot && pause ? <PauseLeft bot={bot} pause={pause} onClose={() => openDialog(null)} /> : null;
}

function PauseLeft({ bot, pause, onClose }: { bot: Bot; pause: BotPauseView; onClose: () => void }) {
  const now = useMinute();
  const { busy, run } = usePauseAction();
  const { slug, name } = bot;
  const back = pause.phase === "back";
  const waiting =
    pause.kept.some((one) => one.state !== "going") || pause.missed.some((one) => one.state !== "running");
  return (
    <Shell
      bot={bot}
      asleep={!back}
      title={back ? t("pause.returned", { name }) : t("pause.card", { name })}
      sub={
        pause.endedAt
          ? t("pause.span", { from: whenText(pause.since, now), to: whenText(pause.endedAt, now) })
          : t("pause.cardSince", { when: whenText(pause.since, now) })
      }
      onClose={onClose}
      foot={
        back && waiting ? (
          <>
            <Pill loading={busy === "all"} onClick={() => run("all", () => doAllLeft(slug))}>
              <PlayIcon size={16} aria-hidden="true" />
              {t("pause.doAll")}
            </Pill>
            <Pill
              variant="soft"
              loading={busy === "leave"}
              title={t("pause.leaveSure")}
              onClick={() => run("leave", () => leaveAll(slug).then(onClose))}
            >
              {t("pause.leave")}
            </Pill>
          </>
        ) : (
          <Pill variant="soft" onClick={back ? () => run("leave", () => leaveAll(slug).then(onClose)) : onClose}>
            {t("pause.close")}
          </Pill>
        )
      }
    >
      <p className="kin-pause-intro">
        {pause.late && pause.until ? `${t("pause.returnedLate", { when: whenText(pause.until, now) })} ` : ""}
        {pause.missed.length || pause.kept.length ? t("pause.leftIntro", { name }) : t("pause.leftNothing")}
      </p>
      {pause.missed.length > 0 && (
        <>
          <h3 className="kin-pause-label">{t("pause.missedCount", { count: pause.missed.length })}</h3>
          <ul className="kin-pause-list">
            {pause.missed.map((one) => (
              <MissedRow key={one.taskId} one={one} back={back} slug={slug} now={now} busy={busy} run={run} />
            ))}
          </ul>
        </>
      )}
      {pause.kept.length > 0 && (
        <>
          <h3 className="kin-pause-label">{t("pause.keptCount", { count: pause.kept.length })}</h3>
          <ul className="kin-pause-list">
            {pause.kept.map((one) => (
              <KeptRow key={one.id} one={one} back={back} bot={bot} busy={busy} run={run} />
            ))}
          </ul>
        </>
      )}
    </Shell>
  );
}

type Doing = { busy: string | null; run: ReturnType<typeof usePauseAction>["run"] };

function MissedRow({
  one,
  back,
  slug,
  now,
  busy,
  run,
}: { one: MissedRoutine; back: boolean; slug: string; now: number } & Doing) {
  const when = whenText(one.at, now);
  return (
    <li className="kin-pause-item">
      <Tile size={40} tint="success">
        <CalendarClockIcon size={18} />
      </Tile>
      <div>
        <b>{one.title || t("words.routine")}</b>
        <span data-tone={one.state === "failed" ? "danger" : undefined}>
          {one.state === "failed"
            ? t("pause.runFailed")
            : one.count > 1
              ? t("pause.missedTimes", { when, count: one.count })
              : when}
        </span>
      </div>
      {back && (
        <Pill
          variant="tonal"
          loading={one.state === "running" || busy === one.taskId}
          onClick={() => run(one.taskId, () => runMissed(slug, one.taskId))}
        >
          {one.state === "running" ? t("pause.running") : t("pause.run")}
        </Pill>
      )}
    </li>
  );
}

const TINT = {
  own: "#4f8cff",
  room: "warn",
  private: "#8f7bff",
  channel: "#4f8cff",
  bot: "bot",
  other: "bot",
} as const; // i18n-ok: colours
const KIND_ICON = {
  own: MessageSquareTextIcon,
  room: UsersIcon,
  private: LockIcon,
  channel: SendIcon,
  bot: BotIcon,
  other: BotIcon,
};
const CHANNEL: Record<string, string> = { telegram: "Telegram", whatsapp: "WhatsApp" }; // i18n-ok: brands

function KeptRow({ one, back, bot, busy, run }: { one: KeptMessage; back: boolean; bot: Bot } & Doing) {
  const bots = useApp((s) => s.bots);
  const threads = useApp((s) => s.threads);
  const Icon = KIND_ICON[one.kind];
  const chat = one.threadId === bot.mainThreadId ? t("words.main") : chatTitle(threads[one.threadId ?? ""]?.title);
  const who = {
    own: () => t("pause.whoChat", { title: chat }),
    room: () =>
      one.who
        ? t("pause.whoRoom", { who: one.who, room: one.room?.name ?? "" })
        : t("pause.whoRoomYou", { room: one.room?.name ?? "" }),
    private: () => t("pause.whoPrivate"),
    channel: () => t("pause.whoChannel", { channel: CHANNEL[one.who ?? ""] ?? one.who ?? "" }),
    bot: () => (one.who ? t("pause.whoBot", { who: bots[one.who]?.name ?? one.who }) : t("pause.whoBotSome")),
    other: () => t("pause.whoOther"),
  }[one.kind]();
  const going = one.state === "going";
  return (
    <li className="kin-pause-item">
      <Tile size={40} tint={TINT[one.kind]}>
        <Icon size={18} />
      </Tile>
      <div>
        <b>{who}</b>
        <span data-tone={one.state === "failed" ? "danger" : undefined}>
          {going
            ? t("pause.inTurn")
            : one.state === "failed"
              ? t("pause.failed", { name: bot.name })
              : one.kind === "private"
                ? t("pause.privateSub")
                : one.text
                  ? t("pause.quote", { text: clipText(one.text) })
                  : t("pause.files", { count: one.files })}
        </span>
      </div>
      {back && !going && (
        <Pill
          variant="tonal"
          loading={busy === one.id}
          onClick={() =>
            run(one.id, () => answerKept(bot.slug, one.id).then(() => toast(t("pause.answering", { name: bot.name }))))
          }
        >
          {one.state === "failed" ? t("pause.tryAgain") : t("pause.answer")}
        </Pill>
      )}
    </li>
  );
}
