// The question card of a conversation, a room and Needs you (board 27 · Requests · Cards, "Pergunta"): the bot's face and
// its question, one row per answer (the whole row answers), a box per row for "choose all that apply", and a footer only
// when one tap isn't enough. Once answered it is one receipt row; what was asked and what was answered stay a click away.
// The draft (step, answers, the typed answer) lives in lib/questionDrafts; this file only reads it and draws.
import { t } from "../../lib/i18n";
import { type ChangeEvent, useEffect, useId, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { flushSync } from "react-dom";
import { clsx } from "clsx";
import { CircleAlertIcon, ClockIcon, MonitorIcon, PencilIcon, XIcon } from "../../icons";
import { botOfProject } from "../../lib/kinbot/access";
import { useStepArming } from "../../lib/kinbot/useStepArming";
import { finishQuestionDraft, questionDraft } from "../../lib/questionDrafts";
import { isDocked, subscribeDocked, subscribeOutcome, wasAnsweredElsewhere } from "../../lib/kinbot/questionDock";
import { canFollowUpExpired, expiredQuestionMessage } from "../../lib/questionFollowUp";
import { messageCommand, useWorkCommand } from "../../lib/runtimeApi";
import {
  customQuestionAnswer,
  questionAnswers,
  requestQuestions,
  requestStatus,
  type QuestionAnswers,
} from "../../lib/runtimeRequests";
import type { Entry } from "../../lib/transcript";
import type { Bot } from "../../lib/types";
import { answerQuestion, dismissQuestion, openDialog, useApp } from "../../store";
import { Avatar } from "../Avatar";
import { Pill } from "../ui";
import { OptionRow } from "./OptionRow";
import { Receipt } from "./Receipt";
import { ResponseError, ResponseHint } from "./requestResponse";
import { IconTile, RichBody, RichCard, RichFooter, RichHeader, Settle } from "./RichCard";
import { StatusFace } from "./StatusFace";
import { Strip } from "./Strip";

type QuestionProps = {
  entry: Extract<Entry, { kind: "question" }>;
  threadId: string;
  /** (#227) Drawn in a transcript: a question still waiting is not drawn here while the composer shows it from behind it. */
  transcript?: boolean;
  readOnly?: boolean;
};
type Question = ReturnType<typeof requestQuestions>[number];

export function QuestionCard({ readOnly, ...props }: QuestionProps) {
  const { item, request } = props.entry;
  const key = `${props.threadId}:${item.id}:${item.requestId}`;
  // Only a genuinely expired card in a writable conversation keeps its options: each one becomes a new, quoted message.
  return !readOnly && canFollowUpExpired(item, request) ? (
    <ExpiredQuestionCard key={key} {...props} />
  ) : (
    <QuestionRequestCard key={key} readOnly={readOnly} {...props} />
  );
}

/** The bot that asks: the one of the thread's project, else the one whose main thread this is. */
export function useAskingBot(threadId: string): Bot | undefined {
  return useApp(
    (state) =>
      botOfProject(state.bots, state.threads[threadId]?.projectId) ??
      Object.values(state.bots).find((bot) => bot.mainThreadId === threadId),
  );
}

const optionValue = (option: Question["options"][number]) => option.value ?? option.label;
const ANSWER_TITLE_MAX = 120;
/** The start of an answer for a receipt's title, cut at a word when there is one near the end; the whole of it is under Show. */
function clampAnswer(answer: string) {
  if (answer.length <= ANSWER_TITLE_MAX) return answer;
  const text = answer.replace(/\s+/g, " ").trim();
  const cut = text.slice(0, ANSWER_TITLE_MAX);
  const space = cut.lastIndexOf(" ");
  return `${(space > ANSWER_TITLE_MAX * 0.6 ? cut.slice(0, space) : cut).trimEnd()}…`;
}
const letter = (index: number) => String.fromCharCode(65 + index);

function QuestionFace({ bot, status }: { bot: Bot | undefined; status: "waiting" | "idle" | "happy" }) {
  return (
    <IconTile bare={!!bot}>
      {bot ? (
        status === "happy" ? (
          <Avatar shape={bot.shape} color={bot.color} picture={bot.avatarImage} size={38} state="happy" />
        ) : (
          <StatusFace bot={bot} status={status} size={38} badge={false} />
        )
      ) : (
        <CircleAlertIcon size={20} aria-hidden="true" />
      )}
    </IconTile>
  );
}

/** "Step 2 of 3" and a segment per step, in the header: done steps full, the current one lit. */
function StepProgress({ at, total }: { at: number; total: number }) {
  return (
    <div role="status" className="question-progress" aria-label={t("card.q.progressLabel", { at: at + 1, total })}>
      <span className="question-step-label">{t("card.q.progress", { at: at + 1, total })}</span>
      <span aria-hidden="true" className="question-bars">
        {Array.from({ length: total }, (_, index) => (
          <span key={index} data-state={index < at ? "done" : index === at ? "now" : "next"} />
        ))}
      </span>
    </div>
  );
}

function ExpiredQuestionCard({ entry, threadId }: QuestionProps) {
  const { item } = entry;
  const bot = useAskingBot(threadId);
  const all = useMemo(() => requestQuestions(item.questions), [item.questions]);
  // Free-text questions have nothing to pick here; they are still quoted in the follow-up.
  const questions = useMemo(() => all.filter((question) => question.options.length > 0), [all]);
  const [step, setStep] = useState(0);
  const [answers, setAnswers] = useState<QuestionAnswers>({});
  // Sending a follow-up never touches the composer draft; useWorkCommand keeps its own in-flight state.
  const followUp = useWorkCommand(item.id);
  const noteId = useId();
  const active = useApp((s) => {
    const shell = s.threads[threadId];
    return (
      !!shell?.activeRunId ||
      ["preparing", "starting", "running", "waiting"].includes(shell?.activityRunStatus ?? shell?.status ?? "")
    );
  });
  const activeStep = Math.min(step, questions.length - 1);
  const armed = useStepArming(activeStep);
  const q = questions[activeStep];
  if (!q) return null;
  const multiple = questions.length > 1;
  const last = activeStep === questions.length - 1;
  const selection = answers[q.id];
  const picked = Array.isArray(selection) ? selection : typeof selection === "string" ? [selection] : [];
  // After a failed send only Retry stays: useWorkCommand would resend the first answer.
  const locked = followUp.disabled || followUp.state === "error";
  const send = (next: QuestionAnswers) => {
    const text = expiredQuestionMessage(all, next);
    if (text) void followUp.send(messageCommand(threadId, text, active));
  };
  const choose = (value: string) => {
    if (locked || armed()) return;
    if (!q.multiSelect) {
      const next = { ...answers, [q.id]: value };
      setAnswers(next);
      if (last) send(next);
      else setStep(activeStep + 1);
      return;
    }
    const values = picked.includes(value) ? picked.filter((pickedValue) => pickedValue !== value) : [...picked, value];
    setAnswers({ ...answers, [q.id]: values });
  };
  const confirmStep = () => {
    if (locked || !picked.length) return;
    if (last) send(answers);
    else setStep(activeStep + 1);
  };
  const footer = multiple || q.multiSelect;
  return (
    <RichCard
      data-kin-trusted=""
      className="question-card question-card-expired"
      aria-label={t("card.q.expiredLabel")}
      data-question-status="expired"
      color={bot?.color}
    >
      <RichHeader
        tile={<QuestionFace bot={bot} status="idle" />}
        title={q.question}
        subtitle={q.multiSelect ? t("card.q.multi") : undefined}
        aside={
          <>
            {multiple && <StepProgress at={activeStep} total={questions.length} />}
            <span className="question-terminal-status">
              <ClockIcon size={13} aria-hidden="true" />
              {t("card.status.expired")}
            </span>
          </>
        }
      />
      <RichBody>
        <div className="rich-options question-options" data-checklist={q.multiSelect || undefined}>
          {q.options.map((option, index) => {
            const value = optionValue(option);
            return (
              <OptionRow
                key={value}
                className="question-option"
                lead={letter(index)}
                checkbox={q.multiSelect}
                title={option.label}
                description={option.description}
                selected={picked.includes(value)}
                disabled={locked}
                aria-describedby={noteId}
                onClick={() => choose(value)}
              />
            );
          })}
        </div>
        <p id={noteId} className="question-expired-note">
          {t("card.q.expiredNote")}
        </p>
        {followUp.state !== "idle" && (
          <p
            role={followUp.state === "error" ? "alert" : "status"}
            className={clsx("question-followup-status", followUp.state === "error" && "text-danger")}
          >
            {followUp.state === "error" ? (
              <>
                {t("card.q.sendFailed")}{" "}
                <button type="button" className="underline" onClick={followUp.retry}>
                  {t("needs.retry")}
                </button>
              </>
            ) : followUp.state === "sending" ? (
              t("card.q.sendingAnswer")
            ) : (
              t("card.q.sentNew")
            )}
          </p>
        )}
      </RichBody>
      {footer && (
        <RichFooter primaryFirst hint={q.multiSelect ? t("question.chosen", { count: picked.length }) : undefined}>
          {/* The main answer first (it is the first stop for the keyboard); the footer draws it at the end of the row. */}
          {q.multiSelect && (
            <Pill
              className="question-navigation rich-primary"
              aria-describedby={noteId}
              disabled={locked || !picked.length}
              onClick={confirmStep}
            >
              {last ? t("card.q.sendAnswer") : t("card.q.next")}
            </Pill>
          )}
          {activeStep > 0 && (
            <Pill
              variant="soft"
              className="question-navigation rich-soft"
              aria-describedby={noteId}
              disabled={locked}
              onClick={() => setStep(activeStep - 1)}
            >
              {t("needs.back")}
            </Pill>
          )}
        </RichFooter>
      )}
    </RichCard>
  );
}

function QuestionRequestCard({ entry, threadId, transcript, readOnly }: QuestionProps) {
  const { item, request } = entry;
  const docked = useSyncExternalStore(subscribeDocked, () => isDocked(threadId));
  const elsewhere = useSyncExternalStore(subscribeOutcome, () =>
    wasAnsweredElsewhere(typeof item.requestId === "string" ? item.requestId : item.id),
  );
  const questions = requestQuestions(item.questions);
  // The draft belongs to this request: new question objects for the same request must not make a new draft.
  const draft = useMemo(
    () =>
      questionDraft(
        { threadId, itemId: item.id, requestId: typeof item.requestId === "string" ? item.requestId : item.id },
        questions,
      ),
    // oxlint-disable-next-line react-hooks/exhaustive-deps, react/memo-dependencies -- keyed by the request; the questions only seed it
    [threadId, item.id, item.requestId],
  );
  const {
    step,
    answers,
    custom,
    showCustom,
    response: responseState,
  } = useSyncExternalStore(draft.subscribe, draft.getSnapshot, draft.getSnapshot);
  const [reviewStep, setReviewStep] = useState(0);
  const editor = useRef<HTMLInputElement | HTMLTextAreaElement | null>(null);
  // Dismiss resolves the runtime request, while cancelling the question item.
  const status =
    item.status === "cancelled" && request?.status === "resolved" ? "cancelled" : requestStatus(item, request);
  const pending = status === "pending";
  const resolved = status === "resolved";
  const response = {
    state: responseState,
    disabled: !pending || !draft.editable || readOnly === true,
    send: draft.send,
  };
  useEffect(() => {
    if (!pending) finishQuestionDraft(draft);
  }, [pending, draft]);
  const answered = questionAnswers(item, request);
  const activeStep = Math.min(pending ? step : resolved ? reviewStep : 0, questions.length - 1);
  const armed = useStepArming(step);
  const q = questions[activeStep];
  const bot = useAskingBot(threadId);
  if (!q) return null;
  const takeOver =
    pending && bot && /take over|sign in|log ?in|2fa|captcha|verify/i.test(`${q.header ?? ""} ${q.question}`);
  const canEdit = () => pending && !response.disabled && draft.editable && step === draft.getSnapshot().step;
  const submit = (next: QuestionAnswers) => {
    if (!canEdit()) return;
    if (step < questions.length - 1) {
      draft.advance({ fromStep: step, answers: next, question: q, nextQuestion: questions[step + 1] });
      return;
    }
    draft.setAnswers(next);
    void response.send(() => answerQuestion(threadId, request?.id ?? item.requestId, next));
  };
  const choose = (value: string) => {
    if (!canEdit() || armed()) return;
    const current = draft.getSnapshot().answers;
    const answer = current[q.id];
    const selected = Array.isArray(answer) ? answer : [];
    const nextValue = q.multiSelect
      ? selected.includes(value)
        ? selected.filter((v) => v !== value)
        : [...selected, value]
      : value;
    const next = { ...current, [q.id]: nextValue };
    draft.selectAnswers(next);
    if (!q.multiSelect) submit(next);
  };
  const selection = pending ? answers[q.id] : resolved ? answered[q.id] : undefined;
  const checklist = pending && q.multiSelect === true;
  const chosen = (value: string) =>
    Array.isArray(selection) ? selection.includes(value) : !checklist && selection === value;
  const customAnswer = showCustom ? customQuestionAnswer(q, custom) : null;
  const currentAnswer =
    customAnswer ??
    (Array.isArray(selection)
      ? selection.length
        ? selection
        : null
      : typeof selection === "string" && selection.length
        ? selection
        : null);
  const submitCurrent = () => {
    if (currentAnswer !== null) submit({ ...draft.getSnapshot().answers, [q.id]: currentAnswer });
  };
  const customField = {
    ref: (element: HTMLInputElement | HTMLTextAreaElement | null) => {
      editor.current = element;
    },
    disabled: response.disabled,
    value: custom,
    onChange: (event: ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) =>
      draft.setCustom({ custom: event.target.value, question: q }),
    placeholder: t("card.q.own"),
    "aria-label": t("card.q.own"),
  };
  const revealCustom = () => {
    if (!canEdit()) return;
    // Keep reveal and focus in this explicit tap, so mobile keyboards may open.
    flushSync(() => draft.showCustom());
    editor.current?.focus({ preventScroll: true });
  };
  const multiple = questions.length > 1;
  const showFooter = (multiple && pending) || (pending && q.multiSelect === true);
  const last = activeStep === questions.length - 1;
  const picked =
    checklist && Array.isArray(selection)
      ? selection.map((value) => q.options.find((option) => optionValue(option) === value)?.label ?? value)
      : [];

  // ---- Not waiting any more: one receipt row. ----
  if (!pending) {
    const values = (question: Question) => {
      const value = answered[question.id];
      const list = Array.isArray(value) ? value : typeof value === "string" ? [value] : [];
      return list.map(
        (entryValue) => question.options.find((option) => optionValue(option) === entryValue)?.label ?? entryValue,
      );
    };
    const all = questions.flatMap(values);
    // A typed answer can be a paragraph: the row names the start of it, all of it is behind Show.
    const title = resolved
      ? multiple || all.length > 1
        ? t("receipt.answers", { count: multiple ? questions.length : all.length })
        : all[0]
          ? clampAnswer(all[0])
          : t("card.q.answered")
      : status === "expired"
        ? t("receipt.question.expired")
        : status === "cancelled"
          ? t("receipt.question.cancelled")
          : t("receipt.question.unavailable");
    // A multi-step receipt names the first question; the rest is one click away, one step at a time.
    const asked = multiple ? questions[0].question : q.question;
    const subtitle = resolved && elsewhere ? `${asked} · ${t("qd.elsewhere")}` : asked;
    const review = (
      <>
        <p className="question-detail-q">{q.question}</p>
        <div className="rich-options question-options">
          {q.options.map((option, index) => {
            const value = optionValue(option);
            if (!chosen(value)) return null;
            return (
              <OptionRow
                key={value}
                className="question-option"
                lead={letter(index)}
                title={option.label}
                selected
                disabled
              />
            );
          })}
          {Array.isArray(selection) || typeof selection === "string"
            ? (Array.isArray(selection) ? selection : [selection])
                .filter((value) => !q.options.some((option) => optionValue(option) === value))
                .map((value, index) => (
                  <p key={index} className="question-custom-answer">
                    {value}
                  </p>
                ))
            : null}
        </div>
        {multiple && (
          <div className="question-review-nav">
            <StepProgress at={activeStep} total={questions.length} />
            <div className="question-review-buttons">
              <Pill
                variant="soft"
                className="question-navigation rich-soft"
                disabled={activeStep === 0}
                onClick={() => setReviewStep(activeStep - 1)}
              >
                {t("needs.back")}
              </Pill>
              <Pill
                className="question-navigation rich-outline"
                disabled={last}
                onClick={() => setReviewStep(activeStep + 1)}
              >
                {t("card.q.next")}
              </Pill>
            </div>
          </div>
        )}
      </>
    );
    return (
      <Settle stateKey="resolved">
        <Receipt
          data-kin-trusted=""
          className="question-card question-card-answered"
          aria-label={resolved ? t("card.q.answeredLabel") : t("card.q.label")}
          data-question-status={status}
          tone={resolved ? "tint" : "neutral"}
          tile={
            resolved ? (
              <QuestionFace bot={bot} status="happy" />
            ) : (
              <IconTile tint="neutral">
                {status === "expired" ? (
                  <ClockIcon size={18} />
                ) : status === "cancelled" ? (
                  <XIcon size={18} />
                ) : (
                  <CircleAlertIcon size={18} />
                )}
              </IconTile>
            )
          }
          title={title}
          subtitle={subtitle}
          details={resolved ? review : undefined}
          color={bot?.color}
        />
      </Settle>
    );
  }

  // (#227) The composer shows a waiting question from behind it: it is not drawn twice
  if (transcript && docked) return null;
  const sending = response.state === "submitting" || response.state === "submitted";
  const hint = <ResponseHint pending={pending} state={response.state} />;
  return (
    <Settle stateKey="pending">
      <RichCard
        data-kin-trusted=""
        className="question-card"
        aria-label={t("card.q.label")}
        data-question-status={status}
        color={bot?.color}
      >
        <RichHeader
          tile={<QuestionFace bot={bot} status="waiting" />}
          title={q.question}
          subtitle={q.multiSelect ? t("card.q.multi") : undefined}
          aside={
            <>
              {multiple && <StepProgress at={activeStep} total={questions.length} />}
              {request?.responseCapability?.type === "message" && (
                <button
                  type="button"
                  disabled={response.disabled}
                  onClick={() => response.send(() => dismissQuestion(threadId, request.id), true)}
                  className="question-dismiss"
                  aria-label={t("common.dismiss")}
                >
                  <XIcon size={18} />
                </button>
              )}
            </>
          }
        />
        <RichBody>
          {takeOver && (
            <Strip
              tone="info"
              icon={<MonitorIcon size={15} />}
              action={
                <Pill
                  onClick={() => openDialog({ kind: "computer", slug: bot.slug })}
                  className="question-take-over rich-primary"
                >
                  {t("card.q.takeOver")}
                </Pill>
              }
            >
              {t("question.takeOver", { bot: bot.name })}
            </Strip>
          )}
          <div className="rich-options question-options" data-checklist={checklist || undefined}>
            {q.options.map((option, index) => {
              const value = optionValue(option);
              const mine = chosen(value);
              return (
                <OptionRow
                  key={value}
                  className="question-option"
                  lead={letter(index)}
                  checkbox={checklist}
                  title={option.label}
                  description={option.description}
                  selected={mine}
                  busy={mine && response.state === "submitting"}
                  disabled={response.disabled}
                  onClick={() => choose(value)}
                />
              );
            })}
            {q.allowCustomAnswer &&
              (showCustom ? (
                <form
                  onSubmit={(event) => {
                    event.preventDefault();
                    submitCurrent();
                  }}
                  className="rich-field question-custom-form"
                  data-active=""
                >
                  {q.initialAnswer !== undefined ? <textarea {...customField} rows={4} /> : <input {...customField} />}
                  {!showFooter && (
                    <Pill type="submit" className="rich-primary" disabled={currentAnswer === null || response.disabled}>
                      {t("card.q.send")}
                    </Pill>
                  )}
                </form>
              ) : (
                <OptionRow
                  className="question-custom-trigger"
                  lead={<PencilIcon size={14} />}
                  title={t("card.q.else")}
                  disabled={response.disabled}
                  onClick={revealCustom}
                />
              ))}
          </div>
          {picked.length > 0 && (
            <ul className="question-picked" aria-label={t("card.q.picked")}>
              {picked.map((label, index) => (
                <li key={index}>{label}</li>
              ))}
            </ul>
          )}
          <ResponseError pending={pending} state={response.state} />
          {!showFooter && sending && <div className="rich-hint question-sending">{hint}</div>}
        </RichBody>
        {showFooter && (
          <RichFooter
            primaryFirst
            hint={sending ? hint : q.multiSelect ? t("question.chosen", { count: picked.length }) : undefined}
          >
            {/* The main answer first (it is the first stop for the keyboard); the footer draws it at the end of the row. */}
            <Pill
              className="question-navigation rich-primary"
              disabled={response.disabled || currentAnswer === null}
              onClick={submitCurrent}
            >
              {last ? (multiple ? t("card.q.done") : t("card.q.sendAnswer")) : t("card.q.next")}
            </Pill>
            {activeStep > 0 && (
              <Pill
                variant="soft"
                className="question-navigation rich-soft"
                disabled={response.disabled}
                onClick={() => draft.back({ question: q, previousQuestion: questions[step - 1] })}
              >
                {t("needs.back")}
              </Pill>
            )}
          </RichFooter>
        )}
      </RichCard>
    </Settle>
  );
}
