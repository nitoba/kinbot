// (#204) A card a bot drew with `ui_show` (boards "26 · Generative UI"), in the chat, in a room and in history. The bot's spec
// is drawn by json-render with Kinbot's own pieces (UiRegistry); this file owns everything around it: the person's choices,
// the button that sends them, and what the card becomes: sending, queued, answered (a receipt with the options a click away),
// not sent (the choice stays marked, with Try again) and closed (the conversation moved on, or the chat is archived).
//
// A tap sends one chat message (`shared/ui-answer.mts`) with an id the card gives it, so a reload finds the card answered.
// It is never an approval and never reaches Kinbot's own requests: the card carries no seal, no `data-kin-trusted`, no amber.
import { JSONUIProvider, Renderer } from "@json-render/react";
import type { Spec } from "@json-render/core";
import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { CheckIcon, HourglassIcon } from "../../icons";
import { fmt, t } from "../../lib/i18n";
import { useLayoutGuard } from "../../lib/kinbot/useLayoutGuard";
import { AccessNotApplied } from "../../lib/kinbot/sendAccess";
import { uiWords } from "../../lib/kinbot/uiCardModel";
import {
  forgetAnswer,
  rememberAnswer,
  rememberAttempt,
  storedAnswer,
  storedAttempt,
  type StoredAnswer,
} from "../../lib/kinbot/uiAnswers";
import { useRuntimeWork, useWorkCommand } from "../../lib/runtimeApi";
import type { Entry } from "../../lib/transcript";
import { answerRoomCard, sendCardAnswer } from "../../store";
import { buttonVariants, footerKeys, uiFields, type UiSpec } from "../../../../shared/ui-spec.mts";
import {
  answerRun,
  answerText,
  fieldProblems,
  initialValues,
  nextAttempt,
  receiptOf,
  uiAnswerAttempt,
  uiAnswerMessageId,
  type UiValue,
  type UiValues,
} from "../../../../shared/ui-answer.mts";
import { Receipt, RowCard } from "./Receipt";
import { useAskingBot } from "./QuestionCard";
import { richButton } from "./richButton";
import { IconTile, RichCard, Settle } from "./RichCard";
import { UiContext, type UiCardContext } from "./uiContext";
import { UI_REGISTRY } from "./UiRegistry";

type UiCardEntry = Extract<Entry, { kind: "ui-card" }>;

/** The spec as json-render takes it: each element told its own key (a piece reads its children from the card's spec), and no slots: the footer is the card's. */
function renderable(spec: UiSpec): Spec {
  return {
    root: spec.root,
    elements: Object.fromEntries(
      Object.entries(spec.elements).map(([key, node]) => [
        key,
        {
          type: node.type,
          props: { ...node.props, elementKey: key },
          ...(node.children ? { children: node.children } : {}),
        },
      ]),
    ),
  };
}

function UiFrame({ spec, context }: { spec: UiSpec; context: UiCardContext }) {
  const rendered = useMemo(() => renderable(spec), [spec]);
  return (
    <UiContext.Provider value={context}>
      <JSONUIProvider registry={UI_REGISTRY}>
        <Renderer spec={rendered} registry={UI_REGISTRY} />
      </JSONUIProvider>
    </UiContext.Provider>
  );
}

const ignore = () => {};
const never = () => false;

/** (#307) A card only to look at, as the dashboard shows it: the bot's pieces, without its header (the dashboard draws its own)
 * and without buttons (nothing on the dashboard sends anything). */
export function UiShow({ spec }: { spec: UiSpec }) {
  const context = useMemo<UiCardContext>(
    () => ({
      spec,
      values: initialValues(spec),
      setValue: ignore,
      problems: {},
      showProblems: false,
      locked: true,
      frozen: true,
      variants: buttonVariants(spec),
      sends: {},
      sending: null,
      press: ignore,
      armed: never,
      footer: "idle",
      retry: ignore,
      attempted: false,
    }),
    [spec],
  );
  return <UiFrame spec={spec} context={context} />;
}

