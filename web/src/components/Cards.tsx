import { t } from "../lib/i18n";
import { memo, useEffect, useId, useMemo, useRef, useState, useSyncExternalStore, type ChangeEvent } from "react";
import { flushSync } from "react-dom";
import clsx from "clsx";
import {
  CheckIcon,
  ClockIcon,
  ExternalLinkIcon,
  EyeIcon,
  EyeOffIcon,
  FileTextIcon,
  KeyRoundIcon,
  LockIcon,
  Maximize2Icon,
  MonitorIcon,
  PencilIcon,
  SendIcon,
  SparklesIcon,
  SquareIcon,
  XIcon,
} from "../icons";
import { Avatar } from "./Avatar";
import { SubagentRow } from "./ThreadFamily";
import { sameTaskBot } from "../lib/threadFamily";
import { Pill, Spinner } from "./ui";
import { AlwaysForBot } from "./kinbot/AccessLevel";
import { ApprovalRuleLine, useRuleActions } from "./kinbot/ApprovalRuleLine";
import { StaleRequest } from "./kinbot/StaleRequest";
import { useNow } from "./kinbot/WorkLog";
import { sameApproval } from "../lib/kinbot/approvalGuard";
import { describeScope, useApprovalRules } from "../lib/kinbot/approvalRules";
import { staleKind } from "../lib/kinbot/staleRequests";
import { botOfProject } from "../lib/kinbot/access";
import { ApprovalFrame } from "./kinbot/ApprovalFrame";
import { approvalAnchor } from "../lib/kinbot/toolCall"; // a call waiting on this card scrolls to it
import {
  answerQuestion,
  answerSecret,
  assetUrl,
  dismissQuestion,
  openDialog,
  respondRequest,
  selectThread,
  toast,
  useApp,
} from "../store";
import { timeAgo } from "../lib/projects";
import { clockTime, dayLabel, fullDay, fullTime } from "../lib/messageTime";
import { assetKey, assetSource } from "../lib/assetCopies";
import type { Entry } from "../lib/transcript";
import type { Bot } from "../lib/types";
import {
  approvalDecision,
  approvalOptions,
  customQuestionAnswer,
  questionAnswers,
  requestQuestions,
  requestStatus,
  secretInputs,
  secretLink,
  secretStatus,
  type ApprovalDecision,
  type SecretInput,
  type QuestionAnswers,
} from "../lib/runtimeRequests";
import { finishQuestionDraft, questionDraft } from "../lib/questionDrafts";
import { canFollowUpExpired, expiredQuestionMessage } from "../lib/questionFollowUp";
import { messageCommand, useWorkCommand } from "../lib/runtimeApi";
import { useVisualViewport } from "../lib/useVisualViewport";
import "./RequestCards.css";
import "./AutomatedCard.css";
import "./PageCard.css";
import { ResourceComposer } from "./WorkspaceResource";

// i18n-todo:start (the conversation's own lines, not yet translated)
export function DateSep({ at }: { at: string }) {
  const date = new Date(at);
  if (Number.isNaN(date.getTime())) return null;
  return (
    <div className="py-3 text-center text-[12px] text-muted">
      <time dateTime={at} title={fullDay(date)}>
        {dayLabel(date)}
      </time>
    </div>
  );
}

/** A bubble's time of day. Hover shows the full date; a tap toggles it, for touch screens. */
export function MessageTime({
  at,
  align = "start",
  className,
}: {
  at: string;
  align?: "start" | "end";
  className?: string;
}) {
  const [full, setFull] = useState(false);
  const date = new Date(at);
  if (Number.isNaN(date.getTime())) return null;
  const long = fullTime(date);
  return (
    <button
      type="button"
      aria-label={long}
      aria-pressed={full}
      title={long}
      onClick={() => setFull((value) => !value)}
      className={clsx(
        "max-w-full cursor-pointer select-none rounded-sm text-[11px] leading-4 text-muted pointer-coarse:min-h-6 tabular-nums focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent",
        align === "end" ? "text-end" : "text-start",
        className,
      )}
    >
      <time dateTime={at}>{full ? long : clockTime(date)}</time>
    </button>
  );
}

const EVENT_ICON = {
  routine: <ClockIcon size={13} />,
  memory: <SparklesIcon size={13} />,
  rename: <PencilIcon size={12} />,
  send: <SendIcon size={12} />,
  task: <SparklesIcon size={13} />,
  stop: <SquareIcon size={11} />,
  file: <FileTextIcon size={13} />,
  vault: <KeyRoundIcon size={12} />,
};

export function EventLine({ entry }: { entry: Extract<Entry, { kind: "event" }> }) {
  return (
    <div className="fade-up flex items-center justify-center gap-1.5 py-2 text-[13px] text-muted">
      <span>{entry.text}</span>
      {entry.bot ? (
        <Avatar shape={entry.bot.shape} color={entry.bot.color} picture={entry.bot.avatarImage} size={14} />
      ) : (
        entry.icon && entry.icon !== "send" && <span className="opacity-80">{EVENT_ICON[entry.icon]}</span>
      )}
      {entry.strong && <span className="text-fg">{entry.strong}</span>}
    </div>
  );
}

const ROUTINE_STATE_LABEL = {
  finished: "Completed",
  passed: "Passed quietly",
  failed: "Failed",
  waiting: "Needs attention",
  running: "Running…",
  stopped: "Stopped",
  unavailable: "Result unavailable",
} as const;

