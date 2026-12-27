// What a chat of a paused bot shows at its end (section 54): the messages that wait as the person's own bubbles, and the card that says
// the bot is asleep, until when, and the way back. Also while it still finishes something, when the pause didn't take, and when it is
// back with something left to see.
import { useEffect, useState, type ComponentProps } from "react";
import { clsx } from "clsx";
import { ClockIcon, CircleAlertIcon, HourglassIcon, PauseIcon, PlayIcon } from "../../icons";
import type { KeptMessage } from "../../../../shared/bot-pause.mts";
import { fmt, t } from "../../lib/i18n";
import { botTokens } from "../../lib/kinbot/botTokens";
import { clipText, clockText, keptIn, troubleText, whenText } from "../../lib/kinbot/pause";
import {
  answerKept,
  pauseBot,
  removeKept,
  resumeBot,
  retryPause,
  usePauses,
  watchPauses,
} from "../../lib/kinbot/pauseStore";
import { useHeldLine, useMinute, usePauseOf } from "../../lib/kinbot/usePause";
import type { Bot } from "../../lib/types";
import { openDialog, openRoutines, toast } from "../../store";
import { Avatar } from "../Avatar";
import { Pill } from "../ui";
import { Row, Rows, Tile } from "./finish";

const NOBODY: KeptMessage[] = [];

/** One action at a time, its failure said. */
export function usePauseAction() {
  const [busy, setBusy] = useState<string | null>(null);
  const run = (name: string, work: () => Promise<unknown>) => {
    if (busy) return;
    setBusy(name);
    work()
      .catch((error: Error & { code?: string }) =>
        toast(error.code === "sent" ? t("pause.sent") : error.message || t("pause.error")),
      )
      .finally(() => setBusy(null));
  };
  return { busy, run };
}

