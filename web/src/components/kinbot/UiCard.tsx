// (#204) A card a bot drew with `ui_show` (boards "26 · Generative UI"), in the chat, in a room and in history. The bot's spec
// is drawn by json-render with Kinbot's own pieces (UiRegistry); this file owns everything around it: the person's choices,
// the button that sends them, and what the card becomes: sending, queued, answered (a receipt with the options a click away),
// not sent (the choice stays marked, with Try again) and closed (the conversation moved on, or the chat is archived).
//
// A tap sends one chat message (`shared/ui-answer.mts`) with an id the card gives it, so a reload finds the card answered.
// It is never an approval and never reaches Kinbot's own requests: the card carries no seal, no `data-kin-trusted`, no amber.
import { JSONUIProvider, Renderer } from "@json-render/react";
import type { Spec } from "@json-render/core";
import { useMemo, useRef, useState, type KeyboardEvent } from "react";
import { CheckIcon, ChevronDownIcon, HourglassIcon, TriangleAlertIcon } from "../../icons";
import { fmt, t } from "../../lib/i18n";
import { useLayoutGuard } from "../../lib/kinbot/useLayoutGuard";
import { answerCommand, uiWords } from "../../lib/kinbot/uiCardModel";
import { forgetAnswer, rememberAnswer, storedAnswer, type StoredAnswer } from "../../lib/kinbot/uiAnswers";
import { useRuntimeWork, useWorkCommand } from "../../lib/runtimeApi";
import type { Entry } from "../../lib/transcript";
import { answerRoomCard, useApp } from "../../store";
import { buttonVariants, footerKeys, type UiSpec } from "../../../../shared/ui-spec.mts";
import {
  answerText,
  fieldProblems,
  initialValues,
  receiptOf,
  uiAnswerCardId,
  uiAnswerMessageId,
  type UiValue,
  type UiValues,
} from "../../../../shared/ui-answer.mts";
import { Receipt, RowCard } from "./Receipt";
import { useAskingBot } from "./QuestionCard";
import { richButton } from "./richButton";
import { IconTile, RichCard, Settle, usePanelId } from "./RichCard";
import { ShimmerText, Skeleton } from "./Shimmer";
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
  const [attempt, setAttempt] = useState(1);
  const [pressed, setPressed] = useState<string | null>(null);
  const [sent, setSent] = useState<StoredAnswer | null>(null);
  const root = useRef<HTMLElement>(null);
  const armed = useLayoutGuard(root);
  const messageId = uiAnswerMessageId(entry.id, attempt);
  const action = useWorkCommand(`${threadId}:${entry.id}:${attempt}`);
  const cancel = useWorkCommand(`${threadId}:${entry.id}:cancel:${attempt}`);
  const work = useRuntimeWork(threadId);
  const active = useApp((state) => {
    const shell = state.threads[threadId];
    return (
      !!shell?.activeRunId ||
      ["preparing", "starting", "running", "waiting"].includes(shell?.activityRunStatus ?? shell?.status ?? "")
    );
  });

  // An answer still in the queue is no turn item yet: the run T3 keeps for it is what says the card was answered.
  const queuedRun = !entry.answer
    ? work.runs.find((run) => run.status === "queued" && uiAnswerCardId(run.userMessageId) === entry.id)
    : undefined;
  const answered = entry.answer !== null || sent !== null || queuedRun !== undefined;
  const known = sent ?? stored;
  const frozenValues: UiValues = known?.values ?? {};

  const problems = useMemo(() => {
    const all = fieldProblems(spec, values);
    // A field that is only empty says so after a try to send; one that is wrong says so as soon as it is.
    return Object.fromEntries(Object.entries(all).filter(([, problem]) => attempted || problem !== "required"));
  }, [spec, values, attempted]);

  const [roomState, setRoomState] = useState<"idle" | "sending" | "error" | "submitted">("idle");
  const sending = room ? roomState === "sending" : action.state === "sending";
  const failed = room ? roomState === "error" : action.state === "error";
  const submitted = room ? roomState === "submitted" : action.state === "submitted";
  const closed = !answered && (entry.moved || !!readOnly);
  const locked = sending || submitted || closed || failed;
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
    sending: sending || failed ? pressed : null,
    armed,
    footer: failed
      ? "error"
      : sending
        ? "sending"
        : closed
          ? readOnly && !entry.moved
            ? "archived"
            : "moved"
          : "idle",
    retry: () => (room ? pressed && context.press(pressed, true) : action.retry()),
    attempted: attempted && Object.keys(fieldProblems(spec, values)).length > 0,
    press: (key: string, again = false) => {
      // A retry (after "not sent") is the one press a failed card still takes.
      if (again ? sending || submitted || closed : locked) return;
      if (!armed()) return;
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
      setPressed(key);
      const done = () => {
        const answer = { button: key, values, at: Date.now() };
        rememberAnswer(threadId, entry.id, answer);
        setSent(answer);
      };
      if (room) {
        setRoomState("sending");
        answerRoomCard(room.roomId, text, room.botSlug, { threadId, itemId: entry.id }).then(
          () => {
            done();
            setRoomState("submitted");
          },
          // Someone else got there first: the room says so, and the card is theirs now.
          (error: { status?: number }) => setRoomState(error?.status === 409 ? "idle" : "error"),
        );
        return;
      }
      void action.send(answerCommand(threadId, messageId, text, active), done);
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
  const queuedText = queuedRun
    ? work.messages.find((message) => message.id === queuedRun.userMessageId)?.text
    : undefined;
  const title = receipt?.title || clip(entry.answer?.text ?? queuedText ?? "");
  const answeredAt = entry.answer?.at ?? known?.at;
  const detail = [
    room ? t("ui.answeredBy", { name: room.userName }) : "",
    receipt?.detail,
    answeredAt ? when(answeredAt) : "",
  ]
    .filter(Boolean)
    .join(" · ");

  if (answered && queuedRun) {
    return (
      <Settle stateKey="queued">
        <RowCard
          color={bot?.color}
          data-ui-card=""
          data-ui-phase="queued"
          tile={
            <IconTile tint="neutral">
              <HourglassIcon size={20} aria-hidden="true" />
            </IconTile>
          }
          title={title}
          subtitle={t("ui.queuedHint", { bot: bot?.name ?? "" })}
          aside={
            <button
              type="button"
              className={richButton("outline")}
              disabled={cancel.disabled}
              onClick={() => {
                void cancel.send({ type: "queued-run.cancel", threadId, runId: queuedRun.id }, () => {
                  forgetAnswer(threadId, entry.id);
                  setSent(null);
                  setPressed(null);
                  setAttempt((value) => value + 1);
                });
              }}
            >
              {cancel.state === "sending" ? t("ui.queuedCancelling") : t("ui.queuedCancel")}
            </button>
          }
        />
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
        ref={root}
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

/** While the call is still being made: a line, and a skeleton in the final shape, so nothing jumps when the card arrives. */
export function UiDrawing() {
  return (
    <div className="uic-drawing" role="status" aria-label={t("ui.drawingLabel")} data-ui-phase="drawing">
      <p className="uic-drawing-row">
        <ShimmerText>{t("ui.drawing")}</ShimmerText>
      </p>
      <div className="rich-card uic-skeleton shimmer-container" aria-hidden="true">
        <div className="uic-skeleton-head">
          <Skeleton width={38} height={38} radius={12} />
          <div>
            <Skeleton width={150} height={9} />
            <Skeleton width={96} height={7} />
          </div>
        </div>
        <div className="uic-skeleton-body">
          {[0, 1, 2].map((index) => (
            <Skeleton key={index} width="100%" height={110} radius={14} />
          ))}
        </div>
        <div className="uic-skeleton-foot">
          <Skeleton width={110} height={8} />
          <Skeleton width={96} height={34} radius={10} />
        </div>
      </div>
    </div>
  );
}

/** A spec the gateway (or this page) refused: one quiet line, red, with what the bot got back one click away. */
export function UiFailed({ entry, threadId }: { entry: Extract<Entry, { kind: "ui-failed" }>; threadId: string }) {
  const [open, setOpen] = useState(false);
  const panel = usePanelId();
  const work = useRuntimeWork(threadId);
  const retrying = work.runs.some(
    (run) => run.id === entry.runId && ["running", "starting", "preparing", "waiting"].includes(run.status),
  );
  return (
    <div className="uic-failed" data-ui-phase="failed-spec">
      <button
        type="button"
        className="uic-failed-row"
        aria-expanded={open}
        aria-controls={open ? panel : undefined}
        onClick={() => setOpen((value) => !value)}
      >
        <TriangleAlertIcon size={15} aria-hidden="true" />
        <span className="uic-failed-title">{t("ui.failed")}</span>
        {retrying && <span className="uic-failed-aside">{t("ui.failedRetry")}</span>}
        <ChevronDownIcon size={14} aria-hidden="true" className="uic-more-caret" data-open={open ? "" : undefined} />
      </button>
      {open && (
        <div id={panel} className="uic-failed-detail">
          <p>{t("ui.failedDetails")}</p>
          <ul>
            {entry.errors.map((line, index) => (
              <li key={index}>{line}</li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