/** A routine's report, derived from T3's run; it is not a model turn and never wakes the Bot. */
export function RoutineReportLine({ entry, bot }: { entry: Extract<Entry, { kind: "routine-report" }>; bot: Bot }) {
  const state = ROUTINE_STATE_LABEL[entry.state];
  return (
    <div
      role="group"
      aria-label={`${bot.name}, routine ${entry.title}: ${state}`}
      className="fade-up flex flex-wrap items-center justify-start gap-x-2 gap-y-1 py-2 text-left text-[13px] text-muted sm:justify-center sm:text-center"
    >
      <ClockIcon size={13} className="shrink-0 opacity-80" aria-hidden="true" />
      <Avatar shape={bot.shape} color={bot.color} picture={bot.avatarImage} size={14} />
      <span className="sr-only">{bot.name}</span>
      <span className="break-words text-fg">{entry.title}</span>
      <span
        className={clsx(
          "shrink-0",
          entry.state === "failed"
            ? "text-danger"
            : entry.state === "waiting"
              ? "text-attention"
              : entry.state === "running" || entry.state === "passed"
                ? "text-muted"
                : "text-fg",
        )}
      >
        {state}
      </span>
      <span
        className={clsx(
          "line-clamp-2 min-w-0 flex-1 sm:line-clamp-1 sm:flex-none",
          entry.state === "failed" ? "text-danger" : entry.state === "passed" ? "text-muted" : "text-fg",
        )}
      >
        {entry.summary}
      </span>
      <time dateTime={entry.at} className="shrink-0 text-[12px]">
        {timeAgo(entry.at)}
      </time>
      {entry.threadId && (
        <button
          type="button"
          aria-label={`Open the ${entry.title} conversation`}
          className="inline-flex min-h-6 min-w-6 shrink-0 items-center px-1 underline underline-offset-2 hover:text-fg max-sm:min-h-11"
          onClick={() => selectThread(bot, entry.threadId!)}
        >
          Open
        </button>
      )}
    </div>
  );
}

export function AutomatedCard({ entry }: { entry: Extract<Entry, { kind: "automated" }> }) {
  const { message, fromBot } = entry;
  return (
    <div className="automated-card fade-up">
      <div className="automated-head">
        {fromBot ? (
          <Avatar shape={fromBot.shape} color={fromBot.color} picture={fromBot.avatarImage} size={20} />
        ) : (
          <ClockIcon size={15} aria-hidden="true" />
        )}
        <span className="automated-title">{message.summary}</span>
        <span className="automated-from">From {message.from}</span>
      </div>
      {message.issues.length > 0 && (
        <ul className="automated-issues">
          {message.issues.map((issue) => (
            <li key={issue.id} data-level={issue.level} title={issue.detail}>
              <span className="automated-dot" aria-hidden="true" />
              <span className="automated-issue">{issue.title}</span>
              {issue.state && <span className="automated-state">{issue.state}</span>}
              <span className="sr-only">{issue.level}</span>
            </li>
          ))}
        </ul>
      )}
      <details className="automated-details">
        <summary>Instructions</summary>
        <div className="automated-body">{message.text}</div>
      </details>
    </div>
  );
}

// i18n-todo:end
function CardShell({ children, className }: { children: React.ReactNode; className?: string }) {
  // (#118) a request card (a secret, the vault) is a trusted part: a theme's CSS never reaches inside it.
  return (
    <div
      data-kin-trusted=""
      className={clsx("fade-up my-1.5 w-full max-w-[560px] rounded-[18px] bg-card p-1.5", className)}
    >
      {children}
    </div>
  );
}

function CardHeader({ icon, title, status }: { icon: React.ReactNode; title: string; status?: React.ReactNode }) {
  return (
    <div className="flex h-8 items-center gap-2 px-2.5 text-[13px]">
      <span className="text-muted">{icon}</span>
      <span className="font-medium">{title}</span>
      <span className="ml-auto text-[12.5px] text-muted">{status}</span>
    </div>
  );
}

// A fulfilled RPC acknowledges submission. Only server snapshots resolve cards.
// The ref also guards multiple events before React commits disabled controls.
type ResponseState = "idle" | "submitting" | "submitted" | "error";
function useRequestResponse(pending: boolean) {
  const [state, setState] = useState<ResponseState>("idle");
  const locked = useRef(false);
  const canRespond = useRef(pending);
  canRespond.current = pending;
  const send = async (action: () => Promise<void>, onSubmitted?: () => void) => {
    // Resolves whether the answer went out (Needs you's reply waits on it)
    if (!canRespond.current || locked.current) return false;
    locked.current = true;
    setState("submitting");
    try {
      await action();
      onSubmitted?.();
      setState("submitted");
      return true;
    } catch {
      // Never render raw transport errors: secret providers may echo input.
      locked.current = false;
      setState("error");
      return false;
    }
  };
  return { state, send, disabled: !pending || state === "submitting" || state === "submitted" };
}

function ResponseFeedback({ pending, state }: { pending: boolean; state: ResponseState }) {
  if (!pending || state === "idle") return null;
  return (
    <div
      role={state === "error" ? "alert" : "status"}
      className={clsx("px-2.5 pt-2 pb-1 text-[12.5px]", state === "error" ? "text-danger" : "text-muted")}
    >
      {state === "error" ? t("card.resp.error") : state === "submitting" ? t("card.resp.sending") : t("card.resp.sent")}
    </div>
  );
}

// ---------- approval ----------
type ApprovalProps = { entry: Extract<Entry, { kind: "approval" }>; threadId: string };
export function ApprovalCard(props: ApprovalProps) {
  return (
    <ApprovalRequestCard key={`${props.threadId}:${props.entry.item.id}:${props.entry.item.requestId}`} {...props} />
  );
}