export function PauseSlot({ bot, threadId }: { bot: Bot; threadId: string }) {
  const pause = usePauseOf(bot.slug);
  const now = useMinute();
  const { busy, run } = usePauseAction();
  const [left, setLeft] = useState<string | null>(null);
  if (!pause) return null;
  const kept = pause.phase === "paused" || pause.kept.length ? keptIn(pause, threadId) : NOBODY;
  const { name, slug } = bot;
  const last = kept.at(-1);

  if (pause.phase === "back") {
    const waiting = pause.kept.filter((one) => one.state !== "going").length;
    return (
      <>
        <KeptBubbles slug={slug} name={name} kept={kept} run={run} busy={busy} phase="back" />
        {(waiting > 0 || pause.missed.length > 0 || pause.late) && (
          <PauseNote
            tone="plain"
            icon={<ClockIcon size={18} />}
            title={
              pause.late && pause.endedAt
                ? t("pause.returnedAt", { name, time: clockText(pause.endedAt) })
                : t("pause.returned", { name })
            }
            text={[
              pause.late && pause.until ? t("pause.returnedLate", { when: whenText(pause.until, now) }) : "",
              t("pause.returnedSub", { routines: pause.missed.length, messages: waiting }).trim(),
            ]
              .filter(Boolean)
              .join(" ")}
          >
            <Pill variant="tonal" onClick={() => openDialog({ kind: "pause-left", slug })}>
              {t("pause.seeLeft")}
            </Pill>
          </PauseNote>
        )}
      </>
    );
  }

  const when = pause.until ? whenText(pause.until, now) : null;
  // "Leave it kept" folds the card to its line, until something else is written.
  const folded = left !== null && left === (last?.id ?? "");
  const line = !kept.length
    ? when
      ? t("pause.cardUntil", { when })
      : t("pause.cardSince", { when: whenText(pause.since, now) })
    : kept.length > 1
      ? when
        ? t("pause.cardKeptMany", { count: kept.length, name, when })
        : t("pause.cardKeptManyOpen", { count: kept.length, name })
      : when
        ? t("pause.cardKeptUntil", { name, when })
        : t("pause.cardKeptOpen", { name });
  const [doing] = pause.finishing;
  return (
    <>
      <KeptBubbles slug={slug} name={name} kept={kept} run={run} busy={busy} phase="paused" />
      {pause.trouble && (
        <PauseNote
          tone="danger"
          icon={<CircleAlertIcon size={18} />}
          title={t("pause.partial", { name })}
          text={troubleText(pause.trouble, now)}
        >
          <Pill variant="tonal" loading={busy === "retry"} onClick={() => run("retry", () => retryPause(slug))}>
            {t("pause.tryAgain")}
          </Pill>
          {pause.trouble.routines.length === 1 && (
            <Pill variant="soft" onClick={() => openRoutines(pause.trouble!.routines[0]!.id)}>
              {t("pause.seeRoutine")}
            </Pill>
          )}
        </PauseNote>
      )}
      {doing ? (
        <PauseNote
          tone="warn"
          icon={<HourglassIcon size={18} />}
          title={t("pause.finishing", { name })}
          text={
            pause.finishing.length > 1
              ? t("pause.finishingMany", { count: pause.finishing.length })
              : t("pause.finishingSub", { title: doing.title || t("words.main") })
          }
        >
          <Pill loading={busy === "stop"} onClick={() => run("stop", () => pauseBot(slug, pause.until, "stop"))}>
            {t("pause.stopNow")}
          </Pill>
          <Pill variant="soft" loading={busy === "back"} onClick={() => run("back", () => resumeBot(slug))}>
            {t("pause.cancelPause")}
          </Pill>
        </PauseNote>
      ) : (
        <section
          className={clsx("kin-pause-card fade-up", folded && "kin-pause-folded")}
          style={botTokens(bot.color)}
          aria-label={t("pause.card", { name })}
          data-testid="pause-card"
        >
          <Avatar
            shape={bot.shape}
            color={bot.color}
            material={bot.material}
            picture={bot.avatarImage}
            size={folded ? 32 : 46}
            state="sleeping"
          />
          <div className="kin-pause-copy" role="status">
            <h3>{when || kept.length ? t("pause.card", { name }) : t("pause.cardOpen", { name })}</h3>
            <p>{line}</p>
          </div>
          <div className="kin-pause-actions">
            <Pill
              className="kin-pause-go"
              loading={busy === "back"}
              onClick={() => run("back", () => resumeBot(slug))}
              variant={kept.length ? "primary" : "tonal"}
            >
              <PlayIcon size={15} aria-hidden="true" />
              {kept.length ? t("pause.backAnswer") : t("pause.back")}
            </Pill>
            {last && (
              <>
                <Pill className="kin-pause-leave" variant="tonal" onClick={() => setLeft(last.id)}>
                  {t("pause.leaveKept", { count: kept.length })}
                </Pill>
                {kept.length === 1 && (
                  <Pill
                    variant="soft"
                    loading={busy === last.id}
                    onClick={() => run(last.id, () => removeKept(slug, last.id).then(() => toast(t("pause.removed"))))}
                  >
                    {t("pause.remove")}
                  </Pill>
                )}
              </>
            )}
          </div>
        </section>
      )}
    </>
  );
}

