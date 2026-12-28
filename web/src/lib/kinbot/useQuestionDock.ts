// The state behind the question that rises from behind the composer (issue #227): which question shows, whether it is open
// or waiting behind a one-line offer, the keys, and the answer going out through the same draft and commands the question
// card of Needs you and Home use. The rules themselves are in questionDock.ts. What the composer's text is (a message, or the
// answer) is decided only in composerField.ts: nothing here writes the field except through `move`. QuestionDock.tsx only draws.
import { focusNow, setFocusView } from "./focusView";
import { useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type CSSProperties } from "react";
import { t } from "../i18n.ts";
import { botOfProject } from "./access";
import { botTokens } from "./botTokens";
import { getRecord, setRecord, subscribeRecords, turn, type FieldEvent, type FieldStep } from "./composerField";
import { hasOpenOverlay } from "./overlayExit";
import { questionDraft } from "../questionDrafts";
import { customQuestionAnswer, requestStatus, type Question, type QuestionAnswers } from "../runtimeRequests";
import { answerQuestion, dismissQuestion, useApp, type Attachment } from "../../store";
import type { Bot } from "../types";
import {
  digitChoice,
  dockMode,
  draftQuote,
  enterAction,
  isFolded,
  markAnsweredElsewhere,
  markAnsweredHere,
  forgetAnsweredHere,
  pendingQuestions,
  pendingSignature,
  QUESTION_ARM_MS,
  registerDocked,
  setFolded,
  settled,
  subscribeFolded,
  TYPING_GRACE_MS,
  wasAnsweredHere,
  type DockMode,
  type KeyTarget,
  type OpenQuestion,
} from "./questionDock";

/** The composer a dock sits on, whichever it is (a bot's chat or a room): its text, its files and its field. */
export type DockComposer = {
  text: string;
  setText: (text: string) => void;
  /** The files ready to go with the next message, and whether one is still going up. */
  files: Attachment[];
  uploading: boolean;
  removeFile: (id: string) => void;
  /** A message is on its way besides the text: a file, a quote, a conversation's chip, "start fresh". A question waits for it. */
  engaged: boolean;
  /** Whatever is open, the text in the field is a message: a command, or words with a quote, a chip or "start fresh" on them. */
  message: boolean;
  /** The text field, to move the caret to it (never called on a phone: that would open the keyboard). */
  field: { current: HTMLTextAreaElement | null };
};

type Response = "idle" | "submitting" | "submitted" | "error";

export type DockCard = {
  /** A new key means a new card: the old one goes back behind the composer and the new one rises. */
  key: string;
  threadId: string;
  requestId: string;
  bot: Bot | undefined;
  /** Whom the card names above the title (a room's bot, a helper), if anyone. */
  caption: string | null;
  question: Question;
  step: number;
  total: number;
  more: number;
  multi: boolean;
  /** The values chosen (a box ticked, the row being sent). */
  chosen: string[];
  textAnswers: boolean;
  hasText: boolean;
  response: Response;
  /** There is an answer to send again after a failure. */
  retryable: boolean;
  offline: boolean;
  dismissable: boolean;
  takeOver: boolean;
};

/** Each one names the card (or the offer) it was drawn on: one that is not on screen any more, or is leaving, does nothing. */
export type DockActions = {
  choose: (key: string, value: string) => void;
  collapse: (key: string) => void;
  expand: (key: string) => void;
  see: (key: string) => void;
  dismiss: (key: string) => void;
  retry: (key: string) => void;
};