function ApprovalRequestCard({ entry, threadId }: ApprovalProps) {
  const { item, request } = entry;
  const status = requestStatus(item, request);
  const pending = status === "pending";
  const response = useRequestResponse(pending);
  const offline = useApp((state) => state.offline); // An approval is never queued, so it can't be answered while T3 can't be reached
  const bot = useApp((state) => botOfProject(state.bots, state.threads[threadId]?.projectId));
  const updatedAt = useApp((state) => state.threads[threadId]?.updatedAt);
  const requestId = request?.id ?? item.requestId;
  const gateway = useApprovalRules((state) => state.decisions[requestId]); // (#62) What the gateway answered with a rule
  const now = useNow(pending, 60_000);
  const decided = approvalDecision(item, request);
  const options = approvalOptions(item.options);
  const kindLabel = (kind: string) =>
    kind === "command" ||
    kind === "file-change" ||
    kind === "file-read" ||
    kind === "permission" ||
    kind === "mcp-elicitation"
      ? t(`approval.kind.${kind}`)
      : undefined;
  const statusLabel = pending
    ? t("card.status.waiting")
    : gateway?.effect === "never"
      ? t("card.status.blockedNever")
      : gateway?.effect === "allow"
        ? t("card.status.allowedRule")
        : status === "expired"
          ? t("card.status.expired")
          : status === "cancelled" || decided === "cancel"
            ? t("card.status.cancelled")
            : status === "unavailable"
              ? t("card.status.unavailable")
              : decided === "decline"
                ? t("card.status.denied")
                : decided
                  ? t("card.status.allowed")
                  : t("card.status.resolved");
  // (#63) The answer goes out for the request the person was shown. If T3 changed what it asks since, nothing is sent.
  const act = (decision: ApprovalDecision) =>
    response.send(async () => {
      if (!sameApproval(item, useApp.getState().threadData[threadId]?.items[item.id])) {
        toast(t("card.changed"));
        throw new Error("The request changed"); // i18n-ok: never shown
      }
      await respondRequest(threadId, requestId, decision);
    });
  const rules = useRuleActions(bot, item, (decision) => act(decision));
  const stale = staleKind(request, request?.createdAt ?? item.startedAt, now);
  const staleOnCard = stale ?? (status === "unavailable" ? "dead" : null);
  return (
    // The card is drawn by ApprovalFrame; the request, its response and what each button sends stay here
    <ApprovalFrame
      threadId={threadId}
      anchor={approvalAnchor(item.id)}
      requestKind={item.requestKind}
      title={item.title || kindLabel(item.requestKind)}
      reason={item.reason}
      command={item.prompt}
      wrapAnywhere={item.requestKind === "command" && item.nativeItemRef?.driver === "antigravity"}
      pending={pending}
      statusLabel={statusLabel}
      options={options}
      disabled={response.disabled || offline}
      offline={offline}
      onAct={act}
      always={
        <AlwaysForBot
          threadId={threadId}
          item={item}
          answer={(decision) => act(decision)}
          disabled={response.disabled || offline}
        />
      }
      feedback={<ResponseFeedback pending={pending} state={response.state} />}
      expiresAt={
        typeof item.expiresAt === "string" ? item.expiresAt : undefined
      } /* "expires in 28 min" when T3 sends a time */
      rule={
        bot && rules.offer && !rules.offer.blockedBy ? (
          <ApprovalRuleLine
            botName={bot.name}
            scope={rules.offer.scope}
            canAllow={rules.offer.canAllow}
            busy={rules.busy || response.disabled || offline}
            onAllow={() => void rules.remember("allow")}
            onNever={() => void rules.remember("never")}
          />
        ) : null
      }
      ruleNote={
        gateway?.effect === "never" ? (
          <>
            {t("card.rule.never")}
            {gateway.scope ? <>: {describeScope(gateway.scope)}</> : null}.{" "}
            {t("card.rule.neverTold", { bot: bot?.name ?? t("approval.theBot") })}
          </>
        ) : gateway?.effect === "allow" ? (
          <>
            {t("card.rule.allow")}
            {gateway.scope ? <>: {describeScope(gateway.scope)}</> : null}.
          </>
        ) : gateway?.effect === "level" ? (
          <>{t("card.rule.level", { bot: bot?.name ?? t("card.theBot") })}</>
        ) : null
      }
      old={
        staleOnCard && bot ? (
          <StaleRequest
            kind={staleOnCard}
            botName={bot.name}
            waitedMs={Math.max(0, now - Date.parse(request?.createdAt ?? item.startedAt ?? ""))}
            threadId={threadId}
            at={updatedAt}
          />
        ) : null
      }
    />
  );
}

// ---------- question ----------
type QuestionProps = { entry: Extract<Entry, { kind: "question" }>; threadId: string };
export function QuestionCard({ readOnly, ...props }: QuestionProps & { readOnly?: boolean }) {
  const { item, request } = props.entry;
  const key = `${props.threadId}:${item.id}:${item.requestId}`;
  // Only a genuinely expired card in a writable conversation keeps its options: each one becomes a new, quoted message.
  return !readOnly && canFollowUpExpired(item, request) ? (
    <ExpiredQuestionCard key={key} {...props} />
  ) : (
    <QuestionRequestCard key={key} {...props} />
  );
}

