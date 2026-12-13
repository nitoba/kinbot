// (#303) "Atlas wants to know where you are" (Pencil section 42, frames 02 and 05, state sheet 7): Kinbot's card for a bot's
// `location_ask`, with Precise, Approximate and No. Only a tap asks the browser for the position; the answer is the person's next
// message (shared/location-answer.mts), and that message is the one place the coordinates go: this card keeps no copy (no storage,
// no state after it is sent), and the receipt reads them back from the message itself.
// States: waiting, finding you, sending, blocked by the browser (also known before a tap), no location on this address (http),
// took too long, not sent (offline), sent (precise or approximate), declined, and closed (the conversation moved on, or archived).
import { clsx } from "clsx";
import { useEffect, useRef, useState } from "react";
import { MapIcon, MapPinIcon, TriangleAlertIcon, WifiOffIcon } from "../../icons";
import { t } from "../../lib/i18n";
import { locate, locationBlocked, type LocateProblem } from "../../lib/kinbot/geolocation";
import { useLayoutGuard } from "../../lib/kinbot/useLayoutGuard";
import { useRuntimeWork } from "../../lib/runtimeApi";
import type { Entry } from "../../lib/transcript";
import { sendCardAnswer, useApp } from "../../store";
import {
  coordinates,
  coordinatesIn,
  locationAnswerMessageId,
  readLocationAnswerId,
  shareable,
  type LocationChoice,
} from "../../../../shared/location-answer.mts";
import { useAskingBot } from "./QuestionCard";
import { Receipt } from "./Receipt";
import { richButton } from "./richButton";
import { IconTile, RichBody, RichCard, RichHeader, Settle } from "./RichCard";
import { ShimmerText } from "./Shimmer";
import { Strip } from "./Strip";

type LocationEntry = Extract<Entry, { kind: "location-ask" }>;
type Problem = LocateProblem | "offline";
/** A run that was taken out of the queue before it started: the bot never read its message. */
const NEVER_READ = new Set(["cancelled", "canceled", "removed"]);

/** The words the bot reads: in the person's language, the coordinates always with a point and a comma. */
export function answerWords(choice: LocationChoice, position: ReturnType<typeof shareable>): string {
  if (choice === "no" || !position) return t("location.msg.no");
  if (choice === "approximate") return t("location.msg.approximate", { coords: coordinates(position, 2) });
  return t("location.msg.precise", {
    coords: coordinates(position, 5),
    accuracy: position.accuracy ? t("location.msg.accuracy", { n: position.accuracy }) : "",
  });
}

