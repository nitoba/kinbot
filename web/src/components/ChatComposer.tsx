import { useCallback, useEffect, useId, useMemo, useRef, useState, useSyncExternalStore } from "react";
import clsx from "clsx";
import { ArrowUpIcon, AudioLinesIcon, EraserIcon, MessageCircleIcon, MicIcon, XIcon } from "../icons";
import { PendingAttachments } from "./ChatAttachments";
import { BlindModelNotice, CameraBlockedNotice, CameraButton } from "./ComposerPhotos"; // #73
import { useBotVision } from "../lib/useBotVision"; // #73
import { ComposerActions, type ComposerAction } from "./ComposerActions";
import { useDictation } from "../lib/kinbot/useDictation";
import { DictationPanel } from "./kinbot/DictationPanel";
import { IconButton, Spinner } from "./ui";
import { useReportLocalActivity } from "./ActivityAvatar";
import { canStartFresh, startSideChat, toast, useApp } from "../store";
import { canStartSideChat, parseSideCommand } from "../lib/sideChats";
import type { Bot } from "../lib/types";
import { composerFocusBehavior, isClearCommand, listNewline, replaceText } from "../lib/chatBehavior";
import { useMobileChat } from "../lib/useMobileChat";
import { chatDraft } from "../lib/chatDrafts";
import { citation, parseReply, replyLabel, replyText, withReply } from "../lib/reply";
import { messageCommand, useWorkCommand } from "../lib/runtimeApi";
import { StopAllButton, useThreadRunning } from "./RunControls";
import { WorkFeedback } from "./QueuedWork";
import { MentionMenu } from "./MentionMenu";
import { ComposerStatus } from "./kinbot/ComposerStatus"; // The line above the input
import { ComposerQuestionBar, ComposerQuestionNotes, QuestionDock } from "./kinbot/QuestionDock"; // (#227) The bot's question, from behind the composer
import { useQuestionDock } from "../lib/kinbot/useQuestionDock";
import { chatScope } from "../lib/kinbot/composerField";
import { t } from "../lib/i18n";
import { BudgetBanner } from "./kinbot/BudgetBanner"; // a bot its cap has stopped says why, above the input
import { ComposerTools } from "./kinbot/ComposerTools"; // The @ and / buttons
import { chatMentionEdit, parseChatRefs, type ChatRef } from "../lib/kinbot/chatRefs";
import { chatRefOptions } from "../lib/kinbot/chats";
import { ComposerChatRefs, ConversationOptions } from "./kinbot/ChatRefs";
import { activeMentionQuery, mentionCaret, mentionEdit, mentionSuggestions, type MentionBot } from "../lib/mentionMenu";
import "../mobile-chat.css";

