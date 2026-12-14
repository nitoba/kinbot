// What stands over the picture (#119, the state sheet): connecting, reconnecting with checks, paused, the tab closed,
// the browser unavailable, the page's own dialog, its file picker and its native select, and the first-time privacy note. Each
// says what happened and what to do; the app-wide banner covers T3 being down.
import {
  EyeIcon,
  MessageSquareWarningIcon,
  MonitorIcon,
  MonitorOffIcon,
  PauseIcon,
  UnplugIcon,
  WifiOffIcon,
  XIcon,
} from "../../icons";
import { useEffect, useRef, useState } from "react";
import { browserHttpUrl } from "../../lib/previewApi";
import { checks, type StreamState } from "../../lib/kinbot/browserStream";
import { clock } from "../../lib/kinbot/browserActions";
import { fitBox, type Holder, type Overlay } from "../../lib/kinbot/browserState";
import { FileButton } from "./FileButton";
import { t } from "../../lib/i18n";

/** After this long without a picture, "Try again" appears (the sheet: 10 s). */
export const TRY_AGAIN_AFTER_MS = 10_000;

type Send = (message: Record<string, unknown>) => boolean;

function Card({
  icon,
  title,
  detail,
  children,
  tone,
}: {
  icon: React.ReactNode;
  title: React.ReactNode;
  detail?: React.ReactNode;
  children?: React.ReactNode;
  tone?: "plain";
}) {
  return (
    <div className="kin-bv-card" data-tone={tone}>
      <span className="kin-bv-card-icon" aria-hidden="true">
        {icon}
      </span>
      <p className="kin-bv-card-title">{title}</p>
      {detail && <p className="kin-bv-card-detail">{detail}</p>}
      {children}
    </div>
  );
}

function usePatience(on: boolean) {
  const [patience, setPatience] = useState({ on, late: false });
  if (patience.on !== on) setPatience({ on, late: false });
  useEffect(() => {
    if (!on) return;
    const timer = window.setTimeout(() => setPatience((current) => ({ ...current, late: true })), TRY_AGAIN_AFTER_MS);
    return () => window.clearTimeout(timer);
  }, [on]);
  return on && patience.late;
}