export type QuestionDockApi = {
  mode: DockMode | null;
  expanded: boolean;
  card: DockCard | null;
  /** The one line that offers the question to someone who is typing a message. */
  offer: { key: string; bot: Bot | undefined; name: string; threadId: string } | null;
  actions: DockActions;
  /** The card (or the offer) is on screen now: its first half second starts. */
  shown: (key: string) => void;
  /** The composer's own words while the question is up (null: its usual ones). */
  placeholder: string | null;
  /** The text in the field is an answer now, not a message. */
  answering: boolean;
  /** The asking bot's colours, for the composer's own buttons while the text is an answer. */
  tint: CSSProperties | undefined;
  /** Stop is not on the question (it is an offer, or folded; a phone's card never has it): the composer shows its own. */
  stopOutside: boolean;
  /** The words under the options and on the composer's hint line. */
  hint: string | null;
  /** What the composer's main button does: "Answer" for a box list, Next, nothing else. */
  primary: { label: string; disabled: boolean; onClick: () => void } | null;
  backButton: { label: string; disabled: boolean; onClick: () => void } | null;
  /** The draft set aside, quoted, and what becomes of the files. */
  notes: { draft: string | null; files: string | null };
  /** A key went into the composer: a question that arrives in the next moment waits behind the offer. Call it from the field's onChange. */
  typed: () => void;
  /** Enter in the composer: true when the question took it (it answered, or held it), false when it is a message. */
  submit: () => boolean;
  /** The files in the composer go with the answer. */
  filesGo: boolean;
  /** Send can't do anything now: a question is up, and there is no answer to send yet. */
  held: boolean;
  /** Esc in the composer: true when the question took it (it folds the question, and never stops the run). */
  escape: (event: { key: string; preventDefault: () => void }) => boolean;
  sending: boolean;
};

const IDLE = {
  subscribe: () => () => {},
  getSnapshot: () => ({
    step: 0,
    answers: {} as QuestionAnswers,
    custom: "",
    showCustom: false,
    response: "idle" as Response,
  }),
};
const idleSnapshot = IDLE.getSnapshot();
IDLE.getSnapshot = () => idleSnapshot;

/** The questions waiting now in these threads, read from the store when the signature of them changed. */
const waitingNow = (ids: readonly string[]) => pendingQuestions(ids, useApp.getState().threadData);
const optionValue = (option: Question["options"][number]) => option.value ?? option.label;

const TAKE_OVER = /take over|sign in|log ?in|2fa|captcha|verify/i;

function askerOf(state: ReturnType<typeof useApp.getState>, threadId: string): Bot | undefined {
  return (
    botOfProject(state.bots, state.threads[threadId]?.projectId) ??
    Object.values(state.bots).find((bot) => bot.mainThreadId === threadId)
  );
}