function ExpiredQuestionCard({ entry, threadId }: QuestionProps) {
  const { item } = entry;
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
  const q = questions[activeStep];
  if (!q) return null;
  const multiple = questions.length > 1;
  const last = activeStep === questions.length - 1;
  const selection = answers[q.id];
  const picked = Array.isArray(selection) ? selection : typeof selection === "string" ? [selection] : [];
  const row = q.options.length <= 3 && q.options.every((option) => option.label.length <= 24);
  const notes = q.options
    .map((option) => option.description)
    .filter(Boolean)
    .join(" · ");
  // After a failed send only Retry stays: useWorkCommand would resend the first answer.
  const locked = followUp.disabled || followUp.state === "error";
  const send = (next: QuestionAnswers) => {
    const text = expiredQuestionMessage(all, next);
    if (text) void followUp.send(messageCommand(threadId, text, active));
  };
  const choose = (value: string) => {
    if (locked) return;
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
  return (
    <section
      data-kin-trusted=""
      className="question-card question-card-expired fade-up"
      aria-label={t("card.q.expiredLabel")}
      data-question-status="expired"
    >
      <div className="question-card-header">
        <h3 className="question-card-title">{q.question}</h3>
      </div>
      <p className="question-terminal-status">{t("card.status.expired")}</p>
      <p id={noteId} className="question-expired-note">
        {t("card.q.expiredNote")}
      </p>
      {q.multiSelect && <p className="question-hint">{t("card.q.multi")}</p>}
      <div className="question-options" data-layout={row ? "row" : "stack"} data-checklist={q.multiSelect || undefined}>
        {q.options.map((option, index) => {
          const value = option.value ?? option.label;
          const chosen = picked.includes(value);
          return (
            <button
              type="button"
              key={value}
              disabled={locked}
              aria-pressed={chosen}
              aria-describedby={noteId}
              onClick={() => choose(value)}
              className="question-option"
            >
              <span className="question-option-badge">
                {q.multiSelect ? chosen && <CheckIcon size={14} aria-hidden="true" /> : String.fromCharCode(65 + index)}
              </span>
              <span className="question-option-copy">
                <span className="question-option-label">{option.label}</span>
                {!row && option.description && (
                  <span className="question-option-description">{option.description}</span>
                )}
              </span>
            </button>
          );
        })}
      </div>
      {row && notes && <p className="question-option-notes">{notes}</p>}
      {(multiple || q.multiSelect) && (
        <div className="question-card-footer">
          {multiple && (
            <div
              role="status"
              className="question-progress"
              aria-label={t("card.q.progressLabel", { at: activeStep + 1, total: questions.length })}
            >
              <span className="question-step-label">
                {t("card.q.progress", { at: activeStep + 1, total: questions.length })}
              </span>
              {questions.map((question, index) => (
                <span
                  key={question.id}
                  aria-hidden="true"
                  className="question-progress-dot"
                  data-active={index === activeStep}
                />
              ))}
            </div>
          )}
          <div className="question-navigation-actions">
            {activeStep > 0 && (
              <Pill
                variant="soft"
                className="question-navigation"
                aria-describedby={noteId}
                disabled={locked}
                onClick={() => setStep(activeStep - 1)}
              >
                {t("needs.back")}
              </Pill>
            )}
            {q.multiSelect && (
              <Pill
                className="question-navigation"
                aria-describedby={noteId}
                disabled={locked || !picked.length}
                onClick={confirmStep}
              >
                {last ? t("card.q.sendAnswer") : t("card.q.next")}
              </Pill>
            )}
          </div>
        </div>
      )}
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
    </section>
  );
}

function QuestionRequestCard({ entry, threadId }: QuestionProps) {
  const { item, request } = entry;
  const questions = requestQuestions(item.questions);
  const draft = useMemo(
    () =>
      questionDraft(
        { threadId, itemId: item.id, requestId: typeof item.requestId === "string" ? item.requestId : item.id },
        questions,
      ),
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
  const response = { state: responseState, disabled: !pending || !draft.editable, send: draft.send };
  useEffect(() => {
    if (!pending) finishQuestionDraft(draft);
  }, [pending, draft]);
  const answered = questionAnswers(item, request);
  const activeStep = Math.min(pending ? step : resolved ? reviewStep : 0, questions.length - 1);
  const q = questions[activeStep];
  const bot = useApp((s) => Object.values(s.bots).find((b) => b.mainThreadId === threadId));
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
    if (!canEdit()) return;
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
  const values = resolved
    ? Array.isArray(selection)
      ? selection
      : typeof selection === "string"
        ? [selection]
        : []
    : [];
  const customValues = values.filter((value) => !q.options.some((option) => (option.value ?? option.label) === value));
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
  const statusLabel = resolved
    ? t("card.q.answered")
    : status === "expired"
      ? t("card.status.expired")
      : status === "cancelled"
        ? t("card.status.cancelled")
        : status === "unavailable"
          ? t("card.status.unavailable")
          : t("card.status.waiting");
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
    className: "question-custom-editor",
  };
  const revealCustom = () => {
    if (!canEdit()) return;
    // Keep reveal and focus in this explicit tap, so mobile keyboards may open.
    flushSync(() => draft.showCustom());
    editor.current?.focus({ preventScroll: true });
  };
  const multiple = questions.length > 1;
  const showFooter = (multiple && (pending || resolved)) || (pending && q.multiSelect === true);
  const last = activeStep === questions.length - 1;
  const row = q.options.length <= 3 && q.options.every((option) => option.label.length <= 24);
  const notes = q.options
    .map((option) => option.description)
    .filter(Boolean)
    .join(" · ");
  const picked =
    checklist && Array.isArray(selection)
      ? selection.map((value) => q.options.find((option) => (option.value ?? option.label) === value)?.label ?? value)
      : [];

  return (
    <section
      data-kin-trusted=""
      className={clsx("question-card fade-up", resolved && "question-card-answered")}
      aria-label={resolved ? t("card.q.answeredLabel") : t("card.q.label")}
      data-question-status={status}
    >
      <div className="question-card-header">
        <h3 className="question-card-title">{q.question}</h3>
        {pending && request?.responseCapability?.type === "message" && (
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
      </div>
      {resolved && <span className="sr-only">{t("card.q.answered")}</span>}
      {!pending && !resolved && <p className="question-terminal-status">{statusLabel}</p>}
      {pending && q.multiSelect && <p className="question-hint">{t("card.q.multi")}</p>}
      {takeOver && (
        <div className="pb-2">
          <Pill onClick={() => openDialog({ kind: "computer", slug: bot.slug })} className="w-full">
            <MonitorIcon size={14} /> {t("card.q.takeOver")}
          </Pill>
        </div>
      )}
      {resolved && (
        <div className="question-answer-summary">
          <span>{t("card.q.yourAnswer")}</span>
          <p>
            {values
              .map((value) => q.options.find((option) => (option.value ?? option.label) === value)?.label ?? value)
              .join(", ")}
          </p>
        </div>
      )}
      {/* Short choices are small pills in a row, with what they mean in one quiet line underneath. */}
      <div className="question-options" data-layout={row ? "row" : "stack"} data-checklist={checklist || undefined}>
        {q.options.map((option, index) => {
          const value = option.value ?? option.label;
          if (resolved && !chosen(value)) return null;
          return (
            <button
              type="button"
              key={value}
              disabled={response.disabled}
              aria-pressed={chosen(value)}
              onClick={() => choose(value)}
              className="question-option"
            >
              <span className="question-option-badge">
                {checklist
                  ? chosen(value) && <CheckIcon size={14} aria-hidden="true" />
                  : String.fromCharCode(65 + index)}
              </span>
              <span className="question-option-copy">
                <span className="question-option-label">{option.label}</span>
                {!row && option.description && !resolved && (
                  <span className="question-option-description">{option.description}</span>
                )}
              </span>
            </button>
          );
        })}
        {customValues.map((value, index) => (
          <p key={index} className="question-custom-answer">
            {value}
          </p>
        ))}
        {pending &&
          q.allowCustomAnswer &&
          (showCustom ? (
            <form
              onSubmit={(event) => {
                event.preventDefault();
                submitCurrent();
              }}
              className="question-custom-form"
            >
              {q.initialAnswer !== undefined ? <textarea {...customField} rows={4} /> : <input {...customField} />}
              {!showFooter && (
                <Pill type="submit" disabled={currentAnswer === null || response.disabled}>
                  {t("card.q.send")}
                </Pill>
              )}
            </form>
          ) : (
            <button
              type="button"
              disabled={response.disabled}
              onClick={revealCustom}
              className="question-custom-trigger"
            >
              {t("card.q.else")}
            </button>
          ))}
      </div>
      {row && pending && notes && <p className="question-option-notes">{notes}</p>}
      {picked.length > 0 && (
        <ul className="question-picked" aria-label={t("card.q.picked")}>
          {picked.map((label, index) => (
            <li key={index}>{label}</li>
          ))}
        </ul>
      )}
      {showFooter && (
        <div className="question-card-footer">
          {multiple && (
            <div
              role="status"
              className="question-progress"
              aria-label={t("card.q.progressLabel", { at: activeStep + 1, total: questions.length })}
            >
              <span className="question-step-label">
                {t("card.q.progress", { at: activeStep + 1, total: questions.length })}
              </span>
              {questions.map((question, index) => (
                <span
                  key={question.id}
                  aria-hidden="true"
                  className="question-progress-dot"
                  data-active={index === activeStep}
                />
              ))}
            </div>
          )}
          <div className="question-navigation-actions">
            {pending && activeStep > 0 && (
              <Pill
                variant="soft"
                className="question-navigation"
                disabled={response.disabled}
                onClick={() => draft.back({ question: q, previousQuestion: questions[step - 1] })}
              >
                {t("needs.back")}
              </Pill>
            )}
            {pending && (
              <Pill
                className="question-navigation"
                disabled={response.disabled || currentAnswer === null}
                onClick={submitCurrent}
              >
                {last ? t("card.q.done") : t("card.q.next")}
              </Pill>
            )}
            {resolved && (
              <>
                <Pill
                  variant="soft"
                  className="question-navigation"
                  disabled={activeStep === 0}
                  onClick={() => setReviewStep(activeStep - 1)}
                >
                  {t("needs.back")}
                </Pill>
                <Pill className="question-navigation" disabled={last} onClick={() => setReviewStep(activeStep + 1)}>
                  {t("card.q.next")}
                </Pill>
              </>
            )}
          </div>
        </div>
      )}
      <ResponseFeedback pending={pending} state={response.state} />
    </section>
  );
}

// ---------- secret ----------
type SecretProps = { entry: Extract<Entry, { kind: "secret" }>; threadId: string };
export function SecretCard(props: SecretProps) {
  return <SecretRequestCard key={`${props.threadId}:${props.entry.item.id}`} {...props} />;
}

function SecretRequestCard({ entry, threadId }: SecretProps) {
  const { item } = entry;
  const { multiple, inputs } = secretInputs(item);
  // Inputs stay uncontrolled so typed values never sit in React state. Each ref callback is
  // stable while typing and clears its detached node before effects run when another client
  // resolves the request or the card unmounts.
  const privateInputs = useRef(new Map<string, HTMLInputElement>());
  const attachers = useRef(new Map<string, (element: HTMLInputElement | null) => void>());
  const attachPrivateInput = (key: string) => {
    let attach = attachers.current.get(key);
    if (!attach) {
      attach = (element) => {
        const previous = privateInputs.current.get(key);
        if (previous && previous !== element) previous.value = "";
        if (element) privateInputs.current.set(key, element);
        else privateInputs.current.delete(key);
      };
      attachers.current.set(key, attach);
    }
    return attach;
  };
  const [filled, setFilled] = useState<ReadonlySet<string>>(new Set());
  const [shown, setShown] = useState<ReadonlySet<string>>(new Set());
  const status = secretStatus(item);
  const pending = status === "pending";
  const response = useRequestResponse(pending);
  // Clear private input as soon as the authoritative card closes, including
  // cancellation by another client while a save is still in flight.
  const clearPrivateInput = () => {
    for (const element of privateInputs.current.values()) element.value = "";
    setFilled(new Set());
    setShown(new Set());
  };
  useEffect(() => {
    if (!pending) clearPrivateInput();
  }, [pending]);
  const save = (answer: string | Record<string, string> | null) =>
    response.send(() => answerSecret(threadId, item.id, answer), clearPrivateInput);
  const submit = () => {
    if (!multiple) {
      const secret = privateInputs.current.get("")?.value;
      if (secret) void save(secret);
      return;
    }
    const values = Object.fromEntries(
      inputs.map((input) => [input.key, privateInputs.current.get(input.key)?.value.trim() ?? ""]),
    );
    if (Object.values(values).every(Boolean)) void save(values);
  };
  const canSave = inputs.every((input) => filled.has(input.key));
  const toggle = (set: ReadonlySet<string>, key: string, on: boolean) => {
    const next = new Set(set);
    if (on) next.add(key);
    else next.delete(key);
    return next;
  };
  const link = pending ? secretLink(item) : null;
  const statusLabel =
    status === "saved"
      ? t("card.s.saved")
      : status === "declined"
        ? t("needs.declined")
        : status === "cancelled"
          ? t("card.status.cancelled")
          : status === "expired"
            ? t("card.status.expired")
            : pending
              ? t("card.status.waiting")
              : t("card.status.unavailable");
  const field = (input: SecretInput) => {
    const visible = !input.secret || shown.has(input.key);
    return (
      <div key={input.key} className="flex min-w-0 flex-1 items-center gap-2">
        {input.secret && <LockIcon size={14} className="shrink-0 text-muted" />}
        <input
          ref={attachPrivateInput(input.key)}
          type={visible ? "text" : "password"}
          autoComplete="off"
          spellCheck={false}
          disabled={response.disabled}
          onChange={(e) => {
            const has = multiple ? e.target.value.trim().length > 0 : e.target.value.length > 0;
            setFilled((set) => toggle(set, input.key, has));
          }}
          placeholder={input.placeholder}
          aria-label={input.label}
          className="min-w-0 flex-1 bg-transparent text-[14px] outline-none placeholder:text-faint"
        />
        {input.secret && (
          <button
            type="button"
            disabled={response.disabled}
            onClick={() => setShown((set) => toggle(set, input.key, !visible))}
            aria-label={t(visible ? "card.s.hide" : "card.s.show", { label: input.label })}
            className="-m-1.5 shrink-0 p-1.5 text-muted hover:text-fg disabled:opacity-40"
          >
            {visible ? <EyeOffIcon size={14} /> : <EyeIcon size={14} />}
          </button>
        )}
      </div>
    );
  };
  return (
    <CardShell>
      <CardHeader icon={<KeyRoundIcon size={14} />} title={item.label || t("card.s.secret")} status={statusLabel} />
      <div className="rounded-[13px] bg-card-inner px-3 py-2.5">
        {item.reason && <div className="mb-2 text-[13px] text-muted">{item.reason}</div>}
        {link && (
          <div className="mb-2.5 flex min-w-0 flex-col items-start gap-1">
            <a
              href={link.href}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex h-8 max-w-full items-center gap-1.5 rounded-full bg-pill-soft px-3.5 text-[13px] font-medium text-fg hover:bg-active"
            >
              <span className="truncate">{t("card.s.open", { host: link.host })}</span>
              <ExternalLinkIcon size={13} className="shrink-0" />
            </a>
            {/* A link found in the reason is already shown there. */}
            {typeof item.url === "string" && (
              <div className="font-mono text-[11.5px] break-all text-faint">{link.href}</div>
            )}
          </div>
        )}
        {pending ? (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              submit();
            }}
            className={multiple ? "flex flex-col gap-2" : "flex items-center gap-2"}
          >
            {multiple
              ? inputs.map((input) => (
                  <div key={input.key} className="flex min-w-0 flex-col gap-1">
                    <span aria-hidden="true" className="text-[12.5px] text-muted">
                      {input.label}
                    </span>
                    <div className="flex min-w-0 items-center gap-2 rounded-[10px] bg-card px-2.5 py-1.5">
                      {field(input)}
                    </div>
                  </div>
                ))
              : field(inputs[0])}
            <Pill type="submit" className={multiple ? "self-end" : undefined} disabled={!canSave || response.disabled}>
              {t("card.s.save")}
            </Pill>
          </form>
        ) : (
          <div className="flex items-center gap-2 text-[13px] text-muted">
            {status === "saved" ? (
              <>
                <CheckIcon size={14} /> {t("card.s.savedPrivate")}
              </>
            ) : (
              t("card.s.none")
            )}
          </div>
        )}
      </div>
      <div className="px-2.5 pt-1.5 pb-0.5 text-[11.5px] text-faint">
        {t("card.s.stored")}
        {pending && (
          <button
            disabled={response.disabled}
            onClick={() => save(null)}
            className="ml-2 underline hover:text-fg disabled:opacity-40"
          >
            {t("approval.decline")}
          </button>
        )}
      </div>
      <ResponseFeedback pending={pending} state={response.state} />
    </CardShell>
  );
}

// ---------- subagent ----------
// i18n-todo:start (subagent, file, image, error and page cards, not yet translated)
export const SubagentCard = memo(
  function SubagentCard({
    entry,
    bot,
    threadId,
  }: {
    entry: Extract<Entry, { kind: "subagent" }>;
    bot: Bot;
    threadId: string;
  }) {
    return (
      <div className="subagent-card fade-up w-full max-w-[560px]">
        <SubagentRow bot={bot} parentThreadId={threadId} item={entry.item} />
      </div>
    );
  },
  (previous, next) =>
    previous.entry.item === next.entry.item &&
    previous.threadId === next.threadId &&
    sameTaskBot(previous.bot, next.bot),
);

// ---------- file ----------
export function FileCard({
  entry,
  bot,
  onOpen,
}: {
  entry: Extract<Entry, { kind: "file" }>;
  bot: Bot;
  onOpen: (path: string) => void;
}) {
  const name = entry.path.split("/").pop() ?? entry.path;
  return (
    <button
      onClick={() => onOpen(entry.path)}
      className="fade-up my-1 flex w-full max-w-[360px] items-center gap-3 rounded-2xl bg-card px-3 py-2.5 text-left hover:bg-active"
    >
      <span className="grid size-9 place-items-center rounded-xl bg-card-inner text-muted">
        <FileTextIcon size={16} />
      </span>
      <span className="min-w-0">
        <span className="block truncate text-[14px]">{name}</span>
        <span className="block truncate text-[12px] text-muted">{bot.name}'s Library</span>
      </span>
    </button>
  );
}

// ---------- tool screenshot ----------
export function ToolImage({
  entry,
  threadId,
  botName,
}: {
  entry: Extract<Entry, { kind: "image" }>;
  threadId: string;
  botName: string;
}) {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    assetSource(
      () => assetUrl({ _tag: "tool-output-image", threadId, itemId: entry.item.id, index: entry.index }),
      assetKey({ _tag: "tool-output-image", threadId, itemId: entry.item.id, index: entry.index }),
      { owner: `view:${threadId}` },
    )
      .then(setUrl)
      .catch(() => setUrl(null));
  }, [threadId, entry.item.id, entry.index]);
  if (!url) return null;
  // Signed on every open: the URL behind the thumbnail may have expired, or be this device's copy.
  const openOriginal = () => {
    const tab = window.open("", "_blank");
    assetUrl({ _tag: "tool-output-image", threadId, itemId: entry.item.id, index: entry.index })
      .then((signed) => {
        if (!signed.startsWith("/t3/")) throw new Error("Invalid asset response");
        if (tab) {
          tab.opener = null;
          tab.location.href = signed;
        }
      })
      .catch(() => tab?.close());
  };
  return (
    <CardShell className="max-w-[420px]">
      <CardHeader icon={<MonitorIcon size={14} />} title="Computer" status="Done" />
      {/* The picture may be this device's copy; the original opens from a URL signed now. */}
      <button
        type="button"
        aria-label={`Open ${botName}'s screen`}
        className="block w-full cursor-pointer overflow-hidden rounded-[13px] bg-card-inner p-0"
        onClick={openOriginal}
        onAuxClick={(event) => {
          if (event.button === 1) openOriginal();
        }}
      >
        <img src={url} alt={`${botName}'s screen`} className="w-full" />
      </button>
    </CardShell>
  );
}

