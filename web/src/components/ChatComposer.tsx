import { useCallback, useEffect, useId, useMemo, useRef, useState, useSyncExternalStore } from "react";
import clsx from "clsx";
import { ArrowUp, AudioLines, Eraser, MessageCircle, Mic, X } from "lucide-react";
import { PendingAttachments } from "./ChatAttachments";
import { BlindModelNotice, CameraBlockedNotice, CameraButton } from "./ComposerPhotos"; // fork: #73
import { useBotVision } from "../lib/useBotVision"; // fork: #73
import { ComposerActions, type ComposerAction } from "./ComposerActions";
import { useVoiceSettings } from "./VoiceDock";
import { requestMicrophone, readVoiceSettings, voiceLang } from "../lib/voiceChat";
import { appendDictation, dictationEngine, speechLanguage, speechProblem, speechStatus, SPEECH_SAMPLE_RATE, startRecording, transcribe, type Recording } from "../lib/t3Speech";
import { cloudTranscription, PROVIDER_LABELS, transcribeInCloud } from "../lib/cloudSpeech";
import { startLiveDictation, type LiveDictation } from "../lib/cloudLive";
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
import { ComposerStatus } from "./fork/ComposerStatus"; // fork: the line above the input
import { BudgetBanner } from "./fork/BudgetBanner"; // fork: a bot its cap has stopped says why, above the input
import { ComposerTools } from "./fork/ComposerTools"; // fork: the @ and / buttons
import { chatMentionEdit, parseChatRefs, type ChatRef } from "../lib/fork/chatRefs"; // fork
import { chatRefOptions } from "../lib/fork/chats"; // fork
import { ComposerChatRefs, ConversationOptions } from "./fork/ChatRefs"; // fork
import { activeMentionQuery, mentionCaret, mentionEdit, mentionSuggestions, type MentionBot } from "../lib/mentionMenu";
import "../mobile-chat.css";

