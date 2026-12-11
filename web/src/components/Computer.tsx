import { ScrollStrip } from "./kinbot/ScrollStrip";
import {
  useEffect,
  useEffectEvent,
  useId,
  useImperativeHandle,
  useReducer,
  useRef,
  useState,
  type ReactNode,
  type Ref,
} from "react";
import clsx from "clsx";
import { MonitorIcon } from "../icons";
import { Spinner } from "./ui";
import { openDialog, useApp } from "../store";
import { browserStreamUrl, watchBrowser, type BrowserState } from "../lib/previewApi";
import type { Bot } from "../lib/types";
import {
  initialStream,
  parseStreamMessage,
  reduceStream,
  retryDelay,
  type StreamState,
} from "../lib/kinbot/browserStream";
import { BrowserCursor } from "./kinbot/BrowserCursor"; // The Bot's cursor (#119)
import { socketProtocols } from "../lib/pageKey";
import { fmt, t } from "../lib/i18n";

// The Bot's computer: T3's headless browser on the server, streamed as JPEG frames over
// /api/preview-stream/ws. Watching is read-only; "Take control" forwards mouse and keys.

export function useBrowser(threadId: string | null | undefined) {
  const [result, setResult] = useState<{ target: string; state: BrowserState } | null>(null);
  const refresh = useRef<(() => Promise<void>) | null>(null);
  useEffect(() => {
    if (!threadId) return;
    const watcher = watchBrowser(threadId, (state) => setResult({ target: threadId, state }));
    refresh.current = watcher.refresh;
    return () => {
      refresh.current = null;
      watcher.dispose();
    };
  }, [threadId]);
  const state: BrowserState = result && result.target === threadId ? result.state : { kind: "loading" };
  return { state, refresh: () => refresh.current?.() };
}

/** Compatibility entry point for the Details thumbnail. No timers or control claims. */
export function useBotTabs(threadId: string | null | undefined) {
  const { state } = useBrowser(threadId);
  return state.kind === "loading" ? null : (state.index?.tabs.filter((tab) => tab.runtime === "server") ?? []);
}

const MODIFIERS = (e: { altKey: boolean; ctrlKey: boolean; metaKey: boolean; shiftKey: boolean }) =>
  (e.altKey ? 1 : 0) | (e.ctrlKey ? 2 : 0) | (e.metaKey ? 4 : 0) | (e.shiftKey ? 8 : 0);
const BUTTONS = ["left", "middle", "right"] as const;

export type ComputerControl = { canOperate: boolean; controller: "agent" | "you" | "another-viewer" | "unclaimed" };
type Point = { x: number; y: number; scaleX: number; scaleY: number };
type MouseButton = (typeof BUTTONS)[number];
type Click = { button: MouseButton; pointerType: string; time: number; x: number; y: number; count: number };
type Press = {
  id: number;
  touch: boolean;
  startX: number;
  startY: number;
  lastX: number;
  lastY: number;
  panning: boolean;
  point: Point;
  buttons: number;
  clicks: Record<MouseButton, number>;
};
const MULTI_CLICK_MS = 500;
const MULTI_CLICK_SLOP_PX = 4;
const TEXT_LIMIT = 10_000; // ServerBrowser dispatchViewerInput limits each text message in UTF-16 units.
const CONTROL_KEYS = [
  { key: "Enter", code: "Enter", keyCode: 13 },
  { key: "Backspace", code: "Backspace", keyCode: 8 },
  { key: "Tab", code: "Tab", keyCode: 9 },
  { key: "Escape", code: "Escape", keyCode: 27 },
] as const;