export function ErrorLine({ message }: { message: string }) {
  return (
    <div className="fade-up my-1 max-w-[560px] rounded-2xl border border-danger/30 bg-danger/10 px-3.5 py-2.5 text-[13px] text-danger">
      {message}
    </div>
  );
}

export function useBotsByThread() {
  const bots = useApp((s) => s.bots);
  const historical = useApp((s) => s.historicalBots);
  return useMemo(
    () =>
      new Map(
        [...Object.values(historical), ...Object.values(bots)].flatMap((b) =>
          b.mainThreadId ? [[b.mainThreadId, b]] : [],
        ),
      ),
    [bots, historical],
  );
}

// ---------- page (html_render) ----------
// Chat shows a cropped, noninteractive preview. Opening the card creates the interactive Page.
// Both views receive the app's theme, font, and chart palette inside the sandbox.

const PAGE_THEME = (dark: boolean) => {
  const t = dark
    ? {
        fg: "#f5f5f5",
        muted: "rgba(245,245,245,.62)",
        subtle: "rgba(245,245,245,.06)",
        line: "rgba(245,245,245,.09)",
        input: "rgba(245,245,245,.13)",
      }
    : {
        fg: "#1c1c1c",
        muted: "rgba(28,28,28,.62)",
        subtle: "rgba(28,28,28,.05)",
        line: "rgba(28,28,28,.09)",
        input: "rgba(28,28,28,.16)",
      };
  return `:root{color-scheme:${dark ? "dark" : "light"};--background:transparent;--foreground:${t.fg};--muted:${t.subtle};--muted-foreground:${t.muted};--card:${t.subtle};--card-foreground:${t.fg};--popover:${dark ? "#1f1f1f" : "#fff"};--popover-foreground:${t.fg};--secondary:${t.subtle};--secondary-foreground:${t.fg};--border:${t.line};--input:${t.input};--ring:#3f7ff0;--primary:${dark ? "#f5f5f5" : "#1c1c1c"};--primary-foreground:${dark ? "#121212" : "#fff"};--accent:#3f7ff0;--accent-foreground:#fff;--accent-surface:${t.subtle};--accent-surface-foreground:${t.fg};--destructive:#e5484d;--destructive-foreground:#e5484d;--destructive-surface:rgba(229,72,77,.12);--warning:#f0a83a;--warning-foreground:#f0a83a;--warning-surface:rgba(240,168,58,.12);--success:#4fb661;--success-foreground:#4fb661;--info:#3f7ff0;--info-foreground:#3f7ff0;--code-background:${t.subtle};--code-foreground:${t.fg};--chart-1:#3f7ff0;--chart-2:#5bb5a2;--chart-3:#f0a83a;--chart-4:#8a5cf5;--chart-5:#e2509c;--chart-6:#4fb661;--radius:0.75rem;--font-sans:-apple-system,BlinkMacSystemFont,"Segoe UI",system-ui,sans-serif;--font-mono:ui-monospace,SFMono-Regular,Menlo,monospace}html,body{background:transparent!important}body{margin:0;font-family:var(--font-sans);-webkit-font-smoothing:antialiased}`;
};