export function useQuestionDock({
  scope,
  threadIds,
  composer,
  offline,
  dictating,
  mobile = false,
  roomName,
}: {
  scope: string;
  threadIds: readonly string[];
  composer: DockComposer;
  offline: boolean;
  dictating: boolean;
  /** One line of input: the hint in it is short. */
  mobile?: boolean;
  roomName?: string;
}): QuestionDockApi {
  const idsKey = threadIds.join("|");
  const ids = useMemo(() => (idsKey ? idsKey.split("|") : []), [idsKey]);
  const signature = useApp((state) => pendingSignature(ids, state.threadData));
  const supported = useApp((state) => state.runtimeFeatures.questionAttachments === true);
  // oxlint-disable-next-line react-hooks/exhaustive-deps, react/memo-dependencies -- the signature names exactly what in the data matters here
  const queue = useMemo<OpenQuestion[]>(() => waitingNow(ids), [ids, signature]);
  useEffect(() => registerDocked(ids), [ids]);

  // Who owns the field (composerField.ts): the record belongs to the scope, a chat or a room, and is kept on disk.
  const record = useSyncExternalStore(
    subscribeRecords,
    () => getRecord(scope),
    () => null,
  );
  // The oldest first, unless the person already started on the one that is open: it is never changed under their finger.
  const open = record && queue.find((waiting) => waiting.requestId === record.requestId);
  const openDraft = open ? questionDraft(open, open.questions) : null;
  const started = useSyncExternalStore(
    openDraft?.subscribe ?? IDLE.subscribe,
    () => openDraft?.touched ?? false,
    () => false,
  );
  const current = open && started ? open : queue[0];
  const draft = useMemo(
    () =>
      // oxlint-disable-next-line react/memo-dependencies, react-hooks/exhaustive-deps -- a draft belongs to its request
      current
        ? questionDraft(
            { threadId: current.threadId, itemId: current.itemId, requestId: current.requestId },
            current.questions,
          )
        : null,
    // oxlint-disable-next-line react-hooks/exhaustive-deps, react/memo-dependencies -- a draft belongs to its request, not to the objects that describe it
    [current?.threadId, current?.itemId, current?.requestId],
  );
  const store = draft ?? IDLE;
  const snap = useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot);
  const folded = useSyncExternalStore(
    subscribeFolded,
    () => (current ? isFolded(current.requestId) : false),
    () => false,
  );

  const step = current ? Math.min(snap.step, current.questions.length - 1) : 0;
  const question = current?.questions[step];
  const total = current?.questions.length ?? 0;
  const textAnswers = !!question?.allowCustomAnswer;
  const opened = !!current && record?.requestId === current.requestId;
  // The words in the field are the answer: the field is this step's, and they are not a command or a quoted message.
  const answering = opened && textAnswers && record?.owner !== "message" && !composer.message;
  const hasText = answering && record?.owner === "answer" && composer.text.trim().length > 0;

  // A key typed in the composer: a question that arrives in the next moment waits instead of taking the sentence.
  const [quiet, setQuiet] = useState(true);
  const quietTimer = useRef<number | undefined>(undefined);
  const typed = () => {
    setQuiet(false);
    window.clearTimeout(quietTimer.current);
    quietTimer.current = window.setTimeout(() => setQuiet(true), TYPING_GRACE_MS);
  };
  useEffect(() => () => window.clearTimeout(quietTimer.current), []);
  const writing = composer.text.trim().length > 0 || composer.engaged || dictating;
  const mode: DockMode | null = !current ? null : dockMode({ opened, writing, quiet });

  // ---- The field: every change of who owns it is one event of composerField.ts ----
  const at: FieldStep | null =
    current && question
      ? {
          threadId: current.threadId,
          requestId: current.requestId,
          step,
          takesText: textAnswers,
          answer: snap.custom,
          given: question.initialAnswer ?? "",
        }
      : null;
  const holdUntil = useRef(0);
  const move = (event: FieldEvent) => {
    const before = { record: getRecord(scope), text: composer.text };
    const next = turn(before, event);
    // Only a change is written: another tab on the same chat may be keeping its own words.
    if (next.text !== before.text) composer.setText(next.text);
    if (next.record !== before.record) setRecord(scope, next.record);
    // An answer that became a message because the question ended: the Enter meant for the question must not send it.
    if (event.type === "over" && before.record && before.record.owner !== "message")
      holdUntil.current = performance.now() + QUESTION_ARM_MS;
  };
  // "It is not waiting any more" is only believed of a thread that is loaded and live (or that left the room).
  const recordGone = useApp(
    (state) =>
      !!record &&
      !queue.some((waiting) => waiting.requestId === record.requestId) &&
      (!ids.includes(record.threadId) || settled(record.threadId, state.threadData)),
  );
  const response = snap.response;
  useLayoutEffect(() => {
    const now = getRecord(scope);
    if (now && now.requestId !== current?.requestId) {
      const waits = queue.some((waiting) => waiting.requestId === now.requestId);
      // oxlint-disable-next-line react/exhaustive-effect-dependencies -- as the dependency list below says
      if (waits || recordGone) move({ type: "over", next: dictating ? null : at });
      return;
    }
    if (!at || mode !== "open") return;
    if (!now) move({ type: "open", at });
    else if (now.step !== at.step)
      move({ type: "step", at, restarted: at.step === 0 && !!draft && !draft.touched && now.step > 0 });
    else if (now.owner === "sent" && (response === "error" || response === "idle")) move({ type: "failed", at });
    // oxlint-disable-next-line react/exhaustive-effect-dependencies, react-hooks/exhaustive-deps -- reads the composer's text at the moment the question changes, and writes only then
  }, [scope, record, recordGone, queue, current?.requestId, step, mode, response]);

  // A question that stopped waiting without this screen answering it was answered somewhere else.
  const seen = useRef<Map<string, string>>(new Map());
  useEffect(() => {
    const now = new Map(queue.map((waiting) => [waiting.requestId, waiting.threadId]));
    const data = useApp.getState().threadData;
    for (const [id, threadId] of seen.current) {
      if (now.has(id) || wasAnsweredHere(id)) continue;
      if (!ids.includes(threadId)) continue;
      if (!settled(threadId, data)) {
        now.set(id, threadId); // ask again when the thread is live
        continue;
      }
      const { items, requests } = data[threadId];
      const gone = Object.values(items).find((item) => item.type === "user_input_request" && item.requestId === id);
      if (gone && requestStatus(gone, requests[id]) === "resolved") markAnsweredElsewhere(id);
    }
    seen.current = now;
  }, [queue, ids]);

  // The answer typed in the field is what the question's draft keeps (and a typed answer clears the boxes).
  const typedAnswer = composer.message ? "" : composer.text;
  useEffect(() => {
    const now = getRecord(scope);
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- as the dependency list below says
    if (!draft || !question || !answering || now?.owner !== "answer" || now.step !== step) return;
    if (snap.custom !== typedAnswer) draft.setCustom({ custom: typedAnswer, question });
    // oxlint-disable-next-line react/exhaustive-effect-dependencies, react-hooks/exhaustive-deps -- follows the text and who owns it
  }, [typedAnswer, answering, record, step, draft]);

  const expanded = mode === "open" && !!current && !folded;
  const liveKey =
    !current || !mode ? "" : mode === "open" ? `${current.requestId}:${step}` : `offer:${current.requestId}`;
  // The half second starts when the card is on screen (the one before it takes a moment to leave), not when it is due.
  const onScreen = useRef({ key: "", armedAt: 0 });
  const shown = (key: string) => {
    if (onScreen.current.key !== key) onScreen.current = { key, armedAt: performance.now() + QUESTION_ARM_MS };
  };
  const armed = () => onScreen.current.key === liveKey && performance.now() >= onScreen.current.armedAt;

  const busy = response === "submitting" || response === "submitted" || offline;
  const asker = useApp((state) => (current ? askerOf(state, current.threadId) : undefined));
  const caption = useApp((state): string | null => {
    if (!current) return null;
    const shell = state.threads[current.threadId];
    const parent = shell?.lineage?.parentThreadId;
    if (parent && shell.lineage?.sideChat !== true) {
      const owner = askerOf(state, parent) ?? askerOf(state, current.threadId);
      const helper = shell.title?.trim();
      return helper && owner
        ? t("qd.helperOf", { helper, bot: owner.name })
        : owner
          ? t("qd.helper", { bot: owner.name })
          : null;
    }
    return null;
  });
  const askerName = asker?.name ?? "";
  // A room's bot or a helper is named in the hint too: the answer goes to it, not to the room or to its parent.
  const helper = useApp((state) => {
    const shell = current ? state.threads[current.threadId] : undefined;
    return shell?.lineage?.parentThreadId && shell.lineage.sideChat !== true ? (shell.title?.trim() ?? "") : "";
  });
  const recipient = helper || (roomName ? askerName : "");
  const inRoom = roomName && asker ? t("qd.inRoom", { bot: asker.name, room: roomName }) : null;

  // Files go with a written answer when T3 takes them: then one still going up holds the answer.
  const takesFiles = supported && textAnswers && !composer.message && step === total - 1;
  const uploading = takesFiles && composer.uploading;

  const canAct = () => !!draft && !!question && mode === "open" && draft.editable && !offline && !uploading && armed();
  const dispatch = (answers: QuestionAnswers) => {
    if (!draft || !current || !question) return;
    const questions = current.questions;
    if (step < questions.length - 1) {
      draft.advance({ fromStep: step, answers, question, nextQuestion: questions[step + 1] });
      return;
    }
    draft.setAnswers(answers);
    const files = takesFiles ? composer.files : [];
    const request = current.request?.id ?? current.requestId;
    markAnsweredHere(current.requestId);
    move({ type: "sending" });
    void draft
      .send(() =>
        answerQuestion(current.threadId, request, answers, files.length ? { [question.id]: files } : undefined),
      )
      .then((sent) => {
        if (!sent) return forgetAnsweredHere(current.requestId);
        for (const file of files) composer.removeFile(file.id);
      });
  };

  const answer = snap.answers[question?.id ?? ""];
  const selected: string[] = Array.isArray(answer) ? answer : typeof answer === "string" && !hasText ? [answer] : [];

  const choose = (picked: string) => {
    if (!canAct() || !question || hasText) return;
    const answers = { ...draft!.getSnapshot().answers };
    if (question.multiSelect) {
      const now = Array.isArray(answers[question.id]) ? (answers[question.id] as string[]) : [];
      answers[question.id] = now.includes(picked) ? now.filter((value) => value !== picked) : [...now, picked];
      draft!.selectAnswers(answers);
      return;
    }
    answers[question.id] = picked;
    draft!.selectAnswers(answers);
    dispatch(answers);
  };
  /** What would be sent now: the words in the field, or what is chosen (by "Answer", and by "Try again" too). */
  const ready = (): QuestionAnswers[string] | null => {
    if (!question) return null;
    if (hasText) return customQuestionAnswer(question, composer.text);
    if (question.multiSelect) return Array.isArray(answer) && answer.length ? answer : null;
    return typeof answer === "string" && answer ? answer : null;
  };
  const confirm = () => {
    const value = ready();
    if (value === null || !canAct() || !question) return;
    if (hasText) draft!.setCustom({ custom: composer.text, question });
    dispatch({ ...draft!.getSnapshot().answers, [question.id]: value });
  };
  const back = () => {
    if (!draft || !current || !question || step === 0 || !draft.editable || !armed()) return;
    if (hasText) draft.setCustom({ custom: composer.text, question });
    draft.back({ question, previousQuestion: current.questions[step - 1] });
  };

  // Keys: 1 to 9 choose from the empty composer or the card, with nothing else in the way.
  const digits = useRef<(event: KeyboardEvent) => void>(() => {});
  useEffect(() => {
    digits.current = (event) => {
      if (!current || !question || !expanded) return;
      const target = event.target instanceof Element ? event.target : null;
      const field = composer.field.current;
      const kind: KeyTarget =
        target && target === field
          ? "composer"
          : target?.closest("[data-question-dock]")
            ? "card"
            : !target || target === document.body || target === document.documentElement
              ? "page"
              : target.closest("input, textarea, select, [contenteditable]:not([contenteditable=false])")
                ? "editable"
                : "other";
      const menu = !!field?.closest(".composer-shell")?.querySelector('[aria-expanded="true"], [role="listbox"]');
      const index = digitChoice(
        {
          key: event.key,
          modifier: event.ctrlKey || event.metaKey || event.altKey || event.shiftKey,
          composing: event.isComposing,
          repeat: event.repeat,
          prevented: event.defaultPrevented,
          target: kind,
          composerEmpty: !field?.value,
          overlay: menu || hasOpenOverlay(),
        },
        {
          expanded,
          armed: armed(),
          busy: busy || !draft?.editable,
          locked: false,
          dictating,
          options: question.options.length,
          text: composer.text.trim().length > 0,
        },
      );
      if (index === null) return;
      event.preventDefault();
      choose(optionValue(question.options[index]));
    };
  });
  useEffect(() => {
    if (!expanded) return;
    const listener = (event: KeyboardEvent) => digits.current(event);
    document.addEventListener("keydown", listener);
    return () => document.removeEventListener("keydown", listener);
  }, [expanded]);

  const see = () => {
    if (!current || !at) return;
    setFolded(current.requestId, false);
    move({ type: "open", at });
    if (!window.matchMedia("(pointer: coarse), (max-width: 760px)").matches)
      composer.field.current?.focus({ preventScroll: true });
  };

  const submit = () => {
    if (performance.now() < holdUntil.current) return true;
    if (!current || !question) return false;
    const action = enterAction({
      open: mode === "open",
      textAnswers,
      armed: armed(),
      busy: busy || !draft?.editable,
      dictating,
      uploading,
      text: composer.text,
    });
    if (action === "answer") confirm();
    return action !== "message";
  };

  const multi = question?.multiSelect === true;
  const last = step === total - 1;
  const card: DockCard | null =
    current && question && mode === "open"
      ? {
          key: `${current.requestId}:${step}`,
          threadId: current.threadId,
          requestId: current.requestId,
          bot: asker,
          caption: caption ?? inRoom ?? null,
          question,
          step,
          total,
          more: queue.length - 1,
          multi,
          chosen: selected,
          textAnswers,
          hasText: hasText || (record?.owner === "sent" && !!record.sent.trim()),
          response,
          retryable: ready() !== null,
          offline,
          dismissable: current.request?.responseCapability?.type === "message",
          takeOver: !!asker && TAKE_OVER.test(`${question.header ?? ""} ${question.question}`),
        }
      : null;

  const primary =
    mode === "open" && !hasText && (multi || total > 1)
      ? {
          label: last ? t("qd.answer") : t("card.q.next"),
          disabled: busy || uploading || !selected.length,
          onClick: confirm,
        }
      : null;
  const options = question?.options.length ?? 0;
  const hint =
    mode !== "open" || !question
      ? null
      : response === "submitting" || response === "submitted"
        ? t("qd.sending")
        : hasText
          ? t("qd.hintEnter")
          : multi
            ? selected.length
              ? t("question.chosen", { count: selected.length })
              : t("qd.chooseSome")
            : options && expanded
              ? t("qd.hintPick", { count: Math.min(options, 9) })
              : null;

  return {
    mode,
    expanded,
    card,
    offer:
      current && mode === "offer"
        ? { key: `offer:${current.requestId}`, bot: asker, name: askerName, threadId: current.threadId }
        : null,
    actions: {
      choose: (key, value) => {
        if (key === liveKey) choose(value);
      },
      collapse: (key) => {
        if (key === liveKey && current) setFolded(current.requestId, true);
      },
      expand: (key) => {
        if (key === liveKey && current) setFolded(current.requestId, false);
      },
      see: (key) => {
        if (key === liveKey) see();
      },
      dismiss: (key) => {
        if (key !== liveKey || !current || !canAct()) return;
        markAnsweredHere(current.requestId);
        void draft!
          .send(() => dismissQuestion(current.threadId, current.request?.id ?? current.requestId), true)
          .then((sent) => {
            if (!sent) forgetAnsweredHere(current.requestId);
          });
      },
      retry: (key) => {
        if (key === liveKey) confirm();
      },
    },
    shown,
    placeholder:
      mode !== "open" || !question || !textAnswers
        ? null
        : mobile
          ? t(expanded && question.options.length ? "qd.placeholderPickShort" : "qd.placeholderTextShort")
          : !expanded
            ? t("qd.placeholderCollapsed", { name: askerName })
            : question.options.length
              ? recipient
                ? t("qd.placeholderPickTo", { name: recipient })
                : t("qd.placeholderPick")
              : t("qd.placeholderText"),
    answering: mode === "open" && answering,
    tint: mode === "open" && asker ? botTokens(asker.color) : undefined,
    stopOutside: mode !== "open" || !expanded || mobile,
    hint,
    primary,
    backButton: mode === "open" && step > 0 ? { label: t("needs.back"), disabled: busy, onClick: back } : null,
    notes: {
      draft:
        opened && record?.owner !== "message" && record?.aside.trim()
          ? t("qd.draftBack", { text: draftQuote(record.aside) })
          : null,
      files:
        mode !== "open" || !answering || !(composer.files.length || composer.uploading)
          ? null
          : !supported
            ? t("qd.filesKept")
            : uploading
              ? t("qd.filesUploading")
              : takesFiles && !hasText
                ? t("qd.filesWith")
                : null,
    },
    typed,
    submit,
    filesGo: mode === "open" && answering && takesFiles,
    held: mode === "open" && answering && (busy || uploading || !hasText),
    escape: (event) => {
      if (event.key !== "Escape" || mode !== "open" || !current) return false;
      event.preventDefault(); // folded already: still not a Stop
      if (folded && focusNow()) setFocusView(null);
      else setFolded(current.requestId, true);
      return true;
    },
    sending: response === "submitting" || response === "submitted",
  };
}
