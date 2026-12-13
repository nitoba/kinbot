import { useEffect, useId, useMemo, useRef, useState } from "react";
import {
  AudioLinesIcon,
  CheckIcon,
  CircleXIcon,
  EyeOffIcon,
  HourglassIcon,
  RotateCwIcon,
  SearchIcon,
  SendIcon,
  SparklesIcon,
  WifiOffIcon,
} from "../icons";
import clsx from "clsx";
import { Avatar } from "./Avatar";
import { ShareLinkCard, ShareProblems, ShareTiles } from "./ShareParts";
import { Modal, Pill, Spinner } from "./ui";
import { openDialog, selectThread, toast, useApp } from "../store";
import { comparePinnedBots } from "../lib/botRoles";
import { readShareRecipients, recentShareBots, rememberShareRecipient } from "../lib/shareRecent";
import { sendShare, ShareTranscribeError, ShareUploadError, type ShareProgress } from "../lib/shareSend";
import { ShimmerText } from "./kinbot/Shimmer";
import { cancelQueuedShare, onQueuedShareSent, queuedShare, queueShare } from "../lib/shareQueue";
import { classifyShareFiles, describeShareCount, filesToSend, totalSize } from "../lib/shareFiles";
import {
  browserShareStorage,
  discardShare,
  readShare,
  shareBase,
  shareMessage,
  type SharePayload,
} from "../lib/shareTarget";
import { botModelSelection, useBotVision } from "../lib/useBotVision";
import { botVision } from "../lib/vision";
import type { Bot } from "../lib/types";
import "./share-sheet.css";
import { t } from "../lib/i18n";
import { foldIncludes } from "../../../shared/fold.mts";

type ShareState =
  | { status: "loading" }
  | { status: "error" }
  | { status: "unavailable" }
  | { status: "ready"; payload: SharePayload; files: (File | null)[] };

const NOTE_LIMIT = 2_000;
/** Up to this many Bots are one list; more get shortcuts and a search. */
const FLAT_ROSTER = 6;
/** The sheet slides down this long before it is gone; with reduced motion it just goes. */
const LEAVE_MS = 180;

const reducedMotion = () =>
  typeof window !== "undefined" && window.matchMedia?.("(prefers-reduced-motion: reduce)").matches === true;

function useOnline() {
  const offline = useApp((s) => s.offline);
  const [browserOffline, setBrowserOffline] = useState(
    () => typeof navigator !== "undefined" && navigator.onLine === false,
  );
  useEffect(() => {
    const update = () => setBrowserOffline(navigator.onLine === false);
    window.addEventListener("online", update);
    window.addEventListener("offline", update);
    return () => {
      window.removeEventListener("online", update);
      window.removeEventListener("offline", update);
    };
  }, []);
  return !(offline || browserOffline);
}

/**
 * "Send to a bot" (issue #73, boards `21 · Share`): what another app shared, who gets it, a message, then Send.
 * Sending posts a separate message, so the chosen Bot's own composer draft is left alone.
 */