export function LocationCard({
  entry,
  threadId,
  readOnly,
}: {
  entry: LocationEntry;
  threadId: string;
  readOnly?: boolean;
}) {
  const bot = useAskingBot(threadId);
  const botName = bot?.name ?? t("approval.theBot");
  const offline = useApp((state) => state.offline);
  const work = useRuntimeWork(threadId);
  const [busy, setBusy] = useState<{ choice: LocationChoice; step: "locating" | "sending" } | null>(null);
  const [problem, setProblem] = useState<Problem | null>(null);
  const inFlight = useRef(false);

  // An answer still in the queue is no turn item yet: the run T3 keeps for it says the card was answered.
  const mine = work.runs.filter((run) => readLocationAnswerId(run.userMessageId)?.cardId === entry.id);
  const carrier = entry.answer ? undefined : mine.find((run) => !NEVER_READ.has(run.status));
  const answer =
    entry.answer ??
    (carrier
      ? {
          choice: readLocationAnswerId(carrier.userMessageId)!.choice,
          text: work.messages.find((message) => message.id === carrier.userMessageId)?.text ?? "",
        }
      : null);
  const attempt = mine.filter((run) => NEVER_READ.has(run.status)).length + 1;
  const closed = !answer && (entry.moved || !!readOnly);
  const { ref, armed } = useLayoutGuard(answer ? "receipt" : closed ? "closed" : (problem ?? "ready"));

  // The browser may already say no for this site: the card says so before a tap, and the buttons stay (allowing it is one tap away).
  const open = !answer && !closed;
  useEffect(() => {
    if (!open) return;
    let live = true;
    void locationBlocked().then((blocked) => live && blocked && setProblem((current) => current ?? "blocked"));
    return () => {
      live = false;
    };
  }, [open]);

  const choose = async (choice: LocationChoice) => {
    if (inFlight.current || answer || closed || !armed()) return;
    inFlight.current = true;
    setProblem(null);
    try {
      let position = null;
      if (choice !== "no") {
        setBusy({ choice, step: "locating" });
        try {
          position = shareable(await locate(choice), choice);
        } catch (why) {
          setProblem((why as LocateProblem) ?? "unavailable");
          return;
        }
        if (!position) {
          setProblem("unavailable");
          return;
        }
      }
      setBusy({ choice, step: "sending" });
      try {
        await sendCardAnswer(
          threadId,
          answerWords(choice, position),
          locationAnswerMessageId(entry.id, choice, attempt),
        );
      } catch {
        setProblem("offline");
      }
    } finally {
      // The position lived only in this function: nothing of it is left in the card's state.
      inFlight.current = false;
      setBusy(null);
    }
  };

  if (answer || closed) {
    const position = answer ? coordinatesIn(answer.text) : null;
    const sent = answer && answer.choice !== "no";
    return (
      <Settle stateKey={answer ? "answered" : "closed"}>
        <Receipt
          data-location-card=""
          data-state={sent ? "sent" : answer ? "declined" : "closed"}
          color={bot?.color}
          tone={sent ? "tint" : "neutral"}
          icon={<MapPinIcon size={18} />}
          title={t(sent ? "location.sent.title" : answer ? "location.declined.title" : "location.closed.title")}
          subtitle={
            sent
              ? position
                ? t(answer.choice === "precise" ? "location.sent.precise" : "location.sent.approximate", {
                    coords: coordinates(position, answer.choice === "precise" ? 5 : 2),
                  })
                : undefined
              : answer
                ? t("location.declined.text", { bot: botName })
                : t("location.closed.text")
          }
        />
      </Settle>
    );
  }

  const problemWords =
    problem === "offline" || (offline && !busy)
      ? { icon: <WifiOffIcon size={14} />, title: null, text: t("location.offline") }
      : problem
        ? {
            icon: <TriangleAlertIcon size={14} />,
            title: t(`location.${problem}.title`),
            text: t(`location.${problem}.text`),
          }
        : null;
  const button = (choice: LocationChoice, variant: "primary" | "outline" | "soft", icon: React.ReactNode) => {
    const mineBusy = busy?.choice === choice;
    return (
      <button
        type="button"
        data-choice={choice}
        disabled={!!busy || offline}
        aria-busy={mineBusy || undefined}
        onClick={() => void choose(choice)}
        className={richButton(variant, clsx("kin-location-btn", choice === "no" && "kin-location-no"))}
      >
        {mineBusy ? (
          <ShimmerText>{t(busy.step === "locating" ? "location.locating" : "location.sending")}</ShimmerText>
        ) : (
          <>
            {icon}
            {t(`location.${choice}`)}
          </>
        )}
      </button>
    );
  };
  return (
    <Settle stateKey="pending">
      <RichCard
        ref={ref}
        data-location-card=""
        data-state={problem ?? (busy ? busy.step : "waiting")}
        data-kin-trusted="" // Kinbot's own card: a theme's CSS never hides one of its answers
        tone="bot" // A problem is the amber strip: the answers keep the bot's colour, one strong colour per card
        color={bot?.color}
        className="kin-location"
        aria-label={t("location.title", { bot: botName })}
      >
        <RichHeader
          tile={
            <IconTile>
              <MapPinIcon size={20} />
            </IconTile>
          }
          title={t("location.title", { bot: botName })}
          subtitle={t("location.sub")}
        />
        <RichBody>
          {problemWords && (
            <Strip tone="warn" role="status" icon={problemWords.icon} className="kin-location-problem">
              {problemWords.title && <strong className="font-semibold">{problemWords.title}</strong>}
              {problemWords.title && " · "}
              {problemWords.text}
            </Strip>
          )}
          <div className="kin-location-choices">
            {button("precise", "primary", <MapPinIcon size={16} aria-hidden="true" />)}
            {button("approximate", "outline", <MapIcon size={16} aria-hidden="true" />)}
            {button("no", "soft", null)}
          </div>
        </RichBody>
      </RichCard>
    </Settle>
  );
}