export function BrowserOverlays({
  overlay,
  stream,
  name,
  holder,
  send,
  onTake,
  onTryAgain,
  threadId,
  tabId,
  t3Open,
  firstTime,
  onGotIt,
  small,
  inT3Window = false,
  t3Link = null,
}: {
  overlay: Overlay;
  stream: StreamState;
  name: string;
  holder: Holder;
  send: Send;
  onTake: () => void;
  onTryAgain: () => void;
  threadId: string;
  tabId: string;
  /** T3's own link to the gateway is open (one of the checks). */
  t3Open: boolean;
  firstTime: boolean;
  onGotIt: () => void;
  /** A card too small for the long text (the floating player). */
  small?: boolean;
  /** T3 Code's desktop app draws the tab in its own window, so a picture only comes while the tab is on screen there. */
  inT3Window?: boolean;
  /** The conversation in T3 Code, where its browser panel shows the tab. */
  t3Link?: string | null;
}) {
  const late = usePatience(overlay === "reconnecting");
  // T3 attaches the stream at once; a first picture that never comes is said, with what to do, instead of waiting on.
  const stuck = usePatience(overlay === "connecting");
  const box = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ width: 0, height: 0 });
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const read = () => setSize({ width: el.clientWidth, height: el.clientHeight });
    read();
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(read);
    observer?.observe(el);
    return () => observer?.disconnect();
  }, []);
  const dialog = stream.control?.dialog ?? null;
  const you = holder === "you";
  const last = stream.lastFrameAt ? clock(new Date(stream.lastFrameAt).toISOString()) : null;
  // What is typed into a dialog starts over with each dialog.
  const dialogKey = `${dialog?.dialogId ?? ""}:${dialog?.type ?? ""}:${dialog?.message ?? ""}`;
  const fresh = (key: string) => ({ key, prompt: dialog?.defaultValue ?? "", login: { username: "", password: "" } });
  const [form, setForm] = useState(() => fresh(dialogKey));
  if (form.key !== dialogKey) setForm(fresh(dialogKey));
  const { prompt, login } = form;
  const setPrompt = (value: string) => setForm({ ...form, prompt: value });
  const setLogin = (value: { username: string; password: string }) => setForm({ ...form, login: value });
  const [upload, setUpload] = useState<{ busy: boolean; error: string | null }>({ busy: false, error: null });
  const answerChooser = async (files: File[]) => {
    const chooser = stream.chooser;
    if (!chooser) return;
    setUpload({ busy: true, error: null });
    try {
      const body = new FormData();
      for (const file of files) body.append("file", file, file.name);
      const response = await fetch(browserHttpUrl(threadId, "upload", tabId, chooser.id), {
        method: "POST",
        body,
        credentials: "include",
      });
      if (!response.ok) throw new Error((await response.text()) || t("bstage.uploadRefused"));
      setUpload({ busy: false, error: null });
    } catch (error) {
      setUpload({ busy: false, error: error instanceof Error ? error.message : t("bstage.uploadFailed") });
    }
  };

  const menu = stream.menu && you && stream.viewport ? stream.menu : null;
  const fit = menu && stream.viewport ? fitBox(size, stream.viewport) : null;

  return (
    <div ref={box} className="kin-bv-over">
      {overlay === "connecting" && stuck && inT3Window ? (
        <div className="kin-bv-dim" data-stuck="t3-window">
          <Card
            icon={<MonitorOffIcon size={18} />}
            title={t("bstage.inT3Window", { name })}
            detail={small ? undefined : t("bstage.inT3WindowText")}
          >
            <div className="kin-bv-actions">
              {t3Link && (
                <a className="kin-bv-light" href={t3Link} target="_blank" rel="noreferrer">
                  {t("convStates.openT3")}
                </a>
              )}
              <button type="button" onClick={onTryAgain}>
                {t("words.tryAgain")}
              </button>
            </div>
          </Card>
        </div>
      ) : (
        overlay === "connecting" && (
          <div className="kin-bv-shimmer" data-delay="">
            <Card icon={<MonitorIcon size={18} />} title={t("bstage.connecting", { name })}>
              {stuck && (
                <button type="button" className="kin-bv-light" onClick={onTryAgain}>
                  {t("words.tryAgain")}
                </button>
              )}
            </Card>
          </div>
        )
      )}
      {overlay === "reconnecting" && (
        <div className="kin-bv-dim">
          <Card
            icon={<WifiOffIcon size={18} />}
            title={t("words.reconnecting")}
            detail={last ? t("bstage.lastPicture", { last }) : undefined}
          >
            {late && (
              <button type="button" className="kin-bv-light" onClick={onTryAgain}>
                {t("words.tryAgain")}
              </button>
            )}
          </Card>
        </div>
      )}
      {overlay === "paused" && (
        <div className="kin-bv-dim" data-blur="">
          <Card icon={<PauseIcon size={18} />} title={small ? t("words.paused") : t("bstage.pausedScroll")} />
        </div>
      )}
      {overlay === "closed" && (
        <div className="kin-bv-dim">
          <Card icon={<XIcon size={18} />} title={t("bstage.tabClosed")} detail={t("bstage.tabClosedText")} />
        </div>
      )}
      {overlay === "unavailable" && (
        <div className="kin-bv-solid">
          <Card
            icon={<MonitorOffIcon size={18} />}
            title={t("bstage.cantShow")}
            detail={
              stream.setup
                ? stream.setup.need === "sandbox"
                  ? t("bstage.sandbox")
                  : t("bstage.libraries")
                : (stream.reason ?? t("bstage.notOpen"))
            }
          >
            {stream.setup && <code className="kin-bv-code">{stream.setup.command}</code>}
          </Card>
        </div>
      )}
      {overlay === "failed" && (
        <div className="kin-bv-solid">
          <Card
            icon={<UnplugIcon size={18} />}
            title={t("bstage.cantReach")}
            detail={
              stream.checked ? (
                <>
                  {t("bstage.checked")}{" "}
                  {checks({ network: stream.checked.network, t3: t3Open }).map((check, index) => (
                    <span key={check.label}>
                      {index > 0 && " · "}
                      {check.label}{" "}
                      <b aria-label={check.ok ? "fine" : "failed"} data-ok={check.ok ? "" : undefined}>
                        {check.ok ? "✓" : "✗"}
                      </b>
                    </span>
                  ))}
                </>
              ) : (
                stream.reason
              )
            }
          >
            <button type="button" className="kin-bv-light" onClick={onTryAgain}>
              {t("words.reconnect")}
            </button>
          </Card>
        </div>
      )}
      {!overlay && dialog && (
        <div className="kin-bv-dim">
          <Card
            icon={<MessageSquareWarningIcon size={18} />}
            title={
              dialog.authChallengeId ? t("bstage.asksSignIn") : <>{t("bstage.pageAsks", { message: dialog.message })}</>
            }
            detail={you ? undefined : t("bstage.willAnswer", { name })}
          >
            {!you && (
              <button type="button" className="kin-bv-light" onClick={onTake}>
                {t("words.takeRespond")}
              </button>
            )}
            {you && dialog.type === "prompt" && (
              <input
                className="kin-bv-field"
                aria-label={t("bstage.yourAnswer")}
                value={prompt}
                onChange={(event) => setPrompt(event.target.value)}
              />
            )}
            {you && dialog.authChallengeId && (
              <>
                <input
                  className="kin-bv-field"
                  aria-label={t("bstage.userName")}
                  autoComplete="off"
                  value={login.username}
                  onChange={(event) => setLogin({ ...login, username: event.target.value })}
                />
                <input
                  className="kin-bv-field"
                  aria-label={t("words.password")}
                  type="password"
                  autoComplete="off"
                  value={login.password}
                  onChange={(event) => setLogin({ ...login, password: event.target.value })}
                />
              </>
            )}
            {you && (
              <div className="kin-bv-actions">
                <button
                  type="button"
                  onClick={() => send({ type: "dialog", accept: false, authChallengeId: dialog.authChallengeId })}
                >
                  {t("words.cancel")}
                </button>
                <button
                  type="button"
                  className="kin-bv-light"
                  onClick={() =>
                    send({
                      type: "dialog",
                      accept: true,
                      ...(dialog.type === "prompt" ? { promptText: prompt } : {}),
                      ...(dialog.authChallengeId ? { authChallengeId: dialog.authChallengeId, ...login } : {}),
                    })
                  }
                >
                  {dialog.authChallengeId ? t("words.signIn") : "OK"}
                </button>
              </div>
            )}
          </Card>
        </div>
      )}
      {!overlay && !dialog && stream.chooser && (
        <div className="kin-bv-dim">
          <Card
            icon={<MessageSquareWarningIcon size={18} />}
            title={stream.chooser.multiple ? t("bstage.asksFiles") : t("bstage.asksFile")}
            detail={you ? undefined : t("bstage.takeRespondDot")}
          >
            {!you && (
              <button type="button" className="kin-bv-light" onClick={onTake}>
                {t("words.takeRespond")}
              </button>
            )}
            {you && (
              <div className="kin-bv-actions">
                <button type="button" onClick={() => void answerChooser([])}>
                  {t("words.cancel")}
                </button>
                <FileButton
                  className="kin-bv-light"
                  multiple={stream.chooser.multiple}
                  accept={stream.chooser.accept || undefined}
                  disabled={upload.busy}
                  onFiles={(files) => void answerChooser(files)}
                >
                  {stream.chooser.multiple ? t("bstage.chooseFiles") : t("bstage.chooseFile")}
                </FileButton>
              </div>
            )}
            {upload.error && (
              <p role="alert" className="kin-bv-danger">
                {upload.error}
              </p>
            )}
          </Card>
        </div>
      )}
      {menu && fit && stream.viewport && (
        <ul
          role="listbox"
          aria-label={t("bstage.chooseOption")}
          className="kin-bv-select"
          style={{
            left: fit.left + (menu.x / stream.viewport.width) * fit.width,
            top: fit.top + ((menu.y + menu.height) / stream.viewport.height) * fit.height,
            minWidth: (menu.width / stream.viewport.width) * fit.width,
          }}
        >
          {menu.options.map((option, index) => (
            <li
              key={`${index}:${option.label}`}
              role="option"
              aria-selected={index === menu.selectedIndex}
              aria-disabled={option.disabled || undefined}
            >
              <button
                type="button"
                disabled={option.disabled}
                onClick={() => void send({ type: "selectMenu", id: menu.id, index })}
              >
                {option.label || " "}
              </button>
            </li>
          ))}
        </ul>
      )}
      {firstTime && !overlay && (
        <div className="kin-bv-dim" data-delay="">
          <Card icon={<EyeIcon size={18} />} title={t("bstage.youllSee", { name })} detail={t("bstage.youllSeeText")}>
            <button type="button" className="kin-bv-light" onClick={onGotIt}>
              {t("words.gotIt")}
            </button>
          </Card>
        </div>
      )}
    </div>
  );
}