export type ScreenApi = {
  /** An input, only while this page holds control (the same rule as every other input here). */
  send: (message: Record<string, unknown>) => boolean;
  /** A stream message that is not an input (`pause`, `resume`, `takeControl`). */
  sendRaw: (message: Record<string, unknown>) => boolean;
  /** The picture on screen as a PNG, or null before the first one. */
  screenshot: () => Promise<Blob | null>;
  /** The picture element, for a recording. */
  image: () => HTMLImageElement | null;
};
export type ScreenProps = {
  threadId: string;
  tabId: string;
  interactive: boolean;
  /** a thumbnail asks the gateway for less (480 px, quality 40). */
  use?: "thumb";
  url?: string;
  className?: string;
  onControl?: (control: ComputerControl | null) => void;
  /** (#119) The Browser view draws its own address bar, status and text pad around the picture. */
  bare?: boolean;
  /** The text pad and its Enter, Backspace, Tab and Esc keys (a phone has no keyboard on the picture). Default: unless `bare`. */
  pad?: boolean;
  /** Frames stop while true (off screen, a hidden tab); the viewer stays attached. */
  paused?: boolean;
  /** Every change of what the stream knows (the link, who has control, the cursor, a dialog, a download). */
  onStream?: (stream: StreamState) => void;
  api?: Ref<ScreenApi>;
  /** The picture's size as a share of its box (1 fits it; more scrolls; less centres it). */
  zoom?: number;
  /** The Bot's cursor over the picture, with its name; off while a person holds control. */
  cursor?: { label: string; color?: string } | null;
  children?: ReactNode;
};