/** Why an answer didn't go out, as the footer says it. */
type SendProblem = "offline" | "access" | "unconfirmed";
/** How long the thread has to show an answer T3 took before the card says it can't be sure. */
const CONFIRM_MS = 12_000;
/** The same message: "Ultrathink: " is what the ordinary send adds for a chat set to think its hardest. */
const sameWords = (mine: string | undefined, delivered: string) =>
  mine !== undefined && delivered.replace(/^Ultrathink: /, "").trim() === mine.replace(/^Ultrathink: /, "").trim();

const clip = (text: string, max = 120) => (text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text);
const sameDay = (a: Date, b: Date) => a.toDateString() === b.toDateString();
/** "10:45" for today, the date and time for any other day. */
const when = (at: string | number) => {
  const date = new Date(at);
  return Number.isNaN(date.getTime()) ? "" : fmt.date(date, sameDay(date, new Date()) ? "time" : "dateTime");
};

/** In a room the answer is a room message that names the card (the first answer wins), not a message to the member's own thread. */
export type UiRoom = { roomId: string; botSlug: string; userName: string };

export function UiCard({
  entry,
  threadId,
  readOnly,
  room,
}: {
  entry: UiCardEntry;
  threadId: string;
  readOnly?: boolean;
  room?: UiRoom;
}) {
  const { spec } = entry;
  const bot = useAskingBot(threadId);
  const variants = useMemo(() => buttonVariants(spec), [spec]);
  const stored = useMemo(
    () => storedAnswer(threadId, entry.id),
    // oxlint-disable-next-line react-hooks/exhaustive-deps, react/memo-dependencies -- re-read when the thread says it was answered
    [threadId, entry.id, entry.answer?.messageId],
  );
  const [values, setValues] = useState<UiValues>(() => initialValues(spec));
  const [attempted, setAttempted] = useState(false);
  const [pressed, setPressed] = useState<string | null>(null);
  const [sent, setSent] = useState<StoredAnswer | null>(null);
  // "waiting": T3 took the message, and the thread hasn't shown it yet. Only the thread (or the room) makes a receipt.
  const [send, setSend] = useState<"idle" | "sending" | "waiting" | SendProblem>("idle");
  const root = useRef<HTMLElement | null>(null);
  const pending = useRef<{ key: string; text: string; values: UiValues; messageId: string } | null>(null);
  const inFlight = useRef(false);
  const work = useRuntimeWork(threadId);

  // An answer still in the queue is no turn item yet: the run T3 keeps for it is what says the card was answered.
  const carrier = entry.answer || room ? undefined : answerRun(work.runs, entry.id);
  const queuedRun = carrier?.status === "queued" ? carrier : undefined;
  const cancel = useWorkCommand(`${threadId}:${entry.id}:cancel:${queuedRun?.id ?? ""}`);
  const answered = entry.answer !== null || carrier !== undefined || (!!room && sent !== null);
  const deliveredText =
    entry.answer?.text ??
    (carrier && (work.messages.find((message) => message.id === carrier.userMessageId)?.text || undefined));
  // What this device chose is only this answer's story when it is the answer that arrived: another device may have been first.
  const mine = sent ?? stored;
  const known = mine && (deliveredText === undefined || sameWords(mine.text, deliveredText)) ? mine : null;
  const frozenValues: UiValues = known?.values ?? {};

  const problems = useMemo(() => {
    const all = fieldProblems(spec, values);
    // A field that is only empty says so after a try to send; one that is wrong says so as soon as it is.
    return Object.fromEntries(Object.entries(all).filter(([, problem]) => attempted || problem !== "required"));
  }, [spec, values, attempted]);

  const sending = send === "sending" || send === "waiting";
  const failed = send === "offline" || send === "access" || send === "unconfirmed" ? send : null;
  const closed = !answered && (entry.moved || !!readOnly);
  const locked = sending || closed || failed !== null;
  const { ref: guarded, armed } = useLayoutGuard(
    answered ? (queuedRun ? "queued" : "receipt") : closed ? "closed" : (failed ?? "ready"),
  );

  const reset = useCallback(() => {
    pending.current = null;
    setSent(null);
    setPressed(null);
    setSend("idle");
  }, []);
  // T3 said yes but the thread never showed the message (an id it had already seen, a stream that stopped): not a receipt.
  useEffect(() => {
    if (send !== "waiting" || answered) return;
    const timer = window.setTimeout(() => setSend("unconfirmed"), CONFIRM_MS);
    return () => window.clearTimeout(timer);
  }, [send, answered]);
  // The answer was taken out of the queue somewhere else (another device, the chat's own queue): the card is open again.
  const upcoming = nextAttempt(work.runs, entry.id);
  useEffect(() => {
    const id = pending.current?.messageId;
    if (send === "waiting" && id && !answered && uiAnswerAttempt(id) < upcoming) reset();
  }, [send, answered, upcoming, reset]);

  const deliver = async () => {
    const job = pending.current;
    if (!job || inFlight.current) return;
    inFlight.current = true;
    setSend("sending");
    try {
      if (room) await answerRoomCard(room.roomId, job.text, room.botSlug, { threadId, itemId: entry.id });
      else await sendCardAnswer(threadId, job.text, job.messageId);
      const answer = { button: job.key, values: job.values, text: job.text, at: Date.now() };
      rememberAnswer(threadId, entry.id, answer);
      setSent(answer);
      setSend(room ? "idle" : "waiting");
    } catch (error) {
      // Someone else got there first: the room says so, and the card is theirs now.
      if (room && (error as { status?: number })?.status === 409) reset();
      else setSend(error instanceof AccessNotApplied ? "access" : "offline");
    } finally {
      inFlight.current = false;
    }
  };

  // A required field still empty shows as "…" in the message of the button it holds back: that message can't go out yet.
  const sends = useMemo(() => {
    const blanks = Object.fromEntries(
      uiFields(spec).flatMap(({ name, element, type }) =>
        type === "TextField" && spec.elements[element]!.props.required === true && !String(values[name] ?? "").trim()
          ? [[name, "…"]]
          : [],
      ),
    );
    return Object.fromEntries(
      footerKeys(spec).map((key) => {
        const held = variants[key] === "primary" || variants[key] === "danger";
        return [key, answerText(spec, key, held ? { ...values, ...blanks } : values, uiWords())];
      }),
    );
  }, [spec, values, variants]);
  const context: UiCardContext = {
    spec,
    values,
    setValue: (name: string, value: UiValue) => {
      if (locked) return;
      setValues((current) => ({ ...current, [name]: value }));
    },
    problems,
    showProblems: true,
    locked: locked && !failed,
    frozen: false,
    variants,
    sends,
    sending: sending || failed ? pressed : null,
    armed,
    footer: failed ?? (sending ? "sending" : closed ? (readOnly && !entry.moved ? "archived" : "moved") : "idle"),
    retry: () => {
      // The same message again, whatever happened to the first try: T3 keeps one.
      if (failed && armed()) void deliver();
    },
    attempted: attempted && Object.keys(fieldProblems(spec, values)).length > 0,
    press: (key: string) => {
      if (locked || inFlight.current || !armed()) return;
      const emphasised = variants[key] === "primary" || variants[key] === "danger";
      if (emphasised && Object.keys(fieldProblems(spec, values)).length > 0) {
        setAttempted(true);
        window.requestAnimationFrame(() =>
          root.current?.querySelector<HTMLElement>('[aria-invalid="true"], fieldset[data-invalid] input')?.focus(),
        );
        return;
      }
      const text = answerText(spec, key, values, uiWords());
      if (!text) return;
      const attempt = Math.max(upcoming, storedAttempt(threadId, entry.id));
      pending.current = { key, text, values, messageId: uiAnswerMessageId(entry.id, attempt) };
      setPressed(key);
      void deliver();
    },
  };

  const enter = (event: KeyboardEvent) => {
    const target = event.target as HTMLElement;
    if (event.key !== "Enter" || !target.matches("input[data-uic-field]") || event.nativeEvent.isComposing) return;
    const main = footerKeys(spec).find((key) => variants[key] === "primary" || variants[key] === "danger");
    if (!main) return;
    event.preventDefault();
    context.press(main);
  };

  const receipt = known ? receiptOf(spec, known.button, known.values, uiWords()) : null;
  const sentText = deliveredText ?? known?.text ?? "";
  const title = receipt?.title || clip(sentText);
  // The title can be the bot's own words for the answer: what went out is written under it, whole.
  const sentLine = sentText && sentText !== title && <p className="uic-sent">{t("ui.sent", { text: sentText })}</p>;
  const answeredAt = entry.answer?.at ?? known?.at;
  const detail = [
    // A room keeps who a message was for, not which person wrote it: only this device's own answer has a name.
    room ? (known && room.userName ? t("ui.answeredBy", { name: room.userName }) : t("ui.answeredRoom")) : "",
    receipt?.detail,
    answeredAt ? when(answeredAt) : "",
  ]
    .filter(Boolean)
    .join(" · ");

  if (answered && queuedRun) {
    return (
      <Settle stateKey="queued">
        <RowCard
          ref={guarded}
          color={bot?.color}
          data-ui-card=""
          data-ui-phase="queued"
          tile={
            <IconTile tint="neutral">
              <HourglassIcon size={20} aria-hidden="true" />
            </IconTile>
          }
          title={t("ui.queuedTitle", { title })}
          subtitle={t("ui.queuedHint", { bot: bot?.name ?? "" })}
          aside={
            <button
              type="button"
              className={richButton("outline")}
              disabled={cancel.disabled}
              onClick={() => {
                if (!armed()) return;
                const next = uiAnswerAttempt(queuedRun.userMessageId) + 1;
                void cancel.send({ type: "queued-run.cancel", threadId, runId: queuedRun.id }, () => {
                  rememberAttempt(threadId, entry.id, next);
                  forgetAnswer(threadId, entry.id);
                  reset();
                });
              }}
            >
              {cancel.state === "sending" ? t("ui.queuedCancelling") : t("ui.queuedCancel")}
            </button>
          }
        >
          {sentLine && <div className="rich-receipt-note">{sentLine}</div>}
        </RowCard>
      </Settle>
    );
  }

  if (answered) {
    return (
      <Settle stateKey="receipt">
        <Receipt
          color={bot?.color}
          data-ui-card=""
          data-ui-phase="answered"
          tone="success"
          icon={<CheckIcon size={20} aria-hidden="true" />}
          title={title}
          subtitle={detail}
          note={sentLine || undefined}
          labels={{ show: t("ui.options.show"), hide: t("ui.options.hide") }}
          details={
            <UiFrame
              spec={spec}
              context={{ ...context, values: frozenValues, locked: true, frozen: true, sending: null }}
            />
          }
        />
      </Settle>
    );
  }

  return (
    <Settle stateKey={closed ? "closed" : "ready"}>
      <RichCard
        ref={(node) => {
          root.current = node;
          guarded(node);
        }}
        color={bot?.color}
        className="uic-card"
        aria-label={t("ui.cardLabel", { bot: bot?.name ?? "" })}
        data-ui-card=""
        data-ui-phase={closed ? "closed" : failed ? "failed" : sending ? "sending" : "ready"}
        data-sending={sending ? "" : undefined}
        onKeyDown={enter}
      >
        <UiFrame spec={spec} context={context} />
      </RichCard>
    </Settle>
  );
}