const RESIZE_SCRIPT = `<script>(()=>{const post=()=>parent.postMessage({botPageHeight:Math.ceil(document.documentElement.scrollHeight)},"*");new ResizeObserver(post).observe(document.documentElement);addEventListener("load",post);post();})()</script>`;

function themedPage(html: string, dark: boolean) {
  const style = `<style id="t3-theme">${PAGE_THEME(dark)}</style>`;
  let out = /<style id="t3-theme">[\s\S]*?<\/style>/.test(html)
    ? html.replace(/<style id="t3-theme">[\s\S]*?<\/style>/, style)
    : /<head[^>]*>/i.test(html)
      ? html.replace(/<head[^>]*>/i, (m) => m + style)
      : /<html[^>]*>/i.test(html)
        ? html.replace(/<html[^>]*>/i, (m) => `${m}<head>${style}</head>`)
        : style + html;
  out = out.includes("</body>") ? out.replace("</body>", RESIZE_SCRIPT + "</body>") : out + RESIZE_SCRIPT;
  return out;
}

type PageEntry = Extract<Entry, { kind: "page" }>;
type PageLoad = { kind: "loading" } | { kind: "ready"; html: string; url: string } | { kind: "error" };
const pageHeight = (height: number) =>
  Number.isFinite(height) && height > 0 ? Math.min(Math.max(height, 240), 1400) : 480;