// `placeholder`, the hint of a bot's chat (useConversationFrame)
export function ChatComposer({
  bot,
  threadId,
  citeTo,
  working,
  embedded,
  offline,
  inVoiceChat,
  onVoiceChat,
  availableBots,
  placeholder,
}: {
  placeholder?: string;
  bot: Bot;
  threadId: string | null;
  citeTo?: { current: ((quote: string) => void) | null };
  working: boolean;
  embedded: boolean;
  offline: boolean;
  inVoiceChat: boolean;
  onVoiceChat: () => void;
  availableBots?: MentionBot[];
}) {
  const draft = chatDraft(bot, threadId);
  const {
    text,
    attachments: atts,
    sending,
    failed,
    replyTo,
    fresh,
    refs,
  } = useSyncExternalStore(draft.subscribe, draft.getSnapshot, draft.getSnapshot);
  const { setText, addFiles, setReply, setFresh, addRef, removeRef } = draft;
  const specialSend = useWorkCommand(`${threadId}:${text}:${atts.map((item) => item.attachment.id).join(",")}`);
  const submitGoal = async () => {
    if (!threadId || sending || atts.some((item) => item.state === "uploading")) return;
    const saved = draft.getSnapshot();
    const goal = /^\/goal(?:\s|$)/.test(saved.text.trim()) && !saved.attachments.length;
    const command = messageCommand(
      threadId,
      goal ? saved.text.trim() : withReply(saved.text.trim(), saved.replyTo),
      working,
      {
        attachments: saved.attachments.flatMap((item) =>
          item.state === "ready"
            ? [
                {
                  type: item.attachment.type,
                  id: item.attachment.id,
                  name: item.attachment.name,
                  mimeType: item.attachment.mimeType,
                  sizeBytes: item.attachment.sizeBytes,
                },
              ]
            : [],
        ),
      },
    );
    await specialSend.send(command, () => {
      if (draft.getSnapshot().text === saved.text) setText("");
      if (draft.getSnapshot().replyTo === saved.replyTo) setReply(null);
      for (const item of saved.attachments) draft.removeAttachment(item.attachment.id);
    });
  };
  const sideChatsOn = useApp(
    (s) => !embedded && s.runtimeFeatures.sideChats && canStartSideChat(threadId ? s.threads[threadId] : null),
  );
  const submitSide = async (prompt: string) => {
    if (!threadId) return;
    if (atts.length) return toast(t("composer.sideNoAttach"));
    const saved = text;
    setText("");
    if (!(await startSideChat(bot, threadId, prompt)) && !draft.getSnapshot().text) setText(saved);
  };
  const side = embedded ? null : parseSideCommand(text);
  const freshOn = useApp((s) => !embedded && canStartFresh(threadId, s));
  const startFresh = () => {
    setFresh(true);
    ta.current?.focus({ preventScroll: true });
  };
  // The screen's own lines in the composer's menu; the files belong to the shared component.
  const composerActions: ComposerAction[] = [
    ...(sideChatsOn
      ? [
          {
            key: "side-chat",
            label: t("words.sideChat"),
            icon: MessageCircleIcon,
            onSelect: () => void startSideChat(bot, threadId!),
          },
        ]
      : []),
    ...(freshOn && !fresh
      ? [{ key: "start-fresh", label: t("words.startFresh"), icon: EraserIcon, onSelect: startFresh }]
      : []),
  ];
  const clearCommand = () => {
    if (!freshOn) return toast(embedded ? t("composer.sideNoFresh") : t("composer.freshNeedsT3"));
    setText("");
    startFresh();
  };
  // a picture for a model that can't see it is never sent silently (#73): the first send says so, the second goes.
  const vision = useBotVision(bot, threadId);
  const pictureCount = atts.filter((item) => item.attachment.type === "image").length;
  const blind = pictureCount > 0 && !vision.sees;
  const [blindAsked, setBlindAsked] = useState(false);
  const [cameraBlocked, setCameraBlocked] = useState(false);
  useEffect(() => {
    setBlindAsked(false);
  }, [pictureCount, vision.sees, threadId]);
  /** The text is a message whatever is open: a command, or words that carry a quote, a conversation or "start fresh". */
  const isMessage =
    isClearCommand(text) || !!side || /^\/goal(?:\s|$)/.test(text.trim()) || !!replyTo || refs.length > 0 || fresh;
  const submit = (anyway = false) => {
    // Enter reaches this too, so the offline guard belongs here and not only on the Send button.
    if (offline) return;
    const asksFirst = blind && !blindAsked && !anyway && !atts.some((item) => item.state === "uploading");
    if (asksFirst && !isMessage && dock.filesGo && !dock.held) return setBlindAsked(true);
    if (!isMessage && dock.submit()) return; // (#227) with a question up the text is its answer, never a message
    if (asksFirst) return setBlindAsked(true);
    return !atts.length && isClearCommand(text)
      ? clearCommand()
      : side
        ? void submitSide(side.prompt)
        : /^\/goal(?:\s|$)/.test(text.trim()) && !atts.length && !refs.length
          ? void submitGoal()
          : draft.submit();
  };
  // (#75) Dictation is the shared hook (lib/kinbot/useDictation.ts): the mode, the service, the terms, the notices
  const dictation = useDictation({ getText: () => draft.getSnapshot().text, setText, threadId });
  const { listening, transcribing } = dictation;
  useReportLocalActivity(
    threadId,
    listening
      ? "listening"
      : atts.some((item) => item.state === "uploading")
        ? "uploading"
        : sending
          ? "sending"
          : null,
  );
  const ta = useRef<HTMLTextAreaElement>(null);
  const mobile = useMobileChat();
  const shellRef = useRef<HTMLDivElement>(null);
  // (#227) A question the bot stops to ask rises from behind this composer; what is written here is then the answer.
  const dock = useQuestionDock({
    scope: chatScope(bot.slug, threadId),
    threadIds: threadId ? [threadId] : [],
    composer: {
      text,
      setText,
      files: atts.flatMap((item) => (item.state === "ready" ? [item.attachment] : [])),
      uploading: atts.some((item) => item.state === "uploading"),
      removeFile: draft.removeAttachment,
      engaged: atts.length > 0 || !!replyTo || refs.length > 0 || fresh,
      message: isMessage,
      field: ta,
    },
    offline,
    dictating: listening || transcribing,
    mobile,
  });
  const focus = useMemo(() => composerFocusBehavior(mobile), [mobile]);
  // Mentions: `@` opens the list of visible Bots and picking one inserts plain text.
  const allBots = useApp((s) => s.bots);
  const mentionCandidates: MentionBot[] = useMemo(() => {
    if (availableBots) return availableBots;
    return Object.values(allBots).filter((candidate) => candidate.slug !== bot.slug);
  }, [availableBots, allBots, bot.slug]);
  const archived = useApp(
    (s) =>
      s.bots[bot.slug]?.mainThreadId !== bot.mainThreadId || (threadId ? !!s.threads[threadId]?.archivedAt : false),
  );
  const isComposing = useRef(false);
  const composingData = useRef("");
  const mentionListId = useId();
  const [mention, setMention] = useState<{ start: number; query: string; index: number } | null>(null);
  /** The exact text the menu was dismissed for with Escape; cleared on the next edit. */
  const mentionDismissed = useRef<string | null>(null);
  const suggestions = useMemo(
    () => (mention ? mentionSuggestions(mention.query, mentionCandidates) : []),
    [mention, mentionCandidates],
  );
  // The bot's other conversations, offered under the bots in its own chat composer (not in a side chat or a room)
  const refsKey = refs.map((ref) => ref.threadId).join(",");
  const chatsFor = useCallback(
    (query: string) =>
      embedded || availableBots
        ? []
        : chatRefOptions(bot, useApp.getState().threads, query, [
            threadId ?? bot.mainThreadId ?? "",
            ...refsKey.split(","),
          ]),
    [bot, threadId, embedded, availableBots, refsKey],
  );
  const chatSuggestions = useMemo(() => (mention ? chatsFor(mention.query) : []), [mention, chatsFor]);
  const optionCount = suggestions.length + chatSuggestions.length;

  const recomputeMention = useCallback(
    (value: string, cursor: number | null) => {
      if (archived || cursor === null || value === mentionDismissed.current) {
        setMention(null);
        return;
      }
      const active = activeMentionQuery(value, cursor, mentionCandidates);
      if (!active) {
        setMention(null);
        return;
      }
      setMention((previous) => {
        const total = mentionSuggestions(active.query, mentionCandidates).length + chatsFor(active.query).length; // Conversations count too
        const index = previous ? Math.min(previous.index, Math.max(0, total - 1)) : 0;
        return { start: active.start, query: active.query, index };
      });
    },
    [archived, mentionCandidates, chatsFor],
  );

  const mentionCursor = (el: HTMLTextAreaElement, composing: boolean) =>
    mentionCaret(el.value, el.selectionStart, el.selectionEnd, composing ? composingData.current : null);

  const applyMention = useCallback(
    (editFor: (value: string, cursor: number) => { from: number; to: number; insert: string }) => {
      const el = ta.current;
      if (!el) return;
      el.focus({ preventScroll: true });
      const cursor = mentionCursor(el, isComposing.current) ?? el.selectionStart;
      const edit = editFor(el.value, cursor);
      if (isComposing.current) {
        // Mobile soft keyboards keep an active IME composition for the word after `@`:
        // execCommand("insertText") can collide with the underlined composition and duplicate it.
        isComposing.current = false;
        composingData.current = "";
        el.setRangeText(edit.insert, edit.from, edit.to, "end");
        setText(el.value);
      } else {
        replaceText(el, edit, setText);
      }
      setMention(null);
    },
    [setText],
  );
  const pickMention = useCallback(
    (picked: MentionBot) => applyMention((value, cursor) => mentionEdit(value, cursor, picked)),
    [applyMention],
  );
  // a conversation becomes a chip; the typed `@query` leaves the text
  const pickChat = useCallback(
    (picked: ChatRef) => {
      applyMention(chatMentionEdit);
      addRef(picked);
    },
    [applyMention, addRef],
  );
  useEffect(() => {
    focus.onEntry(ta.current);
  }, [draft, focus]);
  const replying = !!replyTo;
  useEffect(() => {
    if (!citeTo) return;
    citeTo.current = (quote) => {
      const el = ta.current,
        insert = el && citation(el.value, quote);
      if (!el || !insert) return;
      // Like Reply, Cite is the explicit request for the keyboard; the quote lands at the end with the caret after it.
      focus.onPointerDown(el);
      el.focus({ preventScroll: true });
      replaceText(el, { from: el.value.length, to: el.value.length, insert }, setText);
    };
    return () => {
      citeTo.current = null;
    };
  }, [citeTo, focus, setText]);
  useEffect(() => {
    if (!replying || !ta.current) return;
    // Choosing Reply is the explicit request for the keyboard.
    focus.onPointerDown(ta.current);
    ta.current.focus({ preventScroll: true });
  }, [replying, focus]);
  useEffect(() => {
    const el = ta.current;
    if (el) {
      el.style.height = "0px";
      el.style.height = Math.min(el.scrollHeight, 120) + "px";
    }
  }, [text, draft]);

  // The "@" and "/" buttons of the wide composer (frame 01); the text commands they stand for are parsed above
  const wideComposer = !mobile && !embedded && !archived;
  const insertAt = () => {
    const el = ta.current;
    if (!el) return;
    el.focus({ preventScroll: true });
    const at = el.selectionStart;
    replaceText(el, { from: at, to: at, insert: "@" }, setText);
    recomputeMention(el.value, el.selectionStart);
  };

  return (
    <div className="chat-composer shrink-0 px-5 pb-5">
      <div
        className="composer-content mx-auto w-full max-w-[720px]" /* The boards' 720 px column */
        onDragOver={(e) => e.preventDefault()}
        onDrop={(e) => {
          e.preventDefault();
          if (e.dataTransfer.files.length) addFiles(e.dataTransfer.files);
        }}
      >
        <DictationPanel
          live={dictation.live}
          transcribing={dictation.transcribing}
          notice={dictation.notice}
          onDone={() => void dictation.toggle()}
          onDismiss={dictation.dismissNotice}
        />
        {/* (#75) The live words with the English terms as chips, the clock, the notices */}
        <QuestionDock dock={dock} />
        <div
          ref={shellRef}
          data-question={dock.mode === "open" ? "" : undefined}
          className="composer-shell relative rounded-[22px] border border-line bg-elevated focus-within:border-line-strong"
        >
          {mention && !archived && optionCount > 0 && (
            <MentionMenu
              id={mentionListId}
              bots={suggestions}
              query={mention.query}
              activeIndex={mention.index}
              onPick={pickMention}
              onHover={(index) => setMention((current) => (current ? { ...current, index } : null))}
              extra={
                <ConversationOptions
                  chats={chatSuggestions}
                  offset={suggestions.length}
                  activeIndex={mention.index}
                  id={mentionListId}
                  onPick={pickChat}
                  onHover={(index) => setMention((current) => (current ? { ...current, index } : null))}
                />
              }
            />
          )}
          {!embedded && !archived && <BudgetBanner slug={bot.slug} name={bot.name} />}
          {threadId && !embedded && !archived && dock.stopOutside && (
            <ComposerStatus bot={bot} threadId={threadId} working={working} escStops={dock.mode !== "open"} />
          )}
          <div className="px-3">
            <WorkFeedback action={specialSend} />
          </div>
          {sending && (
            <p role="status" className="px-3 text-[12px] text-muted">
              {t("words.sending")}
            </p>
          )}
          {failed.map((message) => (
            <div
              key={message.id}
              role="group"
              aria-label={t("composer.unsent")}
              className="min-w-0 border-b border-line px-3 py-2 text-[12.5px]"
            >
              <p className="text-danger">{t("composer.notConfirmed")}</p>
              <p className="max-h-24 overflow-y-auto whitespace-pre-wrap break-words">
                {parseReply(parseChatRefs(message.text).text).text}
              </p>
              {message.attachments.map((attachment) => (
                <p key={attachment.id} className="truncate">
                  {attachment.name}
                </p>
              ))}
              <div className="flex flex-wrap gap-3 pt-1">
                <button
                  disabled={sending}
                  onClick={() => draft.retry(message.id)}
                  aria-label={t("composer.retryLabel")}
                  className="hover:underline disabled:opacity-50"
                >
                  {t("words.retry")}
                </button>
                <button
                  disabled={sending || !!text || atts.length > 0 || refs.length > 0}
                  onClick={() => draft.restore(message.id)}
                  aria-label={t("composer.editLabel")}
                  className="hover:underline disabled:opacity-50"
                >
                  {t("composer.edit", {
                    hint: text || atts.length > 0 || refs.length > 0 ? t("composer.clearFirst") : "",
                  })}
                </button>
                <button
                  onClick={() => draft.discard(message.id)}
                  aria-label={t("composer.discardLabel")}
                  className="text-muted hover:underline"
                >
                  {t("words.discard")}
                </button>
              </div>
            </div>
          ))}
          <ComposerQuestionNotes dock={dock} />
          <ComposerChatRefs bot={bot} refs={refs} onRemove={removeRef} />
          {cameraBlocked && <CameraBlockedNotice onDismiss={() => setCameraBlocked(false)} />}
          {/* #73 */}
          <PendingAttachments
            items={atts}
            onRemove={draft.removeAttachment}
            vision={{ botName: bot.name, sees: vision.sees, modelName: vision.modelName }}
          />
          {blind && (
            <BlindModelNotice
              botName={bot.name}
              vision={vision}
              asked={blindAsked}
              onSendAnyway={() => {
                setBlindAsked(false);
                submit(true);
              }}
            />
          )}
          {/* #73 */}
          {fresh && freshOn && (
            <div className="composer-reply composer-fresh" role="status">
              <span>{t("composer.freshNote", { name: bot.name })}</span>
              <button
                type="button"
                aria-label={t("composer.keepSession")}
                title={t("composer.keepSession")}
                onClick={() => setFresh(false)}
              >
                <XIcon size={16} aria-hidden="true" />
              </button>
            </div>
          )}
          {replyTo && (
            <div className="composer-reply">
              <span title={replyText(replyTo)}>{replyLabel(replyText(replyTo))}</span>
              <button type="button" aria-label={t("composer.cancelReply")} onClick={() => setReply(null)}>
                <XIcon size={16} aria-hidden="true" />
              </button>
            </div>
          )}
          {offline && <p className="composer-offline px-3 pt-1.5 text-[11.5px] text-muted">{t("composer.offline")}</p>}
          <div
            className={clsx("composer-controls flex items-end gap-1.5 p-1.5", wideComposer && "kin-composer-wide")}
            data-expanded={replying}
          >
            <ComposerActions
              mobile={mobile}
              onFiles={addFiles}
              actions={composerActions}
              resetKey={`${bot.slug}:${threadId ?? ""}`}
            />
            {mobile && !archived && <CameraButton onFiles={addFiles} onBlocked={() => setCameraBlocked(true)} />}
            {/* #73 */}
            {wideComposer && !dock.answering && (
              <ComposerTools
                onAt={insertAt}
                sideChat={sideChatsOn}
                onFresh={freshOn && !fresh ? startFresh : null}
                onPrefix={(prefix) => {
                  setText(prefix + text);
                  ta.current?.focus({ preventScroll: true });
                }}
              />
            )}
            <textarea
              ref={ta}
              readOnly={mobile}
              enterKeyHint={mobile ? "enter" : undefined}
              aria-autocomplete="list"
              aria-controls={mention && optionCount > 0 ? mentionListId : undefined}
              aria-expanded={mention && optionCount > 0 ? true : undefined}
              aria-activedescendant={mention && optionCount > 0 ? `${mentionListId}-opt-${mention.index}` : undefined}
              onPointerDown={(e) => focus.onPointerDown(e.currentTarget)}
              onPointerCancel={(e) => focus.onPointerCancel(e.currentTarget)}
              onClick={(e) => focus.onClick(e.currentTarget)}
              onFocus={(e) => focus.onFocus(e.currentTarget)}
              onBlur={(e) => {
                focus.onBlur(e.currentTarget);
                setMention(null);
              }}
              value={text}
              rows={1}
              onCompositionStart={() => {
                isComposing.current = true;
                composingData.current = "";
              }}
              onCompositionUpdate={(e) => {
                composingData.current = e.data ?? "";
                const target = e.currentTarget;
                recomputeMention(target.value, mentionCursor(target, true));
              }}
              onCompositionEnd={(e) => {
                isComposing.current = false;
                composingData.current = "";
                recomputeMention(e.currentTarget.value, mentionCursor(e.currentTarget, false));
              }}
              onSelect={(e) =>
                recomputeMention(e.currentTarget.value, mentionCursor(e.currentTarget, isComposing.current))
              }
              onChange={(e) => {
                dock.typed();
                const target = e.currentTarget;
                // Typing ends the Escape dismissal.
                mentionDismissed.current = null;
                setText(target.value);
                recomputeMention(target.value, mentionCursor(target, isComposing.current));
              }}
              onPaste={(e) => {
                const files = Array.from(e.clipboardData.files);
                if (files.length) {
                  e.preventDefault();
                  addFiles(files);
                }
              }}
              onKeyDown={(e) => {
                // Keys typed into an IME composition belong to the IME, not to sending or the menu.
                if (isComposing.current || e.nativeEvent.isComposing) return;
                if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
                  e.preventDefault();
                  submit();
                  return;
                }
                if (mention && optionCount > 0) {
                  if (e.key === "ArrowDown") {
                    e.preventDefault();
                    setMention((current) =>
                      current ? { ...current, index: (current.index + 1) % optionCount } : null,
                    );
                    return;
                  }
                  if (e.key === "ArrowUp") {
                    e.preventDefault();
                    setMention((current) =>
                      current ? { ...current, index: (current.index - 1 + optionCount) % optionCount } : null,
                    );
                    return;
                  }
                  if (e.key === "Enter" || e.key === "Tab") {
                    e.preventDefault();
                    const picked = suggestions[mention.index],
                      chat = chatSuggestions[mention.index - suggestions.length];
                    if (picked) pickMention(picked);
                    else if (chat) pickChat(chat);
                    return;
                  }
                  if (e.key === "Escape") {
                    e.preventDefault();
                    mentionDismissed.current = e.currentTarget.value;
                    setMention(null);
                    return;
                  }
                }
                // (#227) Esc folds a question that is up (it never stops the run: Stop is on the question)
                if (dock.escape(e)) return;
                // A new line in a list item continues the list: Shift+Enter on desktop, Enter on mobile.
                if (e.key === "Enter" && (mobile || e.shiftKey)) {
                  const el = e.currentTarget;
                  const edit = listNewline(el.value, el.selectionStart, el.selectionEnd);
                  if (edit) {
                    e.preventDefault();
                    replaceText(el, edit, setText);
                    return;
                  }
                }
                if (!mobile && e.key === "Enter" && !e.shiftKey) {
                  e.preventDefault();
                  submit();
                }
              }}
              placeholder={
                dock.placeholder ??
                (embedded ? t("composer.askSide") : (placeholder ?? t("composer.askBot", { name: bot.name })))
              }
              // kin-composer-input keeps a long hint ("Reply to Notas Fiscais IBS…") on one line (foundations.css)
              className="kin-composer-input scroll-thin max-h-[120px] min-h-9 min-w-0 flex-1 resize-none bg-transparent px-1.5 py-[7px] text-[14px] leading-[22px] outline-none placeholder:text-faint"
            />
            {!inVoiceChat && (
              <IconButton
                onClick={() => void dictation.toggle()}
                aria-pressed={listening}
                aria-busy={transcribing}
                disabled={transcribing}
                className={clsx(
                  "composer-dictate size-9",
                  listening
                    ? "bg-danger text-white hover:bg-danger hover:text-white animate-pulse"
                    : "bg-hover text-muted",
                )}
                title={transcribing ? t("composer.transcribingMore") : t("composer.voiceInput")}
                aria-label={
                  transcribing ? t("composer.transcribing") : t("composer.voiceInputWith", { label: dictation.label })
                }
              >
                {transcribing ? <Spinner /> : <MicIcon size={16} />}
              </IconButton>
            )}
            <ComposerQuestionBar dock={dock} />
            {threadId && (
              <ComposerRunAction
                threadId={threadId}
                working={working}
                hasDraft={!!text.trim() || atts.length > 0}
                inVoiceChat={inVoiceChat || embedded}
                onVoiceChat={onVoiceChat}
                stopInStatus={!embedded && !archived}
              />
            )}
            {(!dock.primary || (!dock.answering && (!!text.trim() || atts.length > 0))) &&
              (text.trim() ||
                atts.length > 0 ||
                !embedded) /* The frames keep ↑ in place, disabled while there is nothing to send */ && (
                <IconButton
                  onClick={() => submit()}
                  style={dock.answering && text.trim() ? dock.tint : undefined}
                  data-answer={dock.answering && text.trim() ? "" : undefined}
                  aria-label={dock.answering && text.trim() ? t("qd.answerSend") : t("words.send")}
                  disabled={
                    dock.held ||
                    !(text.trim() || atts.length > 0) ||
                    offline ||
                    sending ||
                    specialSend.disabled ||
                    atts.some((item) => item.state === "uploading")
                  }
                  className="size-9 bg-pill text-pill-fg hover:bg-pill hover:text-pill-fg hover:opacity-90"
                  title={
                    offline
                      ? t("composer.offlineSend")
                      : dock.answering && text.trim()
                        ? t("qd.answerSend")
                        : t("words.send")
                  }
                >
                  <ArrowUpIcon size={17} />
                </IconButton>
              )}
          </div>
        </div>
      </div>
    </div>
  );
}

/** A receipt clears the draft, but only work state decides whether Stop disappears. */
// `stopInStatus`, Stop is in the composer's status line
function ComposerRunAction({
  threadId,
  working,
  hasDraft,
  inVoiceChat,
  onVoiceChat,
  stopInStatus,
}: {
  threadId: string;
  working: boolean;
  hasDraft: boolean;
  inVoiceChat: boolean;
  onVoiceChat: () => void;
  stopInStatus: boolean;
}) {
  const running = useThreadRunning(threadId, working);
  if (running) return stopInStatus ? null : <StopAllButton threadId={threadId} working={working} />; // Stop lives in the composer's status line
  if (hasDraft || inVoiceChat) return null;
  return (
    <IconButton
      onClick={onVoiceChat}
      className="size-9 bg-pill text-pill-fg hover:bg-pill hover:text-pill-fg hover:opacity-90"
      title={t("composer.voiceChat")}
    >
      <AudioLinesIcon size={17} />
    </IconButton>
  );
}
