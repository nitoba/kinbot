// The Browser view (#119): T3's own browser, streamed live, with T3's controls, wherever it is shown. The card in the chat,
// the right panel, the floating player, the separate window and the full screen are this one component in a mode; it holds the
// tabs, the stream, who has control, the Stop confirm and the states of the sheet. Its pieces: BrowserChrome (tabs, toolbar),
// BrowserStage (what stands over the picture), BrowserBar (control, the action line, Stop) and BrowserTimeline.
import { useEffect, useEffectEvent, useRef, useState, type ReactNode } from "react";
import { botColor } from "../../lib/character";
import { actionOf, domainOf, type BrowserAction } from "../../lib/kinbot/browserActions";
import { browserStatus, recTimer } from "../../lib/kinbot/browserState";
import { initialStream, type StreamState } from "../../lib/kinbot/browserStream";
import { markPrivacySeen, seenPrivacy } from "../../lib/kinbot/browserPlace";
import {
  browserHttpUrl,
  closeBrowser,
  confirmClearProfile,
  openBrowser,
  prepareClearProfile,
  type ClearOffer,
} from "../../lib/previewApi";
import { threadClient, threadTarget } from "../../lib/t3";
import { t3AppLink } from "../../lib/botThreads";
import { useApp } from "../../store";
import { stopThreadCommand } from "../RunControls";
import { useWorkCommand } from "../../lib/runtimeApi";
import { ComputerScreen, useBrowser, type ComputerControl, type ScreenApi } from "../Computer";
import type { Bot } from "../../lib/types";
import { BrowserBar, type BarVariant, type StopPhase } from "./BrowserBar";
import { BrowserOverlays } from "./BrowserStage";
import { BrowserTabs, BrowserToolbar, ClearProfileConfirm } from "./BrowserChrome";
import { BrowserTimeline, TimelineSheet } from "./BrowserTimeline";
import { useBrowserWork } from "./useBrowserWork";
import { useNow } from "./WorkLog";
import { t } from "../../lib/i18n";

export type BrowserMode = "card" | "panel" | "floating" | "window" | "full";

const BAR: Record<BrowserMode, BarVariant> = {
  card: "card",
  panel: "panel",
  floating: "floating",
  window: "full",
  full: "full",
};

