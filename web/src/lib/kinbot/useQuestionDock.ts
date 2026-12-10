// The state behind the question that rises from behind the composer (issue #227): which question shows, whether it is open
// or waiting behind a one-line offer, what the composer's text means (the answer, or a message), the keys, the draft set
// aside while it is open and given back after it, and the answer going out through the same draft and commands the
// question card of Needs you and Home use. The rules themselves are in questionDock.ts; QuestionDock.tsx only draws.
import { useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { t } from "../i18n";
import { botOfProject } from "./access";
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
  giveBack,
  isFolded,
  markAnsweredElsewhere,
  markAnsweredHere,
  forgetAnsweredHere,
  getAside,
  pendingQuestions,
  pendingSignature,
  QUESTION_ARM_MS,
  registerDocked,
  setAside,
  setFolded,
  settled,
  subscribeAside,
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
  /** The files ready to go with the next message. */
  files: Attachment[];
  clearFiles: () => void;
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
  offline: boolean;
  dismissable: boolean;
  takeOver: boolean;
};

export type DockActions = {
  choose: (value: string) => void;
  confirm: () => void;
  back: () => void;
  collapse: () => void;
  expand: () => void;
  see: () => void;
  dismiss: () => void;
  retry: () => void;
};

export type QuestionDockApi = {
  mode: DockMode | null;
  expanded: boolean;
  card: DockCard | null;
  /** The one line that offers the question to someone who is typing a message. */
  offer: { key: string; bot: Bot | undefined; name: string; threadId: string } | null;
  actions: DockActions;
  /** The composer's own words while the question is up (null: its usual ones). */
  placeholder: string | null;
  /** The text in the field is an answer now, not a message. */
  answering: boolean;
  /** The words under the options and on the composer's hint line. */
  hint: string | null;
  /** What the composer's main button does: "Answer" for a box list, Next, nothing else. */
  primary: { label: string; disabled: boolean; onClick: () => void } | null;
  backButton: { label: string; disabled: boolean; onClick: () => void } | null;
  /** The draft set aside, quoted, and whether the files stay for the next message. */
  notes: { draft: string | null; filesKept: boolean };
  /** A key went into the composer: a question that arrives in the next moment waits behind the offer. Call it from the field's onChange. */
  typed: () => void;
  /** Enter in the composer: true when the question took it (it answered, or held it), false when it is a message. */
  submit: () => boolean;
  /** Esc in the composer: true when it folded the question. */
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
  roomName,
}: {
  scope: string;
  threadIds: readonly string[];
  composer: DockComposer;
  offline: boolean;
  dictating: boolean;
  roomName?: string;
}): QuestionDockApi {
  const idsKey = threadIds.join("|");
  const ids = useMemo(() => (idsKey ? idsKey.split("|") : []), [idsKey]);
  const signature = useApp((state) => pendingSignature(ids, state.threadData));
  const ready = useApp((state) => settled(ids, state.threadData));
  const supported = useApp((state) => state.runtimeFeatures.questionAttachments === true);
  // oxlint-disable-next-line react-hooks/exhaustive-deps, react/memo-dependencies -- the signature names exactly what in the data matters here
  const queue = useMemo<OpenQuestion[]>(() => waitingNow(ids), [ids, signature]);
  const current = queue[0];
  useEffect(() => registerDocked(ids), [ids]);

  // The set-aside draft belongs to the scope (a chat or a room) and is kept on disk.
  const aside = useSyncExternalStore(
    subscribeAside,
    () => getAside(scope),
    () => null,
  );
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
  const hasText = textAnswers && composer.text.trim().length > 0;

  // A key typed in the composer: a question that arrives in the next moment waits instead of taking the sentence.
  const [quiet, setQuiet] = useState(true);
  const quietTimer = useRef<number | undefined>(undefined);
  const typed = () => {
    setQuiet(false);
    window.clearTimeout(quietTimer.current);
    quietTimer.current = window.setTimeout(() => setQuiet(true), TYPING_GRACE_MS);
  };
  useEffect(() => () => window.clearTimeout(quietTimer.current), []);
  const opened = !!current && aside?.requestId === current.requestId;
  const mode: DockMode | null = !current ? null : dockMode({ opened, hasText, quiet });

  // Opening: a question with nothing in the composer opens by itself, and the text (if any) is put aside for the length of it.
  useEffect(() => {
    if (!current || mode !== "open" || opened) return;
    setAside(scope, { requestId: current.requestId, text: textAnswers ? composer.text : "" });
    // oxlint-disable-next-line react/exhaustive-effect-dependencies, react-hooks/exhaustive-deps -- once per question that opens
    if (textAnswers && composer.text) composer.setText(snap.custom);
    // oxlint-disable-next-line react/exhaustive-effect-dependencies, react-hooks/exhaustive-deps -- once per question that opens
  }, [current?.requestId, mode, opened]);

  // Over: the set-aside draft comes back (with an unsent answer after it), unless another question follows at once.
  useEffect(() => {
    if (!aside || !ready || queue.some((open) => open.requestId === aside.requestId)) return;
    const here = wasAnsweredHere(aside.requestId);
    const next = queue[0];
    if (next && (here || !composer.text.trim())) {
      if (here) composer.setText("");
      setAside(scope, { requestId: next.requestId, text: aside.text });
      return;
    }
    composer.setText(giveBack(aside.text, composer.text, here));
    setAside(scope, null);
    // oxlint-disable-next-line react/exhaustive-effect-dependencies, react-hooks/exhaustive-deps -- reads the composer's text at the moment the question ended
    // oxlint-disable-next-line react/exhaustive-effect-dependencies, react-hooks/exhaustive-deps -- reads the composer at the moment the question ends
  }, [aside, ready, queue]);

  // A question that stopped waiting without this screen answering it was answered somewhere else.
  const before = useRef<Set<string>>(new Set());
  useEffect(() => {
    const now = new Set(queue.map((open) => open.requestId));
    if (ready) {
      const data = useApp.getState().threadData;
      for (const id of before.current) {
        if (now.has(id) || wasAnsweredHere(id)) continue;
        const gone = ids
          .flatMap((threadId) => Object.values(data[threadId]?.items ?? {}))
          .find((item) => item.type === "user_input_request" && item.requestId === id);
        const requests = ids.flatMap((threadId) => Object.values(data[threadId]?.requests ?? {}));
        const request = requests.find((candidate) => candidate.id === id);
        if (gone && requestStatus(gone, request) === "resolved") markAnsweredElsewhere(id);
      }
    }
    before.current = now;
  }, [queue, ready, ids]);

  // The text in the field is what the question's draft keeps as the typed answer (and a typed answer clears the boxes).
  useEffect(() => {
    // oxlint-disable-next-line react/exhaustive-effect-dependencies, react-hooks/exhaustive-deps -- follows the text and the step
    if (!draft || !question || mode !== "open" || !textAnswers || snap.custom === composer.text) return;
    draft.setCustom({ custom: composer.text, question });
    // oxlint-disable-next-line react/exhaustive-effect-dependencies, react-hooks/exhaustive-deps -- follows the text and the step
  }, [composer.text, mode, step, draft]);

  const expanded = mode === "open" && !!current && !folded;
  const viewKey = current && mode === "open" ? `${current.requestId}:${step}` : "";
  const armedAt = useRef(0);
  const armedKey = useRef("");
  useLayoutEffect(() => {
    if (armedKey.current === viewKey) return;
    armedKey.current = viewKey;
    if (viewKey) armedAt.current = performance.now() + QUESTION_ARM_MS;
  }, [viewKey]);
  const armed = () => performance.now() >= armedAt.current;

  const response = snap.response;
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
  const inRoom = roomName && asker ? t("qd.inRoom", { bot: asker.name, room: roomName }) : null;

  const pendingFiles = useRef<Attachment[]>([]);
  useEffect(() => {
    pendingFiles.current = composer.files;
  });
  const retryWith = useRef<(() => Promise<void>) | null>(null);

  const dispatch = (answers: QuestionAnswers, text: string | null) => {
    if (!draft || !current || !question) return;
    const questions = current.questions;
    if (step < questions.length - 1) {
      draft.advance({ fromStep: step, answers, question, nextQuestion: questions[step + 1] });
      if (questions[step + 1].allowCustomAnswer) composer.setText(draft.getSnapshot().custom);
      return;
    }
    draft.setAnswers(answers);
    const files = supported && pendingFiles.current.length ? { [question.id]: pendingFiles.current } : undefined;
    const request = current.request?.id ?? current.requestId;
    const go = async () => {
      markAnsweredHere(current.requestId);
      const sent = await draft.send(() => answerQuestion(current.threadId, request, answers, files));
      if (!sent) return void forgetAnsweredHere(current.requestId);
      if (files) composer.clearFiles();
      if (text !== null) composer.setText("");
    };
    retryWith.current = go;
    void go();
  };

  const canAct = () => !!draft && !!question && mode === "open" && draft.editable && !offline && armed();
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
    dispatch(answers, null);
  };
  const confirm = () => {
    if (!canAct() || !question) return;
    if (hasText) {
      const typedAnswer = customQuestionAnswer(question, composer.text);
      if (typedAnswer === null) return;
      draft!.setCustom({ custom: composer.text, question });
      dispatch({ ...draft!.getSnapshot().answers, [question.id]: typedAnswer }, composer.text);
      return;
    }
    if (selected.length) dispatch({ ...draft!.getSnapshot().answers, [question.id]: selected }, null);
  };
  const back = () => {
    if (!draft || !current || !question || step === 0 || !draft.editable || !armed()) return;
    draft.back({ question, previousQuestion: current.questions[step - 1] });
    if (current.questions[step - 1].allowCustomAnswer) composer.setText(draft.getSnapshot().custom);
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
          text: hasText,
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
    if (!current || !question) return;
    setAside(scope, { requestId: current.requestId, text: textAnswers ? composer.text : "" });
    setFolded(current.requestId, false);
    if (textAnswers) composer.setText(draft?.getSnapshot().custom ?? "");
    if (!window.matchMedia("(pointer: coarse), (max-width: 760px)").matches)
      composer.field.current?.focus({ preventScroll: true });
  };

  const submit = () => {
    if (!current || !question) return false;
    const action = enterAction({
      open: mode === "open",
      textAnswers,
      armed: armed(),
      busy: busy || !draft?.editable,
      dictating,
      text: composer.text,
    });
    if (action === "answer") confirm();
    return action !== "message";
  };

  const multi = question?.multiSelect === true;
  const last = step === total - 1;
  const answering = mode === "open" && textAnswers;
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
          hasText,
          response,
          offline,
          dismissable: current.request?.responseCapability?.type === "message",
          takeOver: !!asker && TAKE_OVER.test(`${question.header ?? ""} ${question.question}`),
        }
      : null;

  const primary =
    mode === "open" && !hasText && (multi || total > 1)
      ? { label: last ? t("qd.answer") : t("card.q.next"), disabled: busy || !selected.length, onClick: confirm }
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
            : options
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
      choose,
      confirm,
      back,
      collapse: () => current && setFolded(current.requestId, true),
      expand: () => current && setFolded(current.requestId, false),
      see,
      dismiss: () => {
        if (!draft || !current || !draft.editable || offline) return;
        markAnsweredHere(current.requestId);
        void draft
          .send(() => dismissQuestion(current.threadId, current.request?.id ?? current.requestId), true)
          .then((sent) => {
            if (!sent) forgetAnsweredHere(current.requestId);
          });
      },
      retry: () => (hasText ? confirm() : void retryWith.current?.()),
    },
    placeholder:
      mode !== "open" || !question || !textAnswers
        ? null
        : !expanded
          ? t("qd.placeholderCollapsed", { name: askerName })
          : question.options.length
            ? t("qd.placeholderPick")
            : t("qd.placeholderText"),
    answering,
    hint,
    primary,
    backButton: mode === "open" && step > 0 ? { label: t("needs.back"), disabled: busy, onClick: back } : null,
    notes: {
      draft: mode === "open" && aside?.text.trim() ? t("qd.draftBack", { text: draftQuote(aside.text) }) : null,
      filesKept: mode === "open" && composer.files.length > 0 && !supported,
    },
    typed,
    submit,
    escape: (event) => {
      if (event.key !== "Escape" || mode !== "open" || !current || !expanded) return false;
      event.preventDefault();
      setFolded(current.requestId, true);
      return true;
    },
    sending: response === "submitting" || response === "submitted",
  };
}