// fork: `placeholder`, the hint of a bot's chat (useConversationFrame)
export function ChatComposer({ bot, threadId, citeTo, working, embedded, offline, inVoiceChat, onVoiceChat, availableBots, placeholder }: { placeholder?: string; bot: Bot; threadId: string | null; citeTo?: { current: ((quote: string) => void) | null }; working: boolean; embedded: boolean; offline: boolean; inVoiceChat: boolean; onVoiceChat: () => void; availableBots?: MentionBot[] }) {
  const draft = chatDraft(bot, threadId);
  const { text, attachments: atts, sending, failed, replyTo, fresh, refs } = useSyncExternalStore(draft.subscribe, draft.getSnapshot, draft.getSnapshot);
  const { setText, addFiles, setReply, setFresh, addRef, removeRef } = draft;
  const specialSend = useWorkCommand(`${threadId}:${text}:${atts.map(item => item.attachment.id).join(",")}`);
  const submitGoal = async () => {
    if (!threadId || sending || atts.some(item => item.state === "uploading")) return;
    const saved = draft.getSnapshot();
    const goal = /^\/goal(?:\s|$)/.test(saved.text.trim()) && !saved.attachments.length;
    const command = messageCommand(threadId, goal ? saved.text.trim() : withReply(saved.text.trim(), saved.replyTo), working, { attachments: saved.attachments.flatMap(item => item.state === "ready" ? [{ type: item.attachment.type, id: item.attachment.id, name: item.attachment.name, mimeType: item.attachment.mimeType, sizeBytes: item.attachment.sizeBytes }] : []) });
    await specialSend.send(command, () => {
      if (draft.getSnapshot().text === saved.text) setText("");
      if (draft.getSnapshot().replyTo === saved.replyTo) setReply(null);
      for (const item of saved.attachments) draft.removeAttachment(item.attachment.id);
    });
  };
  const sideChatsOn = useApp((s) => !embedded && s.runtimeFeatures.sideChats && canStartSideChat(threadId ? s.threads[threadId] : null));
  const submitSide = async (prompt: string) => {
    if (!threadId) return;
    if (atts.length) return toast("Side chats can't take attachments yet");
    const saved = text;
    setText("");
    if (!await startSideChat(bot, threadId, prompt) && !draft.getSnapshot().text) setText(saved);
  };
  const side = embedded ? null : parseSideCommand(text);
  const freshOn = useApp((s) => !embedded && canStartFresh(threadId, s));
  const startFresh = () => { setFresh(true); ta.current?.focus({ preventScroll: true }); };
  // The screen's own lines in the composer's menu; the files belong to the shared component.
  const composerActions: ComposerAction[] = [
    ...(sideChatsOn ? [{ key: "side-chat", label: "Side chat", icon: MessageCircle, onSelect: () => void startSideChat(bot, threadId!) }] : []),
    ...(freshOn && !fresh ? [{ key: "start-fresh", label: "Start fresh", icon: Eraser, onSelect: startFresh }] : []),
  ];
  const clearCommand = () => {
    if (!freshOn) return toast(embedded ? "Side chats can't start fresh" : "Starting fresh needs a newer T3 Code");
    setText("");
    startFresh();
  };
  // fork: a picture for a model that can't see it is never sent silently (#73): the first send says so, the second goes.
  const vision = useBotVision(bot, threadId);
  const pictureCount = atts.filter((item) => item.attachment.type === "image").length;
  const blind = pictureCount > 0 && !vision.sees;
  const [blindAsked, setBlindAsked] = useState(false);
  const [cameraBlocked, setCameraBlocked] = useState(false);
  useEffect(() => { setBlindAsked(false); }, [pictureCount, vision.sees, threadId]);
  const submit = () => {
    // Enter reaches this too, so the offline guard belongs here and not only on the Send button.
    if (offline) return;
    if (blind && !blindAsked && !atts.some((item) => item.state === "uploading")) return setBlindAsked(true);
    return !atts.length && isClearCommand(text) ? clearCommand() : side ? void submitSide(side.prompt) : /^\/goal(?:\s|$)/.test(text.trim()) && !atts.length && !refs.length ? void submitGoal() : draft.submit();
  };
  const [listening, setListening] = useState(false);
  useReportLocalActivity(threadId, listening ? "listening" : atts.some((item) => item.state === "uploading") ? "uploading" : sending ? "sending" : null);
  const settings = useVoiceSettings();
  const activeRec = useRef<any>(null);
  const ta = useRef<HTMLTextAreaElement>(null);
  const shellRef = useRef<HTMLDivElement>(null);
  const mobile = useMobileChat();
  const focus = useMemo(() => composerFocusBehavior(mobile), [mobile]);
  // Mentions: `@` opens the list of visible Bots and picking one inserts plain text.
  const allBots = useApp((s) => s.bots);
  const mentionCandidates: MentionBot[] = useMemo(() => {
    if (availableBots) return availableBots;
    return Object.values(allBots).filter((candidate) => candidate.slug !== bot.slug);
  }, [availableBots, allBots, bot.slug]);
  const archived = useApp((s) => s.bots[bot.slug]?.mainThreadId !== bot.mainThreadId || (threadId ? !!s.threads[threadId]?.archivedAt : false));
  const isComposing = useRef(false);
  const composingData = useRef("");
  const mentionListId = useId();
  const [mention, setMention] = useState<{ start: number; query: string; index: number } | null>(null);
  /** The exact text the menu was dismissed for with Escape; cleared on the next edit. */
  const mentionDismissed = useRef<string | null>(null);
  const suggestions = useMemo(() => (mention ? mentionSuggestions(mention.query, mentionCandidates) : []), [mention, mentionCandidates]);
  // fork: the bot's other conversations, offered under the bots in its own chat composer (not in a side chat or a room)
  const refsKey = refs.map((ref) => ref.threadId).join(",");
  const chatsFor = useCallback((query: string) => embedded || availableBots ? [] : chatRefOptions(bot, useApp.getState().threads, query, [threadId ?? bot.mainThreadId ?? "", ...refsKey.split(",")]), [bot, threadId, embedded, availableBots, refsKey]);
  const chatSuggestions = useMemo(() => (mention ? chatsFor(mention.query) : []), [mention, chatsFor]);
  const optionCount = suggestions.length + chatSuggestions.length;

  const recomputeMention = useCallback((value: string, cursor: number | null) => {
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
      const total = mentionSuggestions(active.query, mentionCandidates).length + chatsFor(active.query).length; // fork: conversations count too
      const index = previous ? Math.min(previous.index, Math.max(0, total - 1)) : 0;
      return { start: active.start, query: active.query, index };
    });
  }, [archived, mentionCandidates, chatsFor]);

  const mentionCursor = (el: HTMLTextAreaElement, composing: boolean) =>
    mentionCaret(el.value, el.selectionStart, el.selectionEnd, composing ? composingData.current : null);

  const applyMention = useCallback((editFor: (value: string, cursor: number) => { from: number; to: number; insert: string }) => {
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
  }, [setText]);
  const pickMention = useCallback((picked: MentionBot) => applyMention((value, cursor) => mentionEdit(value, cursor, picked)), [applyMention]);
  // fork: a conversation becomes a chip; the typed `@query` leaves the text
  const pickChat = useCallback((picked: ChatRef) => { applyMention(chatMentionEdit); addRef(picked); }, [applyMention, addRef]);
  useEffect(() => {
    focus.onEntry(ta.current);
  }, [draft, focus]);
  const replying = !!replyTo;
  useEffect(() => {
    if (!citeTo) return;
    citeTo.current = (quote) => {
      const el = ta.current, insert = el && citation(el.value, quote);
      if (!el || !insert) return;
      // Like Reply, Cite is the explicit request for the keyboard; the quote lands at the end with the caret after it.
      focus.onPointerDown(el);
      el.focus({ preventScroll: true });
      replaceText(el, { from: el.value.length, to: el.value.length, insert }, setText);
    };
    return () => { citeTo.current = null; };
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

  const t3Voice = useApp((s) => s.runtimeFeatures.voiceTranscription);
  const [transcribing, setTranscribing] = useState(false);
  const starting = useRef(false);
  const mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; activeRec.current?.abort?.(); activeRec.current = null; }; }, []);

  // fork: the "@" and "/" buttons of the wide composer (frame 01); the text commands they stand for are parsed above
  const wideComposer = !mobile && !embedded && !archived;
  const insertAt = () => {
    const el = ta.current;
    if (!el) return;
    el.focus({ preventScroll: true });
    const at = el.selectionStart;
    replaceText(el, { from: at, to: at, insert: "@" }, setText);
    recomputeMention(el.value, el.selectionStart);
  };

  const dictate = async () => {
    if (transcribing || starting.current) return;
    if (listening && activeRec.current) {
      activeRec.current.stop?.();
      activeRec.current = null;
      setListening(false);
      return;
    }
    // Checking T3 and the microphone takes a moment; a second tap then must not start another recording.
    starting.current = true;
    try { await startDictation(); } finally { starting.current = false; }
  };

  const startDictation = async () => {
    const SR = (window as any).SpeechRecognition ?? (window as any).webkitSpeechRecognition;
    const currentLang = voiceLang(readVoiceSettings());
    // A hosted model (OpenAI or Gemini), when chosen in Settings, wins over the browser and T3.
    const cloud = globalThis.MediaRecorder ? await cloudTranscription().catch(() => null) : null;
    if (cloud?.provider === "openai") return dictateLive(currentLang);
    if (cloud?.provider) return dictateRecorded(currentLang, (pcm) => transcribeInCloud(pcm, currentLang), `${PROVIDER_LABELS[cloud.provider]} couldn't transcribe that.`);
    const engine = dictationEngine({ browser: !!SR, t3: t3Voice && !!globalThis.MediaRecorder, preferT3: readVoiceSettings().t3 });
    if (!engine) return toast("Voice input isn't available in this browser");
    if (engine === "t3") {
      const language = speechLanguage(currentLang);
      const problem = await speechStatus().then((status) => speechProblem(status, language), () => "Couldn't reach T3 Code's transcription.");
      if (!problem) return dictateRecorded(currentLang, (pcm) => transcribe(pcm, language), "T3 Code couldn't transcribe that.");
      if (!SR) return toast(problem);
      toast(`${problem} Using the browser's voice input.`);
    }
    const problem = await requestMicrophone();
    if (problem) return toast(problem);
    if (!mounted.current) return;

    const rec = new SR();
    activeRec.current = rec;
    rec.continuous = false;
    rec.interimResults = true;
    rec.lang = currentLang;
    let accumulated = "";
    const baseText = draft.getSnapshot().text;
    let written = baseText;
    rec.onresult = (ev: any) => {
      // Typing or sending while listening wins: stop rather than overwrite the draft or refill it.
      if (draft.getSnapshot().text !== written) {
        if (activeRec.current === rec) activeRec.current = null;
        rec.abort?.();
        setListening(false);
        return;
      }
      const results = Array.from(ev.results ?? []);
      accumulated = results.map((result: any) => result[0]?.transcript || "").join(" ").trim();
      if (accumulated) {
        written = appendDictation(baseText, accumulated, currentLang);
        setText(written);
      }
    };
    rec.onerror = (ev: any) => {
      if (ev.error !== "no-speech" && ev.error !== "aborted") {
        toast(`Voice input error: ${ev.error}`);
      } else if (ev.error === "no-speech" && !accumulated) {
        toast(`Didn't hear anything (${currentLang})`);
      }
    };
    rec.onend = () => {
      if (activeRec.current === rec) activeRec.current = null;
      setListening(false);
    };
    setListening(true);
    try {
      rec.start();
    } catch (e: any) {
      setListening(false);
      activeRec.current = null;
      toast(`Could not start voice input: ${e?.message || e}`);
    }
  };

  /** Streams to OpenAI through the gateway; the text lands in the draft while you speak. */
  const dictateLive = async (currentLang: string) => {
    const problem = await requestMicrophone();
    if (problem) return toast(problem);
    if (!mounted.current) return;
    const target = draft;
    const baseText = target.getSnapshot().text;
    let written = baseText;
    let session: LiveDictation | null = null;
    const handle = {
      // The second tap stops the microphone; the last phrase still arrives, so wait for it.
      stop: () => { setTranscribing(true); session?.stop(); },
      abort: () => session?.cancel(),
    };
    try {
      session = await startLiveDictation({
        lang: currentLang,
        onText: (spoken) => {
          // Typing or sending while dictating wins: stop rather than overwrite the draft.
          if (target.getSnapshot().text !== written) { session?.stop(); return; }
          written = appendDictation(baseText, spoken, currentLang);
          target.setText(written);
        },
        onError: (message) => toast(message),
        onLimit: () => toast("Dictation stopped after 5 minutes."),
        onEnd: () => {
          if (activeRec.current === handle) activeRec.current = null;
          if (mounted.current) { setListening(false); setTranscribing(false); }
        },
      });
    } catch (e: any) { return toast(`Could not start voice input: ${e?.message || e}`); }
    if (!mounted.current) return session.cancel();
    activeRec.current = handle;
    setListening(true);
  };

  /** Records until the second tap, then T3 Code or a hosted model transcribes it and the text joins the draft. */
  const dictateRecorded = async (currentLang: string, transcribeRecording: (pcm: Float32Array) => Promise<string>, failure: string) => {
    const problem = await requestMicrophone();
    if (problem) return toast(problem);
    const target = draft;
    let finished = false;
    const finish = async () => {
      if (finished) return;
      finished = true;
      if (activeRec.current === handle) activeRec.current = null;
      setListening(false);
      setTranscribing(true);
      try {
        const pcm = await recording!.stop();
        if (pcm.length < SPEECH_SAMPLE_RATE / 4) return toast(`Didn't hear anything (${currentLang})`);
        const spoken = await transcribeRecording(pcm);
        if (!spoken) return toast(`Didn't hear anything (${currentLang})`);
        target.setText(appendDictation(target.getSnapshot().text, spoken, currentLang));
      } catch (e: any) {
        toast(e?.message || failure);
      } finally { setTranscribing(false); }
    };
    const handle = { stop: () => void finish(), abort: () => { finished = true; recording?.cancel(); } };
    let recording: Recording | null = null;
    try { recording = await startRecording(() => void finish()); }
    catch (e: any) { return toast(`Could not start voice input: ${e?.message || e}`); }
    if (!mounted.current) return recording.cancel();
    activeRec.current = handle;
    setListening(true);
  };

  return (
    <div className="chat-composer shrink-0 px-5 pb-5">
      <div
        className="composer-content mx-auto w-full max-w-[720px]" /* fork: the boards' 720 px column */
        onDragOver={(e) => e.preventDefault()}
        onDrop={(e) => {
          e.preventDefault();
          if (e.dataTransfer.files.length) addFiles(e.dataTransfer.files);
        }}
      >
        <div ref={shellRef} className="composer-shell relative rounded-[22px] border border-line bg-elevated focus-within:border-line-strong">
          {mention && !archived && optionCount > 0 && (
            <MentionMenu
              id={mentionListId}
              bots={suggestions}
              query={mention.query}
              activeIndex={mention.index}
              onPick={pickMention}
              onHover={(index) => setMention((current) => current ? { ...current, index } : null)}
              extra={<ConversationOptions chats={chatSuggestions} offset={suggestions.length} activeIndex={mention.index} id={mentionListId} onPick={pickChat} onHover={(index) => setMention((current) => current ? { ...current, index } : null)} />}
            />
          )}
          {!embedded && !archived && <BudgetBanner slug={bot.slug} name={bot.name} />}{/* fork */}
          {threadId && !embedded && !archived && <ComposerStatus bot={bot} threadId={threadId} working={working} />}{/* fork */}
          <div className="px-3"><WorkFeedback action={specialSend} /></div>
          {sending && <p role="status" className="px-3 text-[12px] text-muted">Sending…</p>}
          {failed.map((message) => (
            <div key={message.id} role="group" aria-label="Unsent message" className="min-w-0 border-b border-line px-3 py-2 text-[12.5px]">
              <p className="text-danger">Delivery not confirmed</p>
              <p className="max-h-24 overflow-y-auto whitespace-pre-wrap break-words">{parseReply(parseChatRefs(message.text).text).text}</p>
              {message.attachments.map((attachment) => <p key={attachment.id} className="truncate">{attachment.name}</p>)}
              <div className="flex flex-wrap gap-3 pt-1">
                <button disabled={sending} onClick={() => draft.retry(message.id)} aria-label="Retry failed message" className="hover:underline disabled:opacity-50">Retry</button>
                <button disabled={sending || !!text || atts.length > 0 || refs.length > 0} onClick={() => draft.restore(message.id)} aria-label="Edit failed message" className="hover:underline disabled:opacity-50">Edit{(text || atts.length > 0 || refs.length > 0) ? " (clear draft first)" : ""}</button>
                <button onClick={() => draft.discard(message.id)} aria-label="Discard failed message" className="text-muted hover:underline">Discard</button>
              </div>
            </div>
          ))}
          <ComposerChatRefs bot={bot} refs={refs} onRemove={removeRef} />{/* fork */}
          {cameraBlocked && <CameraBlockedNotice onDismiss={() => setCameraBlocked(false)} />}{/* fork: #73 */}
          <PendingAttachments items={atts} onRemove={draft.removeAttachment} vision={{ botName: bot.name, sees: vision.sees, modelName: vision.modelName }} />
          {blind && <BlindModelNotice botName={bot.name} vision={vision} asked={blindAsked} onSendAnyway={() => { setBlindAsked(false); draft.submit(); }} />}{/* fork: #73 */}
          {fresh && freshOn && <div className="composer-reply composer-fresh" role="status"><span>Your next message starts a fresh session. {bot.name} won't see earlier messages, only its memory and files.</span><button type="button" aria-label="Keep the current session" title="Keep the current session" onClick={() => setFresh(false)}><X size={16} aria-hidden="true" /></button></div>}
          {replyTo && <div className="composer-reply"><span title={replyText(replyTo)}>{replyLabel(replyText(replyTo))}</span><button type="button" aria-label="Cancel reply" onClick={() => setReply(null)}><X size={16} aria-hidden="true" /></button></div>}
          {offline && (
            <p className="composer-offline px-3 pt-1.5 text-[11.5px] text-muted">You're offline. Your draft is kept here until the connection is back.</p>
          )}
          <div className={clsx("composer-controls flex items-end gap-1.5 p-1.5", wideComposer && "kin-composer-wide" /* fork */)} data-expanded={replying}>
            <ComposerActions mobile={mobile} onFiles={addFiles} actions={composerActions} resetKey={`${bot.slug}:${threadId ?? ""}`} />
            {mobile && !archived && <CameraButton onFiles={addFiles} onBlocked={() => setCameraBlocked(true)} />}{/* fork: #73 */}
            {wideComposer && <ComposerTools onAt={insertAt} sideChat={sideChatsOn} onFresh={freshOn && !fresh ? startFresh : null} onPrefix={(prefix) => { setText(prefix + text); ta.current?.focus({ preventScroll: true }); }} />}{/* fork */}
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
              onSelect={(e) => recomputeMention(e.currentTarget.value, mentionCursor(e.currentTarget, isComposing.current))}
              onChange={(e) => {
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
                    setMention((current) => current ? { ...current, index: (current.index + 1) % optionCount } : null);
                    return;
                  }
                  if (e.key === "ArrowUp") {
                    e.preventDefault();
                    setMention((current) => current ? { ...current, index: (current.index - 1 + optionCount) % optionCount } : null);
                    return;
                  }
                  if (e.key === "Enter" || e.key === "Tab") {
                    e.preventDefault();
                    const picked = suggestions[mention.index], chat = chatSuggestions[mention.index - suggestions.length]; // fork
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
              placeholder={embedded ? "Ask on the side" : placeholder ?? `Ask ${bot.name}`}
              // fork: kin-composer-input keeps a long hint ("Reply to Notas Fiscais IBS…") on one line (fork.css)
              className="kin-composer-input scroll-thin max-h-[120px] min-h-9 min-w-0 flex-1 resize-none bg-transparent px-1.5 py-[7px] text-[14px] leading-[22px] outline-none placeholder:text-faint"
            />
            {!inVoiceChat && <IconButton onClick={dictate} aria-pressed={listening} aria-busy={transcribing} disabled={transcribing} className={clsx("composer-dictate size-9", listening ? "bg-danger text-white hover:bg-danger hover:text-white animate-pulse" : "bg-hover text-muted")} title={transcribing ? "Transcribing…" : "Start voice input"} aria-label={transcribing ? "Transcribing" : `Start voice input (${voiceLang(settings)})`}>
              {transcribing ? <Spinner /> : <Mic size={16} />}
            </IconButton>}
            {threadId && <ComposerRunAction threadId={threadId} working={working} hasDraft={!!text.trim() || atts.length > 0} inVoiceChat={inVoiceChat || embedded} onVoiceChat={onVoiceChat} stopInStatus={!embedded && !archived} />}
            {(text.trim() || atts.length > 0 || !embedded) /* fork: the frames keep ↑ in place, disabled while there is nothing to send */ && <IconButton onClick={submit} aria-label="Send" disabled={!(text.trim() || atts.length > 0) || offline || sending || specialSend.disabled || atts.some((item) => item.state === "uploading")} className="size-9 bg-pill text-pill-fg hover:bg-pill hover:text-pill-fg hover:opacity-90" title={offline ? "You're offline. Reconnect to send." : "Send"}>
              <ArrowUp size={17} />
            </IconButton>}
          </div>
        </div>
      </div>
    </div>
  );
}

/** A receipt clears the draft, but only work state decides whether Stop disappears. */
// fork: `stopInStatus`, Stop is in the composer's status line
function ComposerRunAction({ threadId, working, hasDraft, inVoiceChat, onVoiceChat, stopInStatus }: { threadId: string; working: boolean; hasDraft: boolean; inVoiceChat: boolean; onVoiceChat: () => void; stopInStatus: boolean }) {
  const running = useThreadRunning(threadId, working);
  if (running) return stopInStatus ? null : <StopAllButton threadId={threadId} working={working} />; // fork: Stop lives in the composer's status line
  if (hasDraft || inVoiceChat) return null;
  return <IconButton onClick={onVoiceChat} className="size-9 bg-pill text-pill-fg hover:bg-pill hover:text-pill-fg hover:opacity-90" title="Start voice chat"><AudioLines size={17} /></IconButton>;
}