export function ComputerScreen({
  threadId,
  tabId,
  interactive,
  use,
  url = "",
  className,
  onControl,
  bare = false,
  pad,
  paused = false,
  onStream,
  api,
  cursor = null,
  zoom = 1,
  children,
}: ScreenProps) {
  const img = useRef<HTMLImageElement>(null);
  const ws = useRef<WebSocket | null>(null);
  const viewport = useRef({ width: 1280, height: 800 });
  const ownership = useRef<ComputerControl | null>(null);
  const press = useRef<Press | null>(null);
  const lastClick = useRef<Click | null>(null);
  const keys = useRef(new Map<string, { key: string; code: string; keyCode: number }>());
  const lastMove = useRef(0);
  const controlCallback = useRef(onControl);
  controlCallback.current = onControl;
  const pausedNow = useRef(paused);
  pausedNow.current = paused;
  const [stream, dispatch] = useReducer(reduceStream, initialStream);
  const streamNow = useRef(stream);
  streamNow.current = stream;
  const streamCallback = useRef(onStream);
  streamCallback.current = onStream;
  useEffect(() => {
    onStream?.(stream);
  }, [stream]);
  const control = stream.control;
  const [text, setText] = useState("");
  const [address, setAddress] = useState(url);
  const [addressError, setAddressError] = useState<string | null>(null);
  const [textError, setTextError] = useState<string | null>(null);
  const textHintId = useId();
  const [attempt, setAttempt] = useState(0);
  const state =
    stream.link === "gone"
      ? "gone"
      : stream.link === "failed" || stream.link === "unavailable"
        ? "error"
        : stream.frames > 0
          ? "live"
          : "connecting";
  const failure =
    stream.link === "unavailable" ? t("computerView.needsSetup") : (stream.reason ?? t("computerView.connectFailed"));
  const canInput = interactive && control?.canOperate === true && control.controller === "you";
  useEffect(() => {
    setAddress(url);
    setAddressError(null);
  }, [threadId, tabId, url]);
  const sendRaw = (message: Record<string, unknown>) => {
    if (ws.current?.readyState !== WebSocket.OPEN) return false;
    try {
      ws.current.send(JSON.stringify(message));
      return true;
    } catch {
      return false;
    }
  };
  const send = (message: Record<string, unknown>) => {
    if (!interactive || !ownership.current?.canOperate || ownership.current.controller !== "you") return false;
    return sendRaw(message);
  };
  useImperativeHandle(api, () => ({
    send,
    sendRaw,
    image: () => img.current,
    screenshot: () =>
      new Promise<Blob | null>((resolve) => {
        const el = img.current;
        if (!el || !el.naturalWidth) return resolve(null);
        const canvas = document.createElement("canvas");
        canvas.width = el.naturalWidth;
        canvas.height = el.naturalHeight;
        canvas.getContext("2d")?.drawImage(el, 0, 0);
        canvas.toBlob((blob) => resolve(blob), "image/png");
      }),
  }));
  const queueText = (value: string) => {
    if (!value || value.length > TEXT_LIMIT) return false;
    const queued = send({ type: "text", text: value });
    setTextError(queued ? null : t("computerView.textNotSent"));
    return queued;
  };
  const countClick = (event: React.PointerEvent, button: MouseButton) => {
    const last = lastClick.current;
    const elapsed = last ? event.timeStamp - last.time : -1;
    const count =
      last &&
      last.button === button &&
      last.pointerType === event.pointerType &&
      elapsed >= 0 &&
      elapsed < MULTI_CLICK_MS &&
      Math.hypot(event.clientX - last.x, event.clientY - last.y) < MULTI_CLICK_SLOP_PX
        ? last.count + 1
        : 1;
    lastClick.current = {
      button,
      pointerType: event.pointerType,
      time: event.timeStamp,
      x: event.clientX,
      y: event.clientY,
      count,
    };
    return count;
  };
  const releasePress = (resetClicks = false) => {
    const held = press.current;
    press.current = null;
    if (!held) return;
    if (resetClicks) lastClick.current = null;
    for (const [bit, button] of [
      [1, "left"],
      [2, "right"],
      [4, "middle"],
    ] as const) {
      if (!(held.buttons & bit)) continue;
      held.buttons &= ~bit;
      send({
        type: "mouse",
        action: "up",
        x: held.point.x,
        y: held.point.y,
        button,
        buttons: held.buttons,
        clickCount: held.clicks[button],
        modifiers: 0,
      });
    }
  };
  const releaseKeys = () => {
    for (const held of keys.current.values()) send({ type: "key", action: "up", ...held, modifiers: 0 });
    keys.current.clear();
  };

  useEffect(() => {
    dispatch({ kind: "connecting" });
    ownership.current = null;
    lastClick.current = null;
    controlCallback.current?.(null);
    const box = img.current?.getBoundingClientRect();
    const dpr = typeof window.devicePixelRatio === "number" ? window.devicePixelRatio : 1;
    const size = box && box.width > 0 ? { width: box.width * dpr, height: box.height * dpr } : undefined;
    const socket = new WebSocket(
      browserStreamUrl(threadId, tabId, interactive ? "control" : (use ?? "view"), {
        ...(size ? { size } : {}),
        paused: pausedNow.current,
      }),
      socketProtocols(),
    );
    socket.binaryType = "blob";
    serverPaused.current = pausedNow.current; // the connection's own `paused` query
    socket.onopen = () => syncPauseNow();
    ws.current = socket;
    let stopped = false;
    let lastUrl: string | null = null;
    let pendingUrl: string | null = null;
    let requested = false;
    let retry: ReturnType<typeof setTimeout> | undefined;
    socket.onmessage = (ev) => {
      if (stopped) return;
      if (typeof ev.data === "string") {
        const message = parseStreamMessage(ev.data);
        if (!message) return;
        if (message.type === "viewport") viewport.current = { width: message.width, height: message.height };
        if (message.type === "clipboard" && interactive)
          void navigator.clipboard?.writeText(message.text).catch(() => undefined);
        dispatch({ kind: "message", message });
        if (message.type === "control") {
          const next: ComputerControl = { canOperate: message.canOperate, controller: message.controller };
          ownership.current = next;
          controlCallback.current?.(next);
          if (next.controller !== "you" || !next.canOperate) {
            press.current = null;
            keys.current.clear();
            lastClick.current = null;
          }
          if (interactive && next.canOperate && next.controller !== "you" && !requested) {
            requested = true;
            socket.send(JSON.stringify({ type: "takeControl" }));
          }
        }
        return;
      }
      // Ack every binary message on arrival, as T3's own client does (#119). T3 sends an
      // empty one before a frame to time the link and holds the next frame until both are acked.
      if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify({ type: "ack" }));
      const el = img.current;
      if (!el || !(ev.data instanceof Blob) || ev.data.size === 0) return;
      const url = URL.createObjectURL(ev.data);
      if (pendingUrl) URL.revokeObjectURL(pendingUrl);
      pendingUrl = url;
      el.onload = () => {
        if (stopped || pendingUrl !== url) return;
        if (lastUrl) URL.revokeObjectURL(lastUrl);
        lastUrl = url;
        pendingUrl = null;
        dispatch({ kind: "frame", at: Date.now() });
      };
      el.src = url;
    };
    socket.onclose = (ev) => {
      if (stopped) return;
      ownership.current = null;
      controlCallback.current?.(null);
      press.current = null;
      keys.current.clear();
      lastClick.current = null;
      const action = {
        kind: "closed",
        code: ev.code,
        reason: ev.reason ?? "",
        online: navigator.onLine !== false,
      } as const;
      const next = reduceStream(streamNow.current, action);
      dispatch(action);
      // A stream that dropped is tried again, slowly, while its last picture stays on screen.
      if (next.link === "reconnecting" || (next.link === "connecting" && next.failures > 0))
        retry = setTimeout(() => setAttempt((value) => value + 1), retryDelay(next.failures));
    };
    return () => {
      releasePress(true);
      releaseKeys();
      lastClick.current = null;
      if (retry) clearTimeout(retry);
      if (interactive && ownership.current?.controller === "you" && socket.readyState === WebSocket.OPEN) {
        try {
          socket.send(JSON.stringify({ type: "releaseControl" }));
        } catch {
          /* Disconnect also releases viewer ownership on T3. */
        }
      }
      stopped = true;
      ownership.current = null;
      socket.close();
      if (lastUrl) URL.revokeObjectURL(lastUrl);
      if (pendingUrl) URL.revokeObjectURL(pendingUrl);
    };
  }, [threadId, tabId, interactive, use, attempt]);
  // Pause and resume on the open connection (a card scrolled away, a hidden tab); the viewer stays attached.
  // `serverPaused` is what the server knows: the connection's own `paused` query, then each message that was really sent. A change
  // made while the socket is still opening, or has dropped, goes out when the next one opens.
  const serverPaused = useRef(paused);
  const syncPause = () => {
    if (serverPaused.current === pausedNow.current) return;
    if (sendRaw({ type: pausedNow.current ? "pause" : "resume" })) serverPaused.current = pausedNow.current;
  };
  const syncPauseNow = useEffectEvent(syncPause);
  useEffect(() => {
    syncPauseNow();
  }, [paused]);

  // The image element fills the viewer; object-contain centers the actual JPEG inside it.
  // JPEG dimensions may differ from the page's CSS viewport, so use each independently.
  const point = (clientX: number, clientY: number): Point | null => {
    const el = img.current;
    if (!el || !el.naturalWidth || !el.naturalHeight) return null;
    const rect = el.getBoundingClientRect();
    const ratio = Math.min(rect.width / el.naturalWidth, rect.height / el.naturalHeight);
    const width = el.naturalWidth * ratio,
      height = el.naturalHeight * ratio;
    if (width <= 0 || height <= 0) return null;
    const x = clientX - rect.left - (rect.width - width) / 2;
    const y = clientY - rect.top - (rect.height - height) / 2;
    if (x < 0 || y < 0 || x >= width || y >= height) return null;
    return {
      x: Math.min(viewport.current.width - 1, Math.round((x / width) * viewport.current.width)),
      y: Math.min(viewport.current.height - 1, Math.round((y / height) * viewport.current.height)),
      scaleX: viewport.current.width / width,
      scaleY: viewport.current.height / height,
    };
  };
  const mouse = (
    action: "down" | "up" | "move",
    at: Point,
    button: string,
    buttons: number,
    modifiers: number,
    clickCount = 1,
  ) => send({ type: "mouse", action, x: at.x, y: at.y, button, buttons, clickCount, modifiers });
  const pointerDown = (event: React.PointerEvent<HTMLImageElement>) => {
    if (!canInput || !event.isPrimary || press.current) return;
    const at = point(event.clientX, event.clientY);
    if (!at) return;
    event.preventDefault();
    event.currentTarget.setPointerCapture?.(event.pointerId);
    const touch = event.pointerType === "touch";
    const button = BUTTONS[event.button] ?? "left";
    const clicks = { left: 1, middle: 1, right: 1 };
    if (!touch) clicks[button] = countClick(event, button);
    press.current = {
      id: event.pointerId,
      touch,
      startX: event.clientX,
      startY: event.clientY,
      lastX: event.clientX,
      lastY: event.clientY,
      panning: false,
      point: at,
      buttons: touch ? 0 : event.buttons & 7,
      clicks,
    };
    if (!touch) {
      event.currentTarget.focus({ preventScroll: true });
      mouse("down", at, button, event.buttons & 7, MODIFIERS(event), clicks[button]);
    }
  };
  const pointerMove = (event: React.PointerEvent<HTMLImageElement>) => {
    if (!canInput || !event.isPrimary) return;
    const held = press.current;
    if (held && held.id !== event.pointerId) return;
    const at = point(event.clientX, event.clientY);
    if (held && Math.hypot(event.clientX - held.startX, event.clientY - held.startY) >= MULTI_CLICK_SLOP_PX) {
      lastClick.current = null;
      if (!held.touch) held.panning = true;
    }
    if (held?.touch) {
      event.preventDefault();
      if (!held.panning && Math.hypot(event.clientX - held.startX, event.clientY - held.startY) < 6) return;
      held.panning = true;
      if (at)
        send({
          type: "wheel",
          x: at.x,
          y: at.y,
          deltaX: (held.lastX - event.clientX) * at.scaleX,
          deltaY: (held.lastY - event.clientY) * at.scaleY,
          modifiers: 0,
        });
      held.lastX = event.clientX;
      held.lastY = event.clientY;
      return;
    }
    if (!at || event.pointerType === "touch") return;
    const now = performance.now();
    if (!held && now - lastMove.current < 40) return;
    lastMove.current = now;
    if (held) {
      const changed = held.buttons ^ (event.buttons & 7);
      for (const [bit, button] of [
        [1, "left"],
        [2, "right"],
        [4, "middle"],
      ] as const) {
        if (!(changed & bit)) continue;
        held.buttons ^= bit;
        if (held.buttons & bit) held.clicks[button] = countClick(event, button);
        mouse(held.buttons & bit ? "down" : "up", at, button, held.buttons, MODIFIERS(event), held.clicks[button]);
      }
      held.point = at;
    }
    mouse("move", at, "none", held?.buttons ?? 0, MODIFIERS(event), 0);
  };
  const pointerEnd = (event: React.PointerEvent<HTMLImageElement>) => {
    const held = press.current;
    if (!held || held.id !== event.pointerId) return;
    const at = point(event.clientX, event.clientY);
    if (!held.touch) {
      if (at) held.point = at;
      releasePress(event.type !== "pointerup" || !at || held.panning);
    } else {
      press.current = null;
      if (event.type !== "pointerup" || held.panning || !at) {
        lastClick.current = null;
        return;
      }
      const clickCount = countClick(event, "left");
      mouse("move", at, "none", 0, 0, 0);
      mouse("down", at, "left", 1, 0, clickCount);
      mouse("up", at, "left", 0, 0, clickCount);
    }
  };
  const key = (action: "down" | "up") => (event: React.KeyboardEvent) => {
    if (!canInput) return;
    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "v") return;
    event.preventDefault();
    const held = { key: event.key, code: event.code, keyCode: event.keyCode };
    if (action === "down") keys.current.set(event.code, held);
    else keys.current.delete(event.code);
    const printable = event.key.length === 1 && !event.ctrlKey && !event.metaKey;
    send({
      type: "key",
      action,
      ...held,
      ...(printable && action === "down" ? { text: event.key } : {}),
      modifiers: MODIFIERS(event),
    });
  };
  useEffect(() => {
    const el = img.current;
    if (!el) return;
    const wheel = (event: WheelEvent) => {
      if (!canInput) return;
      const at = point(event.clientX, event.clientY);
      if (!at) return;
      event.preventDefault();
      const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? viewport.current.height : 1;
      send({
        type: "wheel",
        x: at.x,
        y: at.y,
        deltaX: event.deltaX * unit,
        deltaY: event.deltaY * unit,
        modifiers: MODIFIERS(event),
      });
    };
    el.addEventListener("wheel", wheel, { passive: false });
    return () => el.removeEventListener("wheel", wheel);
  });

  return (
    <div className={clsx("relative flex flex-col bg-black", zoom > 1 ? "overflow-auto" : "overflow-hidden", className)}>
      {!bare && canInput && (
        <form
          className="flex shrink-0 gap-2 px-3 pb-2"
          onSubmit={(event) => {
            event.preventDefault();
            try {
              const next = new URL(address.includes(":") ? address.trim() : `https://${address.trim()}`);
              if (
                !["http:", "https:"].includes(next.protocol) ||
                next.href.length > 2048 ||
                next.username ||
                next.password
              )
                throw new Error(t("words.httpOnly"));
              setAddressError(send({ type: "navigate", url: next.href }) ? null : t("words.takeBefore"));
            } catch {
              setAddressError(t("words.httpOnly"));
            }
          }}
        >
          <input
            aria-label={t("words.browserAddress")}
            aria-invalid={addressError ? true : undefined}
            type="text"
            inputMode="url"
            autoComplete="off"
            value={address}
            onChange={(event) => setAddress(event.target.value)}
            placeholder={t("words.enterAddress")}
            className="h-10 min-w-0 flex-1 rounded-full bg-white/10 px-4 text-base text-white outline-none focus:ring-1 focus:ring-white/50"
          />
          <button type="submit" className="min-h-10 rounded-full bg-white/10 px-4 text-[13px] text-white">
            {t("computerView.go")}
          </button>
        </form>
      )}
      {!bare && addressError && (
        <p role="alert" className="shrink-0 px-4 pb-2 text-[13px] text-white/70">
          {addressError}
        </p>
      )}
      <div
        className={clsx("kin-screen relative min-h-0", zoom === 1 && "flex-1")}
        style={
          zoom === 1
            ? undefined
            : { width: `${zoom * 100}%`, height: `${zoom * 100}%`, flex: "none", margin: zoom < 1 ? "auto" : undefined }
        }
        data-paused={paused ? "" : undefined}
        data-control={canInput ? "" : undefined}
      >
        <img
          ref={img}
          alt={t("computerView.botScreen")}
          draggable={false}
          tabIndex={canInput ? 0 : -1}
          onPointerDown={pointerDown}
          onPointerMove={pointerMove}
          onPointerUp={pointerEnd}
          onPointerCancel={pointerEnd}
          onLostPointerCapture={() => releasePress(true)}
          onBlur={() => {
            releasePress(true);
            releaseKeys();
            lastClick.current = null;
          }}
          onContextMenu={(event) => canInput && event.preventDefault()}
          onKeyDown={key("down")}
          onKeyUp={key("up")}
          onPaste={(event) => {
            if (!canInput) return;
            event.preventDefault();
            const value = event.clipboardData.getData("text");
            if (value && !queueText(value)) setText((draft) => draft + value);
          }}
          style={{ touchAction: canInput ? "none" : "auto" }}
          className={clsx(
            "kin-screen-picture block h-full w-full object-contain outline-none select-none",
            canInput && "cursor-default",
            state !== "live" && "opacity-0",
          )}
        />
        {cursor && !canInput && stream.link === "live" && stream.pointer && stream.viewport && (
          <BrowserCursor
            img={img}
            pointer={stream.pointer}
            viewport={stream.viewport}
            label={cursor.label}
            color={cursor.color}
          />
        )}
        {children}
        {!bare && state !== "live" && (
          <div role="status" className="absolute inset-0 grid place-items-center text-center text-[13px] text-white/70">
            <div>
              {state === "connecting" ? (
                <Spinner size={18} />
              ) : state === "gone" ? (
                t("computerView.pageClosed")
              ) : (
                failure
              )}
              {state === "error" && (
                <button
                  type="button"
                  className="mx-auto mt-4 block rounded-full bg-white/10 px-4 py-2"
                  onClick={() => {
                    setAttempt((value) => value + 1);
                  }}
                >
                  {t("computerView.reconnect")}
                </button>
              )}
            </div>
          </div>
        )}
      </div>
      {(pad ?? !bare) && interactive && (canInput || text.length > 0 || textError) && (
        <div className="shrink-0 space-y-2 border-t border-white/15 bg-black p-2 text-[13px]">
          <form
            className="flex items-start gap-2"
            onSubmit={(event) => {
              event.preventDefault();
              if (queueText(text)) setText("");
            }}
          >
            <textarea
              aria-label={t("computerView.typeOn")}
              aria-describedby={textHintId}
              aria-invalid={text.length > TEXT_LIMIT || undefined}
              placeholder={t("computerView.tapField")}
              value={text}
              onChange={(event) => {
                setText(event.target.value);
                setTextError(null);
              }}
              rows={2}
              autoComplete="off"
              className="min-w-0 flex-1 rounded-lg bg-white/10 px-3 py-2 text-base text-white outline-none focus:ring-1 focus:ring-white/50"
            />
            <button
              type="submit"
              disabled={!canInput || !text || text.length > TEXT_LIMIT}
              className="rounded-lg bg-white px-3 py-2 text-black disabled:opacity-40"
            >
              {t("words.send")}
            </button>
          </form>
          <p
            id={textHintId}
            role={text.length > TEXT_LIMIT || textError ? "alert" : undefined}
            className="text-white/70"
          >
            {text.length > TEXT_LIMIT
              ? t("computerView.tooLong", { count: fmt.number(text.length), max: fmt.number(TEXT_LIMIT) })
              : (textError ??
                (!canInput
                  ? t("computerView.takeToSend")
                  : t("computerView.chars", {
                      count: fmt.number(text.length),
                      max: fmt.number(TEXT_LIMIT),
                    })))}
          </p>
          <ScrollStrip className="gap-2">
            {CONTROL_KEYS.map((command) => (
              <button
                key={command.key}
                type="button"
                disabled={!canInput}
                className="min-h-9 rounded-lg bg-white/10 px-3 disabled:opacity-40"
                onClick={() => {
                  send({ type: "key", action: "down", ...command, modifiers: 0 });
                  send({ type: "key", action: "up", ...command, modifiers: 0 });
                }}
              >
                {command.key}
              </button>
            ))}
          </ScrollStrip>
        </div>
      )}
    </div>
  );
}