const pageIsDark = () => typeof document !== "undefined" && document.documentElement.classList.contains("dark");
function subscribePageTheme(changed: () => void) {
  const observer = new window.MutationObserver(changed);
  observer.observe(document.documentElement, { attributes: true, attributeFilter: ["class"] });
  return () => observer.disconnect();
}

export function PageCard({
  entry,
  threadId,
  onAsk,
}: {
  entry: PageEntry;
  threadId?: string;
  onAsk?: (text: string) => Promise<void>;
}) {
  return <PagePreview entry={entry} threadId={threadId} onAsk={onAsk} />;
}

function PagePreview({
  entry,
  threadId,
  onAsk,
}: {
  entry: PageEntry;
  threadId?: string;
  onAsk?: (text: string) => Promise<void>;
}) {
  const [load, setLoad] = useState<PageLoad>({ kind: "loading" });
  const [attempt, setAttempt] = useState(0);
  const [updateError, setUpdateError] = useState(false);
  const [updated, setUpdated] = useState(false);
  const [viewerLoad, setViewerLoad] = useState<{ html: string; url: string } | null>(null);
  const [pending, setPending] = useState<{ html: string; url: string } | null>(null);
  const current = useRef<{ html: string; url: string } | null>(null);
  const isOpen = useRef(false);
  const [height, setHeight] = useState(() => pageHeight(entry.height));
  const [full, setFull] = useState(false);
  const viewport = useVisualViewport(full);
  const frame = useRef<HTMLIFrameElement>(null);
  const opener = useRef<HTMLButtonElement>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const close = useRef<HTMLButtonElement>(null);
  const dark = useSyncExternalStore(subscribePageTheme, pageIsDark, () => false);
  const title = entry.title.trim() || "Untitled page";
  const doc = load.kind === "ready" ? themedPage(load.html, dark) : null;

  useEffect(() => {
    const controller = new AbortController();
    setUpdateError(false);
    if (!current.current) setLoad({ kind: "loading" });
    const read = async () => {
      try {
        const url = await assetUrl({ _tag: "attachment", attachmentId: entry.attachmentId, disposition: "inline" });
        if (controller.signal.aborted) return;
        const response = await fetch(url, { signal: controller.signal });
        if (!response.ok) throw new Error("Page unavailable");
        const html = await response.text();
        if (!controller.signal.aborted) {
          const next = { html, url };
          const hadPage = !!current.current;
          current.current = next;
          setLoad({ kind: "ready", ...next });
          if (hadPage) {
            setUpdated(true);
            // The parent can't see input inside the sandboxed frame, so an open viewer always asks before reloading.
            if (isOpen.current) setPending(next);
          }
        }
      } catch {
        if (!controller.signal.aborted) {
          if (current.current) setUpdateError(true);
          else setLoad({ kind: "error" });
        }
      }
    };
    void read();
    return () => controller.abort();
  }, [entry.attachmentId, attempt]);

  useEffect(() => {
    if (!updated) return;
    const timer = window.setTimeout(() => setUpdated(false), 3000);
    return () => window.clearTimeout(timer);
  }, [updated, entry.attachmentId]);

  useEffect(() => {
    const onMessage = (event: MessageEvent<unknown>) => {
      const data = event.data;
      if (
        event.source !== frame.current?.contentWindow ||
        !data ||
        typeof data !== "object" ||
        !("botPageHeight" in data) ||
        typeof data.botPageHeight !== "number"
      )
        return;
      if (Number.isFinite(data.botPageHeight) && data.botPageHeight > 0) setHeight(pageHeight(data.botPageHeight));
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, []);

  useEffect(() => {
    if (!full || !dialog.current) return;
    const panel = dialog.current;
    const overflow = document.body.style.overflow;
    panel.showModal();
    close.current?.focus({ preventScroll: true });
    document.body.style.overflow = "hidden";
    return () => {
      panel.close();
      document.body.style.overflow = overflow;
      opener.current?.focus({ preventScroll: true });
    };
  }, [full]);

  return (
    <div className="page-card fade-up">
      {doc ? (
        <>
          <div className="page-card-preview">
            <iframe ref={frame} srcDoc={doc} title={title} sandbox="allow-scripts" style={{ height }} />
          </div>
          <button
            ref={opener}
            type="button"
            onClick={() => {
              isOpen.current = true;
              setPending(null);
              setViewerLoad(current.current);
              setFull(true);
            }}
            className="page-card-expand"
            aria-label={`Open page, ${title}`}
            title="Open full screen"
          >
            <Maximize2Icon size={16} aria-hidden="true" />
          </button>
        </>
      ) : (
        <div className="page-card-placeholder">
          {load.kind === "error" ? (
            <div role="alert">
              <p>Couldn't load this page.</p>
              <button type="button" onClick={() => setAttempt((value) => value + 1)}>
                Retry
              </button>
            </div>
          ) : (
            <span role="status" aria-label="Loading page">
              <Spinner />
            </span>
          )}
        </div>
      )}
      <span role="status" className="page-card-update">
        {updated ? "Updated" : null}
      </span>
      {updateError && (
        <div role="alert" className="page-card-update-error">
          Couldn't update this page. <button onClick={() => setAttempt((value) => value + 1)}>Retry</button>
        </div>
      )}
      {full && viewerLoad && (
        <dialog
          ref={dialog}
          className="page-viewer"
          style={viewport ? { height: viewport.height, top: viewport.top, bottom: "auto" } : undefined}
          aria-label={title}
          onCancel={(event) => {
            event.preventDefault();
            isOpen.current = false;
            setFull(false);
          }}
          onClose={() => {
            isOpen.current = false;
            setFull(false);
          }}
        >
          <div className="page-viewer-header">
            <button
              ref={close}
              type="button"
              onClick={() => {
                isOpen.current = false;
                setFull(false);
              }}
              className="page-viewer-action"
              aria-label="Close page"
            >
              <XIcon size={22} />
            </button>
            <span className="page-viewer-title">{title}</span>
            <a
              href={viewerLoad.url}
              target="_blank"
              rel="noreferrer"
              className="page-viewer-action"
              aria-label="Open in new tab"
            >
              <ExternalLinkIcon size={20} />
            </a>
          </div>
          <div className="page-viewer-update" role="status">
            {pending && (
              <>
                Update available ·{" "}
                <button
                  type="button"
                  onClick={() => {
                    setViewerLoad(pending);
                    setPending(null);
                  }}
                >
                  Reload
                </button>{" "}
                <span>Reloading resets interactive state.</span>
              </>
            )}
          </div>
          <div className="page-viewer-content">
            <iframe srcDoc={themedPage(viewerLoad.html, dark)} title={title} sandbox="allow-scripts allow-popups" />
          </div>
          {onAsk && threadId && (
            <ResourceComposer
              title={title}
              draftKey={JSON.stringify([threadId, entry.artifactPath ?? entry.attachmentId])}
              onAsk={onAsk}
            />
          )}
        </dialog>
      )}
    </div>
  );
}
// i18n-todo:end