export function ShareDialog({ shareId }: { shareId: string }) {
  const bots = useApp((s) => s.bots);
  const threads = useApp((s) => s.threads);
  const providers = useApp((s) => s.providers);
  const online = useOnline();
  const [share, setShare] = useState<ShareState>({ status: "loading" });
  const [attempt, setAttempt] = useState(0);
  const [query, setQuery] = useState("");
  const [choice, setChoice] = useState<string | null>(() => queuedShare(shareId)?.slug ?? null);
  const [note, setNote] = useState(() => queuedShare(shareId)?.note ?? "");
  const [plain, setPlain] = useState<ReadonlySet<number>>(() => new Set(queuedShare(shareId)?.plain ?? []));
  const [sending, setSending] = useState(false);
  const [leaving, setLeaving] = useState(false);
  const [error, setError] = useState("");
  const [failedIndex, setFailedIndex] = useState<number | null>(null);
  const [uploads, setUploads] = useState<Record<number, number>>({});
  const [queued, setQueued] = useState(() => queuedShare(shareId) !== null);
  const [switching, setSwitching] = useState(false);
  // (#298) A shared audio is written down before it goes; when it can't be, the sheet says why.
  const [transcribing, setTranscribing] = useState(false);
  const [voiceProblem, setVoiceProblem] = useState<ShareTranscribeError | null>(null);
  const busy = useRef(false);
  const progress = useRef<ShareProgress | null>(null);
  const recipients = useMemo(() => readShareRecipients(), []);
  const recent = useMemo(() => recentShareBots({ bots, threads, recipients }), [bots, threads, recipients]);
  const available = useMemo(
    () =>
      Object.values(bots)
        .filter((bot) => !bot.hidden)
        .sort((a, b) => comparePinnedBots(a, b) || a.name.localeCompare(b.name)),
    [bots],
  );
  const matches = useMemo(() => {
    const needle = query.trim();
    if (!needle) return available;
    return available.filter((bot) => foldIncludes(`${bot.name} ${bot.label ?? ""} ${bot.section ?? ""}`, needle));
  }, [available, query]);
  // Each Bot is listed once. With a few Bots (the boards' four) they are one list, the recent ones first, and nothing to
  // search. With more, the shortcuts are the recent Bots (hidden while searching, when every match shows) and the rest of the
  // roster follows them, so a Bot that is a shortcut isn't offered, and checked, a second time below.
  const flat = available.length <= FLAT_ROSTER;
  const searching = !flat && query.trim().length > 0;
  const shortcuts = flat || searching ? [] : recent;
  const others = flat
    ? [...recent, ...available.filter((bot) => !recent.includes(bot))]
    : matches.filter((bot) => !shortcuts.some((shortcut) => shortcut.slug === bot.slug));
  const othersTitle = shortcuts.length > 0 ? t("share.moreBots") : t("share.allBots");
  const chosen = available.find((bot) => bot.slug === choice) ?? null;
  const noteId = useId();
  const vision = useBotVision(chosen);

  useEffect(() => {
    let live = true;
    setShare({ status: "loading" });
    readShare(browserShareStorage(), shareBase(location.href), shareId).then(
      (result) => {
        if (live)
          setShare(
            result.state === "ready"
              ? { status: "ready", payload: result.payload, files: result.files }
              : { status: "unavailable" },
          );
      },
      () => {
        if (live) setShare({ status: "error" });
      },
    );
    return () => {
      live = false;
    };
  }, [shareId, attempt]);

  // A queued share that the reconnect pass has sent is done: nothing is left to ask.
  useEffect(
    () =>
      onQueuedShareSent((id) => {
        if (id === shareId) openDialog(null);
      }),
    [shareId],
  );

  const states = useMemo(
    () => (share.status === "ready" ? classifyShareFiles(share.payload, share.files) : []),
    [share],
  );
  const sendable = useMemo(() => filesToSend(states, plain), [states, plain]);
  const sendableKey = sendable.map((file) => file.name).join("\n");
  useEffect(() => {
    // A different Bot may be on a different machine, and a different selection is a different upload: start again.
    progress.current = share.status === "ready" ? { files: sendable, uploaded: [], next: 0 } : null;
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `sendable` is read through its key
  }, [share, choice, sendableKey]);

  // The Bot shared to last comes first; with no history, the Bot used last. One Bot is preselected.
  useEffect(() => {
    setChoice((current) => {
      if (current && available.some((bot) => bot.slug === current)) return current;
      return recent[0]?.slug ?? (available.length === 1 ? available[0].slug : null);
    });
  }, [available, recent]);

  const close = () => {
    if (!busy.current) openDialog(null);
  };
  const pictures = states.some((state) => state.picture && state.file && sendable.includes(state.file));
  const text = share.status === "ready" ? shareMessage(share.payload, note) : "";
  const count = describeShareCount(states, sendable);
  const blind = !!chosen && pictures && !vision.sees;
  const canSend = !!chosen && !sending && !queued && (text.trim().length > 0 || sendable.length > 0);

  const leave = () => {
    if (reducedMotion()) {
      openDialog(null);
      return;
    }
    setLeaving(true);
    window.setTimeout(() => openDialog(null), LEAVE_MS);
  };

  const send = () => deliver(true);
  const deliver = async (words: boolean) => {
    if (busy.current || !chosen || share.status !== "ready") return;
    // Files can't go up with no connection: they stay in the cache, and the first pass once it is back sends them.
    if (!online && sendable.length > 0) {
      try {
        queueShare({ id: share.payload.id, slug: chosen.slug, note, plain: [...plain] });
        setQueued(true);
        setError("");
      } catch (cause) {
        setError(cause instanceof Error ? cause.message : t("share.queueFailed"));
      }
      return;
    }
    busy.current = true;
    setSending(true);
    setError("");
    setFailedIndex(null);
    setVoiceProblem(null);
    setUploads({});
    const queuedText = !online;
    const state = progress.current ?? { files: sendable, uploaded: [], next: 0 };
    progress.current = state;
    const indexes = states.flatMap((item) => (item.file && sendable.includes(item.file) ? [item.index] : []));
    state.onProgress = (position, fraction) => setUploads((current) => ({ ...current, [indexes[position]]: fraction }));
    state.onTranscribing = setTranscribing;
    try {
      await sendShare({
        bot: chosen,
        payload: share.payload,
        note,
        messageId: share.payload.id,
        progress: state,
        words,
      });
      rememberShareRecipient(chosen.slug);
      await discardShare(browserShareStorage(), shareBase(location.href), share.payload.id).catch(() => {});
      const bot = chosen;
      toast(
        queuedText
          ? t("share.queuedFor", { name: bot.name })
          : count
            ? t("share.sentCountTo", { what: count, name: bot.name })
            : t("share.sentTo", { name: bot.name }),
        queuedText || !bot.mainThreadId
          ? null
          : { href: "#", label: t("share.openChat"), open: () => selectThread(bot, bot.mainThreadId!) },
      );
      leave();
    } catch (cause) {
      if (cause instanceof ShareUploadError) setFailedIndex(indexes[cause.index] ?? null);
      if (cause instanceof ShareTranscribeError) setVoiceProblem(cause);
      setError(
        cause instanceof ShareUploadError || cause instanceof ShareTranscribeError
          ? ""
          : cause instanceof Error && cause.message
            ? cause.message
            : t("share.sendFailed"),
      );
      if (cause instanceof ShareUploadError)
        setUploads((current) => {
          const next = { ...current };
          delete next[indexes[cause.index]];
          return next;
        });
    } finally {
      busy.current = false;
      setSending(false);
    }
  };

  const cancelQueue = () => {
    cancelQueuedShare(shareId);
    setQueued(false);
  };
  const togglePlain = (index: number) =>
    setPlain((current) => {
      const next = new Set(current);
      if (!next.delete(index)) next.add(index);
      return next;
    });
  const switchModel = async () => {
    setSwitching(true);
    try {
      await vision.switchModel();
    } catch {
      setError(t("share.switchFailed"));
    } finally {
      setSwitching(false);
    }
  };

  const state = useApp.getState();
  const subtitle = (bot: Bot) => {
    const parts: string[] = [];
    const sees = botVision(botModelSelection(state, bot), providers);
    if (pictures && !sees.sees)
      return {
        text: sees.modelName ? t("share.cantSeeModel", { model: sees.modelName }) : t("share.cantSee"),
        warn: true,
      };
    if (bot.primary) parts.push(t("share.mainBot"));
    else if (bot.label && bot.label !== bot.name) parts.push(bot.label);
    if (pictures) parts.push(parts.length ? t("share.seesImagesLower") : t("share.seesImages"));
    return { text: parts.join(" · "), warn: false };
  };

  const row = (bot: Bot, compact = false) => {
    const line = subtitle(bot);
    return (
      <button
        key={bot.slug}
        type="button"
        aria-pressed={choice === bot.slug}
        disabled={sending || queued}
        onClick={() => setChoice(bot.slug)}
        className="share-bot-row"
      >
        <Avatar shape={bot.shape} color={bot.color} picture={bot.avatarImage} size={compact ? 30 : 28} state="idle" />
        <span className="min-w-0 flex-1">
          <span className="block truncate text-[15px] font-medium text-fg">{bot.name}</span>
          {line.text ? (
            <span className={clsx("block truncate text-[12.5px]", line.warn ? "share-warn-text" : "text-muted")}>
              {line.text}
            </span>
          ) : null}
        </span>
        {choice === bot.slug && <CheckIcon size={18} aria-hidden="true" className="share-check shrink-0" />}
      </button>
    );
  };

  const ready = share.status === "ready" ? share : null;
  const kind = !ready ? "" : count || (ready.payload.url ? t("share.kindLink") : t("share.kindText"));
  const sendLabel = !chosen
    ? t("share.send")
    : count
      ? t("share.sendCountTo", { what: count, name: chosen.name })
      : t("share.sendTo", { name: chosen.name });
  return (
    <Modal
      title={t("share.title")}
      onClose={close}
      className={clsx("share-sheet", leaving && "is-leaving")}
      headerActions={kind ? <span className="share-kind">{kind}</span> : undefined}
    >
      <div className="share-body">
        {share.status === "loading" && (
          <div role="status" className="grid place-items-center py-10 text-[13px] text-muted">
            <Spinner size={18} />
          </div>
        )}
        {share.status === "unavailable" && (
          <p role="status" className="py-8 text-center text-[13.5px] text-muted">
            {t("share.unavailable")}
          </p>
        )}
        {share.status === "error" && (
          <div className="grid place-items-center gap-3 py-8 text-center">
            <p role="alert" className="text-[13.5px] text-muted">
              {t("share.openFailed")}
            </p>
            <Pill variant="soft" onClick={() => setAttempt((value) => value + 1)}>
              {t("share.tryAgain")}
            </Pill>
          </div>
        )}
        {ready && (
          <>
            <div className="share-preview">
              {ready.payload.text && ready.payload.text !== ready.payload.title && (
                <p className="share-text">{ready.payload.text}</p>
              )}
              {ready.payload.title && !ready.payload.url && <div className="share-title">{ready.payload.title}</div>}
              <ShareTiles states={states} plain={plain} progress={uploads} failedIndex={failedIndex} />
              {states.length > 4 && sendable.length > 0 && (
                <p className="share-caption">
                  {count} · {totalSize(sendable)}
                </p>
              )}
              <ShareLinkCard payload={ready.payload} />
            </div>
            <ShareProblems states={states} plain={plain} bot={chosen?.name ?? ""} onToggle={togglePlain} />
            {failedIndex !== null && states[failedIndex] && (
              <div role="alert" className="share-problem is-error">
                <CircleXIcon size={16} aria-hidden="true" />
                <span className="min-w-0 flex-1">
                  {t("share.uploadFailed", { name: states[failedIndex].meta.name })}
                </span>
                <Pill variant="soft" className="share-problem-action" onClick={send} disabled={sending}>
                  <RotateCwIcon size={14} aria-hidden="true" />
                  {t("share.tryAgain")}
                </Pill>
              </div>
            )}
            {transcribing && (
              <p role="status" className="share-problem" data-share-transcribing>
                <AudioLinesIcon size={16} aria-hidden="true" />
                <ShimmerText>{t("vn.shareTranscribing")}</ShimmerText>
              </p>
            )}
            {voiceProblem && (
              <div role="alert" className="share-problem is-error" data-share-voice-failed>
                <CircleXIcon size={16} aria-hidden="true" />
                <span className="min-w-0 flex-1">{voiceProblem.message}</span>
                <Pill variant="soft" className="share-problem-action" onClick={send} disabled={sending}>
                  <RotateCwIcon size={14} aria-hidden="true" />
                  {t("share.tryAgain")}
                </Pill>
                <Pill
                  variant="ghost"
                  className="share-problem-action"
                  onClick={() => void deliver(false)}
                  disabled={sending}
                >
                  {t("vn.shareWithout")}
                </Pill>
              </div>
            )}
            {blind && chosen && (
              <div role="status" className="share-problem is-warn share-blind">
                <EyeOffIcon size={16} aria-hidden="true" />
                <span className="min-w-0 flex-1">
                  {vision.modelName
                    ? t("share.blindModel", { name: chosen.name, model: vision.modelName })
                    : t("share.blind", { name: chosen.name })}
                </span>
                {vision.offer && (
                  <Pill variant="soft" className="share-problem-action" onClick={switchModel} disabled={switching}>
                    {switching ? <Spinner /> : <SparklesIcon size={14} aria-hidden="true" />}
                    <span className="block min-w-0 truncate">{t("share.useModel", { model: vision.offer.name })}</span>
                  </Pill>
                )}
              </div>
            )}
            <section className="share-section">
              <h2 className="share-section-title">{t("share.who")}</h2>
              {flat && available.length > 0 && (
                <div role="group" aria-label={t("share.bots")} className="share-bots">
                  {others.map((bot, index) => row(bot, index < recent.length))}
                </div>
              )}
              {shortcuts.length > 0 && (
                <div role="group" aria-label={t("share.recentBots")} className="share-bots">
                  {shortcuts.map((bot) => row(bot, true))}
                </div>
              )}
              {/* With only a few Bots the shortcuts already are all of them, and there is nothing left to list or search */}
              {!flat && (
                <>
                  {shortcuts.length > 0 && <h3 className="share-section-sub">{othersTitle}</h3>}
                  <div className="share-search">
                    <SearchIcon size={16} aria-hidden="true" />
                    <input
                      type="search"
                      aria-label={t("share.searchBots")}
                      placeholder={t("share.searchBots")}
                      value={query}
                      onChange={(event) => setQuery(event.target.value)}
                      disabled={sending || queued}
                    />
                  </div>
                  {others.length === 0 ? (
                    <p role="status" className="py-4 text-center text-[13px] text-muted">
                      {t("share.noMatch")}
                    </p>
                  ) : (
                    <div role="group" aria-label={othersTitle} className="share-bots">
                      {others.map((bot) => row(bot))}
                    </div>
                  )}
                </>
              )}
              {available.length === 0 && (
                <div className="grid place-items-center gap-3 py-6 text-center">
                  <p className="text-[13.5px] text-muted">{t("share.noBots")}</p>
                  <Pill variant="soft" onClick={() => openDialog("new-bot")}>
                    {t("share.createBot")}
                  </Pill>
                </div>
              )}
            </section>
            {error && (
              <p role="alert" className="share-error">
                {error}
              </p>
            )}
          </>
        )}
      </div>
      {ready && available.length > 0 && (
        <div className="share-footer">
          {!online && (
            <p role="status" className="share-offline">
              <WifiOffIcon size={16} aria-hidden="true" />
              {sendable.length > 0
                ? chosen
                  ? t("share.offlineFilesTo", { what: count, name: chosen.name })
                  : t("share.offlineFiles", { what: count })
                : chosen
                  ? t("share.offlineTo", { name: chosen.name })
                  : t("share.offline")}
            </p>
          )}
          <label htmlFor={noteId} className="sr-only">
            {t("share.note")}
          </label>
          <textarea
            id={noteId}
            aria-label={t("share.note")}
            className="share-note"
            placeholder={t("share.notePlaceholder")}
            rows={2}
            maxLength={NOTE_LIMIT}
            value={note}
            disabled={sending || queued}
            onChange={(event) => setNote(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
                event.preventDefault();
                void send();
              }
            }}
          />
          {queued && chosen ? (
            <div className="share-queued" role="status">
              <HourglassIcon size={16} aria-hidden="true" />
              <span className="min-w-0 flex-1">{t("share.queuedFor", { name: chosen.name })}</span>
              <Pill variant="soft" onClick={cancelQueue}>
                {t("share.cancel")}
              </Pill>
            </div>
          ) : (
            <Pill
              className={clsx("share-send", blind && "is-warn")}
              onClick={send}
              disabled={!canSend}
              aria-busy={sending || undefined}
            >
              {sending ? <Spinner /> : <SendIcon size={16} aria-hidden="true" />}
              {blind ? t("share.sendAnyway", { label: sendLabel }) : sendLabel}
            </Pill>
          )}
        </div>
      )}
    </Modal>
  );
}