/** Settings → Computer → Remote desktop, when one replaces T3's browser. */
export const useDesktop = () => useApp((s) => s.settings?.desktop ?? null);

/** Stands in for a live thumbnail of the remote desktop, so a Details page doesn't hold a VNC session open. */
export function DesktopCard({ bot }: { bot: Bot }) {
  return (
    <button
      type="button"
      onClick={() => openDialog({ kind: "computer", slug: bot.slug })}
      className="grid aspect-[16/10] w-full place-items-center overflow-hidden rounded-2xl border border-line bg-card p-4 text-center text-[13px] text-muted"
      aria-label={t("computerView.openRemote", { name: bot.name })}
    >
      <div>
        <MonitorIcon size={22} className="mx-auto mb-2 opacity-60" />
        {t("words.remoteDesktop")}
      </div>
    </button>
  );
}

/** Shared thumbnail for Details; mounting it is always read-only. */
export function ComputerThumbnail({ bot }: { bot: Bot }) {
  const desktop = useDesktop();
  return desktop ? <DesktopCard bot={bot} /> : <BrowserThumbnail bot={bot} />;
}

function BrowserThumbnail({ bot }: { bot: Bot }) {
  const { state } = useBrowser(bot.mainThreadId);
  const tab = state.kind === "loading" ? null : state.index?.tabs.findLast((tab) => tab.runtime === "server");
  return (
    <button
      type="button"
      onClick={() => openDialog({ kind: "computer", slug: bot.slug })}
      className="block w-full overflow-hidden rounded-2xl border border-line bg-card text-left"
      aria-label={t("computerView.openBrowser", { name: bot.name })}
    >
      {tab && bot.mainThreadId ? (
        <ComputerScreen
          threadId={bot.mainThreadId}
          tabId={tab.tabId}
          interactive={false}
          use="thumb"
          className="pointer-events-none aspect-[16/10] w-full"
        />
      ) : (
        <div className="grid aspect-[16/10] place-items-center p-4 text-center text-[13px] text-muted">
          <div>
            <MonitorIcon size={22} className="mx-auto mb-2 opacity-60" />
            {state.kind === "loading"
              ? t("computerView.checking")
              : state.kind === "error"
                ? t("words.browserUnavailable")
                : t("computerView.noTabs")}
          </div>
        </div>
      )}
    </button>
  );
}