/** Frames stop while the view is off screen or its tab is hidden, and start again when it is back (the sheet: "Paused"). */
function useWatching(root: React.RefObject<HTMLElement | null>, off: boolean) {
  const [visible, setVisible] = useState(true);
  const [shown, setShown] = useState(() => typeof document === "undefined" || document.visibilityState !== "hidden");
  useEffect(() => {
    const el = root.current;
    if (!el || off || typeof IntersectionObserver === "undefined") return;
    const observer = new IntersectionObserver(
      (entries) => {
        const last = entries.at(-1);
        if (last) setVisible(last.isIntersecting);
      },
      { threshold: 0.05 },
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, [root, off]);
  useEffect(() => {
    const change = () => setShown(document.visibilityState !== "hidden");
    document.addEventListener("visibilitychange", change);
    return () => document.removeEventListener("visibilitychange", change);
  }, []);
  return !(visible && shown);
}

function download(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  document.body.append(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}
const stamp = () => new Date().toISOString().replace(/[:T]/g, "-").slice(0, 19);

export function BrowserView({
  bot,
  threadId,
  runId,
  mode,
  phone = false,
  headerActions,
  onTimeline,
  title,
  className,
}: {
  bot: Bot;
  threadId: string;
  runId?: string | null;
  mode: BrowserMode;
  phone?: boolean;
  /** The icons of the place the view is in (move it, expand it, close it). */
  headerActions?: ReactNode;
  /** The Timeline button, when the place has none beside it (the card opens the full screen). */
  onTimeline?: () => void;
  /** A heading for places with no tab strip (the floating player). */
  title?: ReactNode;
  className?: string;
}) {
  const root = useRef<HTMLDivElement>(null);
  const api = useRef<ScreenApi | null>(null);
  const { state, refresh } = useBrowser(threadId);
  const work = useBrowserWork(threadId, runId);
  const [tabId, setTabId] = useState<string | null>(null);
  const [controlKey, setControlKey] = useState<string | null>(null);
  const [stream, setStream] = useState<StreamState>(initialStream);
  const [, setOwnership] = useState<ComputerControl | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [zoom, setZoom] = useState(1);
  const [device, setDevice] = useState(false);
  // The full screen and the window show the timeline beside the picture; a phone opens it as a sheet.
  const [timeline, setTimeline] = useState(!phone && (mode === "full" || mode === "window"));
  const [stopPhase, setStopPhase] = useState<"idle" | "confirm">("idle");
  const [seen, setSeen] = useState(seenPrivacy);
  const [attempt, setAttempt] = useState(0);
  const [clearing, setClearing] = useState<{ offer: ClearOffer | null; busy: boolean; error: string | null } | null>(
    null,
  );
  const index = state.kind === "loading" ? null : state.index;
  const tabs = index?.tabs.filter((tab) => tab.runtime === "server") ?? [];
  // The tab on show: the one picked, else the one on the page the Bot last opened, else the newest.
  const tab =
    tabs.find((entry) => entry.tabId === tabId) ??
    (work.run?.domain ? tabs.find((entry) => domainOf(entry.url) === work.run?.domain) : undefined) ??
    tabs.at(-1);
  const streamKey = tab ? JSON.stringify([threadId, index?.serverEpoch, tab.tabId, tab.profileId]) : null;
  const interactive = streamKey !== null && controlKey === streamKey && state.kind === "ready";
  const name = bot.name;
  const accent = botColor(bot.color);
  // T3 Code's desktop app may draw the tab in its own window: then the way to a picture goes through T3 Code.
  const local = useApp((app) => app.machines?.find((machine) => machine.local)?.environmentId);
  const target = threadTarget(threadId);
  const t3Environment = target.environmentId ?? local;
  const coarse = typeof window !== "undefined" && window.matchMedia?.("(pointer: coarse)").matches === true;
  const t3Link = t3Environment ? t3AppLink(t3Environment, target.threadId, coarse) : null;
  const off = useWatching(root, mode === "full" || mode === "window");
  const stop = useWorkCommand(`${threadId}:${work.run?.runId ?? ""}`);
  const stopState: StopPhase =
    stopPhase === "idle" ? "idle" : stop.state === "sending" ? "sending" : stop.state === "error" ? "error" : "confirm";
  const phoneLike = phone || mode === "floating";

  // A new conversation, tab or server run starts without a claim on control.
  const scope = `${streamKey}|${state.kind}`;
  // Once T3 says this device can't operate, it stays read-only until the page reloads.
  const [noOperate, setNoOperate] = useState(false);
  const [claimScope, setClaimScope] = useState(scope);
  if (claimScope !== scope) {
    setClaimScope(scope);
    setControlKey(null);
    setOwnership(null);
  }
  // A page that opens a popup gets its tab shown.
  const [handledPopup, setHandledPopup] = useState<string | null>(null);
  if (stream.popup && stream.popup !== handledPopup) {
    setHandledPopup(stream.popup);
    setTabId(stream.popup);
  }
  const listAgain = useEffectEvent(() => void refresh());
  useEffect(() => {
    if (stream.popup) listAgain();
  }, [stream.popup]);
  const live = stream.link === "live" || stream.link === "reconnecting";
  const link = !tab
    ? state.kind === "error"
      ? "failed"
      : state.kind === "loading"
        ? "connecting"
        : "gone"
    : stream.link;
  const recordingLocal = useRecorder(api);
  const now = useNow(!!recordingLocal.since || !!work.run?.recordingSince);
  const rec = recTimer(recordingLocal.since ?? work.run?.recordingSince ?? null, now);
  const status = browserStatus({
    link,
    control: tab ? stream.control : null,
    readOnly: noOperate,
    paused: off,
    working: work.working,
    ended: work.ended,
    recording: rec,
    name,
  });
  const line: BrowserAction | null = actionOf(work.actions);
  const count = work.actions.reduce((sum, entry) => sum + entry.count, 0);
  // A download is the action line until the Bot does something else.
  const [seenDownload, setSeenDownload] = useState<{ id: string; count: number } | null>(null);
  if (stream.download && seenDownload?.id !== stream.download.id) setSeenDownload({ id: stream.download.id, count });
  const downloadNow =
    stream.download && seenDownload?.id === stream.download.id && seenDownload.count === count ? stream.download : null;

  const take = () => {
    setOwnership(null);
    setControlKey(streamKey);
  };
  const release = () => {
    setControlKey(null);
    setOwnership(null);
  };
  const send = (message: Record<string, unknown>) => api.current?.send(message) ?? false;
  const open = async () => {
    if (pending) return;
    setPending(true);
    setError(null);
    release();
    try {
      const opened = await openBrowser(threadId, tab?.profileId ?? undefined);
      setTabId(opened.tabId);
      await refresh();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : t("bviewUi.openFailed"));
    } finally {
      setPending(false);
    }
  };
  const close = async (id: string) => {
    if (pending) return;
    setPending(true);
    setError(null);
    release();
    try {
      await closeBrowser(threadId, id);
      await refresh();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : t("bviewUi.closeFailed"));
    } finally {
      setPending(false);
    }
  };
  const navigate = (value: string) => {
    try {
      const next = new URL(value.includes(":") ? value.trim() : `https://${value.trim()}`);
      if (!["http:", "https:"].includes(next.protocol) || next.href.length > 2048 || next.username || next.password)
        throw new Error("bad");
      return send({ type: "navigate", url: next.href }) ? null : t("words.takeBefore");
    } catch {
      return t("words.httpOnly");
    }
  };
  const resizeTo = (size: { width: number; height: number } | null) => {
    const box = root.current?.querySelector<HTMLElement>(".kin-bv-stage");
    const fit = size ?? (box ? { width: Math.round(box.clientWidth), height: Math.round(box.clientHeight) } : null);
    if (fit) send({ type: "resize", width: fit.width, height: fit.height });
  };
  const shot = async () => {
    const blob = await api.current?.screenshot();
    if (blob) download(blob, `kinbot-browser-${stamp()}.png`);
  };
  const confirmStop = async () => {
    const ok = await stop.send(stopThreadCommand(threadId));
    if (ok) {
      release();
      setStopPhase("idle");
    }
  };
  // Two steps through the gateway: it names the profile the tab really uses (and whether it is shared), then clears it with the token.
  const askToClear = async () => {
    if (!tab) return;
    setClearing({ offer: null, busy: false, error: null });
    try {
      setClearing({ offer: await prepareClearProfile(threadId, tab.tabId), busy: false, error: null });
    } catch (cause) {
      setClearing({
        offer: null,
        busy: false,
        error: cause instanceof Error ? cause.message : t("bviewUi.profileFailed"),
      });
    }
  };
  const clear = async (typed: string) => {
    if (!tab || !clearing?.offer) return;
    const { offer } = clearing;
    setClearing({ offer, busy: true, error: null });
    try {
      await confirmClearProfile(threadId, tab.tabId, offer.token, typed);
      setClearing(null);
    } catch (cause) {
      setClearing({ offer, busy: false, error: cause instanceof Error ? cause.message : t("bviewUi.clearFailed") });
    }
  };

  const openTimeline = () => (onTimeline ? onTimeline() : setTimeline((value) => !value));
  const holder = status.holder;
  const readOnlyHint = noOperate ? t("bviewUi.watchOnly") : null;
  const level = phone ? "compact" : mode === "panel" ? "basic" : "full";
  const showTimelineColumn = (mode === "full" || mode === "window") && !phone && timeline;
  const timelineNode = (
    <BrowserTimeline actions={work.actions} name={name} threadId={threadId} showNote={mode !== "card"} />
  );

  return (
    <div
      ref={root}
      className={["kin-browser", className].filter(Boolean).join(" ")}
      data-mode={mode}
      data-phone={phone ? "" : undefined}
      data-control={holder === "you" ? "" : undefined}
      data-link={link}
      style={{ "--bv-accent": accent } as React.CSSProperties}
      onKeyDownCapture={(event) => {
        if (holder === "you" && event.shiftKey && event.key === "Escape") {
          event.preventDefault();
          event.stopPropagation();
          release();
        }
      }}
    >
      <div className="kin-bv-frame">
        {mode === "floating" ? (
          <header className="kin-bv-head">
            <span className="kin-bv-live">
              {status.pill && (
                <span className="kin-bv-pill" data-tone={status.pill.tone} role="status">
                  <i aria-hidden="true" />
                  {status.pill.label}
                </span>
              )}
            </span>
            <span className="kin-bv-title">{title ?? tab?.title ?? t("words.botBrowser", { name })}</span>
            {headerActions}
          </header>
        ) : (
          <BrowserTabs
            tabs={tabs}
            tab={tab}
            pending={pending}
            canClose={!phone && tabs.length > 0}
            onSelect={(id) => {
              release();
              setTabId(id);
            }}
            onNew={() => void open()}
            onClose={(id) => void close(id)}
            pill={status.pill}
            actions={headerActions}
          />
        )}
        {mode !== "floating" && (
          <BrowserToolbar
            tab={tab}
            canAct={holder === "you"}
            zoom={zoom}
            onZoom={setZoom}
            device={device}
            onDevice={() => setDevice((value) => !value)}
            onDeviceSize={resizeTo}
            recording={!!recordingLocal.since}
            onRecord={recordingLocal.toggle}
            onShot={() => void shot()}
            send={send}
            onNavigate={navigate}
            onClearProfile={() => void askToClear()}
            level={level}
          />
        )}
        <div className="kin-bv-stage" data-phone={phoneLike ? "" : undefined}>
          {phone && mode === "card" && onTimeline && (
            <button
              type="button"
              className="kin-bv-open"
              aria-label={t("bviewUi.fullScreen", { name })}
              onClick={onTimeline}
            />
          )}
          {tab && streamKey ? (
            <ComputerScreen
              key={`${streamKey}:${interactive}:${attempt}`}
              threadId={threadId}
              tabId={tab.tabId}
              url={tab.url}
              interactive={interactive}
              use={mode === "floating" ? "thumb" : undefined}
              bare
              pad={phone && interactive}
              paused={off}
              zoom={zoom}
              api={api}
              onStream={setStream}
              onControl={(control) => {
                setOwnership(control);
                if (interactive && control?.canOperate === false) {
                  setNoOperate(true);
                  setControlKey(null);
                }
              }}
              cursor={{ label: name, color: accent }}
              className="kin-bv-screen"
            >
              <BrowserOverlays
                overlay={status.overlay}
                stream={stream}
                name={name}
                holder={holder}
                send={send}
                onTake={take}
                onTryAgain={() => setAttempt((value) => value + 1)}
                threadId={threadId}
                tabId={tab.tabId}
                t3Open={threadClient(threadId).state === "open"}
                firstTime={!seen && live && stream.frames > 0}
                onGotIt={() => {
                  markPrivacySeen();
                  setSeen(true);
                }}
                small={mode === "floating"}
                inT3Window={tab.inT3Window}
                t3Link={t3Link}
              />
            </ComputerScreen>
          ) : (
            <div className="kin-bv-screen kin-bv-empty-stage">
              <BrowserOverlays
                overlay={status.overlay}
                stream={initialStream}
                name={name}
                holder={holder}
                send={send}
                onTake={take}
                onTryAgain={() => void refresh()}
                threadId={threadId}
                tabId=""
                t3Open={threadClient(threadId).state === "open"}
                firstTime={false}
                onGotIt={() => undefined}
                small={mode === "floating"}
              />
            </div>
          )}
        </div>
        {error && (
          <p role="alert" className="kin-bv-error">
            {error}
          </p>
        )}
        <BrowserBar
          variant={phone && mode !== "card" ? "phone" : BAR[mode]}
          status={status}
          name={name}
          accent={accent}
          line={line}
          count={count}
          working={work.working}
          ended={work.ended}
          noTab={!tab}
          stop={stopState}
          download={downloadNow}
          downloadHref={downloadNow && tab ? browserHttpUrl(threadId, "download", tab.tabId, downloadNow.id) : null}
          timelineOn={showTimelineColumn || timeline}
          onStop={() => setStopPhase("confirm")}
          onKeepGoing={() => setStopPhase("idle")}
          onConfirmStop={() => void confirmStop()}
          onTake={take}
          onRelease={release}
          onTimeline={openTimeline}
          canTake={state.kind === "ready" && !pending}
          hint={readOnlyHint}
        />
      </div>
      {showTimelineColumn && <aside className="kin-bv-column">{timelineNode}</aside>}
      {phone && !onTimeline && (
        <TimelineSheet open={timeline} onClose={() => setTimeline(false)}>
          {timelineNode}
        </TimelineSheet>
      )}
      {clearing && tab && (
        <ClearProfileConfirm
          offer={clearing.offer}
          botName={name}
          busy={clearing.busy}
          error={clearing.error}
          onCancel={() => setClearing(null)}
          onConfirm={(typed) => void clear(typed)}
        />
      )}
    </div>
  );
}

/** A recording of what you see, kept on this device (T3 has no way to start one from here; the Bot's own shows as the red timer). */
function useRecorder(api: React.RefObject<ScreenApi | null>) {
  const [since, setSince] = useState<string | null>(null);
  const live = useRef<{ stop: () => void } | null>(null);
  useEffect(() => () => live.current?.stop(), []);
  const toggle = () => {
    if (live.current) {
      live.current.stop();
      return;
    }
    const img = api.current?.image();
    if (!img || !img.naturalWidth || typeof MediaRecorder === "undefined") return;
    const canvas = document.createElement("canvas");
    canvas.width = img.naturalWidth;
    canvas.height = img.naturalHeight;
    const context = canvas.getContext("2d");
    if (!context || typeof canvas.captureStream !== "function") return;
    const chunks: Blob[] = [];
    const recorder = new MediaRecorder(canvas.captureStream(12), {
      mimeType: MediaRecorder.isTypeSupported("video/webm") ? "video/webm" : "",
    });
    recorder.ondataavailable = (event) => {
      if (event.data.size) chunks.push(event.data);
    };
    const draw = window.setInterval(() => {
      const current = api.current?.image();
      if (!current?.naturalWidth) return;
      if (canvas.width !== current.naturalWidth || canvas.height !== current.naturalHeight) {
        canvas.width = current.naturalWidth;
        canvas.height = current.naturalHeight;
      }
      context.drawImage(current, 0, 0);
    }, 80);
    recorder.onstop = () => {
      window.clearInterval(draw);
      if (chunks.length) download(new Blob(chunks, { type: "video/webm" }), `kinbot-browser-${stamp()}.webm`);
      live.current = null;
      setSince(null);
    };
    live.current = {
      stop: () => {
        if (recorder.state !== "inactive") recorder.stop();
      },
    };
    recorder.start(1000);
    setSince(new Date().toISOString());
  };
  return { since, toggle };
}