/** The messages that wait, in order, each with its own way out when there is more than one. */
function KeptBubbles({
  slug,
  name,
  kept,
  run,
  busy,
  phase,
}: {
  slug: string;
  name: string;
  kept: KeptMessage[];
  run: ReturnType<typeof usePauseAction>["run"];
  busy: string | null;
  phase: "paused" | "back";
}) {
  return kept.map((one) => (
    <div key={one.id} className="kin-waiting fade-up mt-3 flex flex-col items-end" data-waiting="paused">
      <div
        className="kin-user-bubble bubble rounded-[18px] whitespace-pre-wrap [overflow-wrap:anywhere]"
        data-message-body="plain"
      >
        {one.text || t("pause.files", { count: one.files })}
      </div>
      <p className="mt-1 flex flex-wrap items-center justify-end gap-x-2 gap-y-1 px-1 text-[11.5px] text-muted">
        {one.state === "failed" ? (
          <span className="text-danger-text">{t("pause.failed", { name })}</span>
        ) : (
          <span className="flex items-center gap-1.5">
            <ClockIcon size={12} aria-hidden="true" />
            {phase === "back" && one.state === "going" ? t("pause.going") : t("pause.keptLine")}
          </span>
        )}
        {phase === "back" && one.state !== "going" && (
          <button type="button" className="kin-pause-link" onClick={() => run(one.id, () => answerKept(slug, one.id))}>
            {one.state === "failed" ? t("pause.tryAgain") : t("pause.answer")}
          </button>
        )}
        {(kept.length > 1 || phase === "back") && (
          <button
            type="button"
            className="kin-pause-link"
            disabled={busy === one.id}
            aria-label={`${t("pause.remove")}: ${clipText(one.text, 40)}`}
            onClick={() => run(one.id, () => removeKept(slug, one.id).then(() => toast(t("pause.removed"))))}
          >
            {t("pause.remove")}
          </button>
        )}
      </p>
    </div>
  ));
}

function PauseNote({
  tone,
  icon,
  title,
  text,
  children,
}: {
  tone: "warn" | "danger" | "plain";
  icon: React.ReactNode;
  title: string;
  text: string;
  children: React.ReactNode;
}) {
  return (
    <section className="kin-pause-card fade-up" data-tone={tone} role={tone === "danger" ? "alert" : "status"}>
      <Tile size={42} tint={tone === "plain" ? undefined : tone}>
        {icon}
      </Tile>
      <div className="kin-pause-copy">
        <h3>{title}</h3>
        <p>{text}</p>
      </div>
      <div className="kin-pause-actions">{children}</div>
    </section>
  );
}

/** A bot's face, asleep while the bot is paused: for the owner's pages, and for a person's. */
export function PausableFace({ slug, ...face }: { slug: string } & ComponentProps<typeof Avatar>) {
  useEffect(watchPauses, []);
  const paused = usePauses((state) => slug in state.notices);
  return <Avatar {...face} {...(paused ? { state: "sleeping" as const } : {})} />;
}

/** What a person is told in a room or a private chat: that these bots are paused and until when, and that their message waits. */
export function PausedForPeople({ bots }: { bots: { name: string; until: string | null | undefined }[] }) {
  useEffect(watchPauses, []);
  const now = useMinute();
  const open = bots.some((bot) => !bot.until);
  const until = open
    ? null
    : bots
        .map((bot) => bot.until!)
        .toSorted()
        .at(-1)!;
  return (
    <span className="kin-pause-people" data-testid="paused-for-people">
      <strong>{t("pause.others", { name: fmt.list(bots.map((bot) => bot.name)) })}</strong>{" "}
      {until ? t("pause.othersUntil", { when: whenText(until, now) }) : t("pause.othersOpen")}
    </span>
  );
}

/** Details: pausing the bot, or the pause it is in. */
export function PauseSection({ bot }: { bot: Bot }) {
  const pause = usePauseOf(bot.slug);
  const line = useHeldLine(bot.slug);
  const { busy, run } = usePauseAction();
  const paused = pause?.phase === "paused";
  return (
    <div className="details-pause">
      <Rows>
        <Row
          lead={
            <Tile tint={paused ? "warn" : undefined}>
              <PauseIcon size={17} />
            </Tile>
          }
          title={paused && line ? line.text : t("pause.menu", { name: bot.name })}
          detail={t("pause.sub")}
          end={
            paused ? (
              <Pill variant="soft" loading={busy === "back"} onClick={() => run("back", () => resumeBot(bot.slug))}>
                {t("pause.back")}
              </Pill>
            ) : (
              <Pill variant="soft" onClick={() => openDialog({ kind: "pause-bot", slug: bot.slug })}>
                {t("pause.pauseVerb")}
              </Pill>
            )
          }
        />
      </Rows>
    </div>
  );
}
