// The browser's own chrome, as T3 draws it (#119, Guide · Browser view): the tabs, then back, forward, reload, the
// address with its profile, zoom, the device toolbar, a picture of the page, recording, and More. A button that acts on the
// page works only while you hold control; zoom, the picture and "open in the system browser" are yours at any time.
import { ScrollStrip } from "./ScrollStrip";
import {
  ArrowLeftIcon,
  ArrowRightIcon,
  CameraIcon,
  CircleIcon,
  EllipsisIcon,
  GlobeIcon,
  LockIcon,
  PlusIcon,
  RotateCwIcon,
  SmartphoneIcon,
  XIcon,
} from "../../icons";
import { useRef, useState, type ReactNode } from "react";
import { siteIconUrl } from "../../lib/siteIcons";
import { TicketImg } from "../TicketImg";
import { domainOf } from "../../lib/kinbot/browserActions";
import { profileLabel, type BrowserTab } from "../../lib/previewApi";
import type { Tone } from "../../lib/kinbot/browserState";
import { Menu, Modal, type MenuItem } from "../ui";
import { t } from "../../lib/i18n";

export const ZOOMS = [0.5, 0.75, 1, 1.25, 1.5, 2] as const;
/** Presets of the device toolbar: the page is resized to this many CSS pixels (T3 `resize`). */
export const DEVICES = [
  {
    id: "phone",
    get label() {
      return t("words.phone");
    },
    width: 390,
    height: 844,
  },
  {
    id: "tablet",
    get label() {
      return t("words.tablet");
    },
    width: 820,
    height: 1180,
  },
  {
    id: "laptop",
    get label() {
      return t("words.laptop");
    },
    width: 1280,
    height: 800,
  },
] as const;

function SiteIcon({ domain, size = 14 }: { domain: string | null; size?: number }) {
  const [broken, setBroken] = useState<string | null>(null);
  if (!domain || broken === domain) return <GlobeIcon size={size} aria-hidden="true" className="kin-bv-muted" />;
  return (
    <TicketImg
      src={siteIconUrl(domain)}
      alt=""
      width={size}
      height={size}
      className="kin-bv-favicon"
      onBroken={() => setBroken(domain)}
    />
  );
}

export function Pill({ label, tone }: { label: string; tone: Tone }) {
  return (
    <span className="kin-bv-pill" data-tone={tone} role="status">
      <i aria-hidden="true" />
      {label}
    </span>
  );
}

export function BrowserTabs({
  tabs,
  tab,
  pending,
  canClose,
  onSelect,
  onNew,
  onClose,
  pill,
  actions,
}: {
  tabs: BrowserTab[];
  tab: BrowserTab | undefined;
  pending: boolean;
  canClose: boolean;
  onSelect: (tabId: string) => void;
  onNew: () => void;
  onClose: (tabId: string) => void;
  pill: { label: string; tone: Tone } | null;
  actions?: ReactNode;
}) {
  return (
    <div className="kin-bv-tabs">
      <ScrollStrip role="tablist" aria-label={t("bchrome.tabs")} outer="kin-bv-strip" className="kin-bv-tablist">
        {tabs.map((entry) => (
          <div key={entry.tabId} className="kin-bv-tab" data-active={entry.tabId === tab?.tabId ? "" : undefined}>
            <button
              type="button"
              role="tab"
              aria-selected={entry.tabId === tab?.tabId}
              onClick={() => onSelect(entry.tabId)}
              title={entry.title || entry.url}
            >
              <SiteIcon domain={domainOf(entry.url)} />
              <span>{entry.title || domainOf(entry.url) || t("words.newTab")}</span>
            </button>
            {canClose && (
              <button
                type="button"
                className="kin-bv-tab-x"
                aria-label={t("words.closeNamed", { name: entry.title || "tab" })}
                disabled={pending}
                onClick={() => onClose(entry.tabId)}
              >
                <XIcon size={12} />
              </button>
            )}
          </div>
        ))}
        <button
          type="button"
          className="kin-bv-icon"
          aria-label={t("bchrome.openTab")}
          disabled={pending}
          onClick={onNew}
        >
          <PlusIcon size={14} />
        </button>
      </ScrollStrip>
      {pill && <Pill label={pill.label} tone={pill.tone} />}
      {actions}
    </div>
  );
}

export function BrowserToolbar({
  tab,
  canAct,
  zoom,
  onZoom,
  device,
  onDevice,
  onDeviceSize,
  recording,
  onRecord,
  onShot,
  send,
  onNavigate,
  onClearProfile,
  level = "full",
}: {
  tab: BrowserTab | undefined;
  canAct: boolean;
  zoom: number;
  onZoom: (zoom: number) => void;
  device: boolean;
  onDevice: () => void;
  onDeviceSize: (size: { width: number; height: number } | null) => void;
  recording: boolean;
  onRecord: () => void;
  onShot: () => void;
  send: (message: Record<string, unknown>) => boolean;
  onNavigate: (url: string) => string | null;
  onClearProfile: () => void;
  /** Everything (the card, the full screen), the basics (the side panel), or the address alone (a phone). */
  level?: "full" | "basic" | "compact";
}) {
  const compact = level === "compact",
    basic = level !== "full";
  const more = useRef<HTMLButtonElement>(null);
  const zoomButton = useRef<HTMLButtonElement>(null);
  const [menu, setMenu] = useState<{ kind: "more" | "zoom"; x: number; y: number } | null>(null);
  // What is being typed in the address, or null while it shows the page's own.
  const [draft, setDraft] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const address = draft ?? tab?.url ?? "";
  const gated = canAct ? undefined : t("bchrome.takeToUse");
  const open = (kind: "more" | "zoom", el: HTMLElement | null) => {
    const box = el?.getBoundingClientRect();
    setMenu(menu?.kind === kind ? null : { kind, x: box ? box.right : 0, y: box ? box.bottom + 4 : 0 });
  };
  // The default profile is T3 Code's own, shared with its tabs and every Bot on it: it is never labelled with a Bot's name.
  const shared = tab?.profileId === "default";
  const profile = shared ? t("words.sharedProfile") : profileLabel(tab?.profileId ?? null).replace(/^Profile: /, "");
  const profileTip = shared ? t("bchrome.sharedTip") : profileLabel(tab?.profileId ?? null);
  const items = (kind: "more" | "zoom"): MenuItem[] =>
    kind === "zoom"
      ? ZOOMS.map((value) => ({
          label: `${Math.round(value * 100)}%`,
          detail: value === zoom ? t("bchrome.current") : undefined,
          onSelect: () => onZoom(value),
        }))
      : [
          {
            label: t("bchrome.hardReload"),
            disabled: !canAct,
            detail: gated,
            onSelect: () => void send({ type: "reload", ignoreCache: true }),
          },
          {
            label: t("bchrome.stopLoading"),
            disabled: !canAct || tab?.status !== "Loading",
            detail: gated,
            onSelect: () => void send({ type: "stopLoading" }),
          },
          "divider",
          {
            label: t("bchrome.copyAddress"),
            disabled: !tab?.url,
            onSelect: () => void navigator.clipboard?.writeText(tab?.url ?? "").catch(() => undefined),
          },
          {
            label: t("bchrome.openSystem"),
            disabled: !tab?.url,
            detail: t("bchrome.openYours"),
            onSelect: () => void window.open(tab?.url, "_blank", "noopener,noreferrer"),
          },
          "divider",
          {
            label: t("bchrome.clearMore"),
            detail: shared ? t("bchrome.clearShared") : undefined,
            danger: true,
            disabled: !tab || tab.profileId === "incognito",
            onSelect: onClearProfile,
          },
          { label: t("bchrome.find"), disabled: true, detail: t("bchrome.onlyT3") },
          { label: t("bchrome.devtools"), disabled: true, detail: t("bchrome.onlyT3") },
        ];
  const submit = (event: React.FormEvent) => {
    event.preventDefault();
    const problem = onNavigate(address);
    setError(problem);
    if (!problem) setDraft(null);
  };
  return (
    <div className="kin-bv-toolbar" data-compact={compact ? "" : undefined}>
      {!compact && (
        <>
          <button
            type="button"
            className="kin-bv-icon"
            aria-label={t("words.back")}
            title={gated ?? t("words.back")}
            disabled={!canAct}
            onClick={() => void send({ type: "history", delta: -1 })}
          >
            <ArrowLeftIcon size={15} />
          </button>
          <button
            type="button"
            className="kin-bv-icon"
            aria-label={t("words.forward")}
            title={gated ?? t("words.forward")}
            disabled={!canAct}
            onClick={() => void send({ type: "history", delta: 1 })}
          >
            <ArrowRightIcon size={15} />
          </button>
        </>
      )}
      <button
        type="button"
        className="kin-bv-icon"
        aria-label={t("words.reload")}
        title={gated ?? t("words.reload")}
        disabled={!canAct}
        onClick={() => void send({ type: "reload" })}
      >
        <RotateCwIcon size={15} />
      </button>
      <form className="kin-bv-address" onSubmit={submit} data-invalid={error ? "" : undefined}>
        {tab?.url.startsWith("https:") ? (
          <LockIcon size={12} aria-hidden="true" />
        ) : (
          <GlobeIcon size={12} aria-hidden="true" />
        )}
        {canAct ? (
          <input
            aria-label={t("words.browserAddress")}
            aria-invalid={error ? true : undefined}
            type="text"
            inputMode="url"
            autoComplete="off"
            spellCheck={false}
            value={address}
            onFocus={() => setDraft(tab?.url ?? "")}
            onBlur={() => {
              setDraft(null);
              setError(null);
            }}
            onChange={(event) => setDraft(event.target.value)}
            placeholder={t("words.enterAddress")}
          />
        ) : (
          <span className="kin-bv-url" title={tab?.url}>
            {tab?.url ? tab.url.replace(/^https?:\/\//, "") : t("bchrome.noPage")}
          </span>
        )}
        {!compact && tab && (
          <span className="kin-bv-profile" title={profileTip}>
            {profile}
          </span>
        )}
      </form>
      {error && (
        <span role="alert" className="sr-only">
          {error}
        </span>
      )}
      {!basic && (
        <>
          <button
            ref={zoomButton}
            type="button"
            className="kin-bv-zoom"
            aria-haspopup="menu"
            aria-label={t("bchrome.zoom", { percent: Math.round(zoom * 100) })}
            onClick={() => open("zoom", zoomButton.current)}
          >
            {Math.round(zoom * 100)}%
          </button>
          <button
            type="button"
            className="kin-bv-icon"
            aria-label={t("bchrome.deviceBar")}
            aria-pressed={device}
            title={gated ?? t("bchrome.deviceBar")}
            data-on={device ? "" : undefined}
            onClick={onDevice}
          >
            <SmartphoneIcon size={15} />
          </button>
        </>
      )}
      {!compact && (
        <button type="button" className="kin-bv-icon" aria-label={t("bchrome.picture")} onClick={onShot}>
          <CameraIcon size={15} />
        </button>
      )}
      {!basic && (
        <>
          <button
            type="button"
            className="kin-bv-icon"
            aria-label={recording ? t("bchrome.stopRec") : t("bchrome.record")}
            aria-pressed={recording}
            data-rec={recording ? "" : undefined}
            onClick={onRecord}
          >
            <CircleIcon size={15} />
          </button>
        </>
      )}
      <button
        ref={more}
        type="button"
        className="kin-bv-icon"
        aria-haspopup="menu"
        aria-label={t("words.more")}
        onClick={() => open("more", more.current)}
      >
        <EllipsisIcon size={15} />
      </button>
      {menu && <Menu items={items(menu.kind)} x={menu.x} y={menu.y} flipX={menu.x} onClose={() => setMenu(null)} />}
      {device && !basic && (
        <div className="kin-bv-devices" role="group" aria-label={t("bchrome.sizes")}>
          {DEVICES.map((entry) => (
            <button key={entry.id} type="button" disabled={!canAct} title={gated} onClick={() => onDeviceSize(entry)}>
              {entry.label}
              <small>
                {entry.width} × {entry.height}
              </small>
            </button>
          ))}
          <button type="button" disabled={!canAct} title={gated} onClick={() => onDeviceSize(null)}>
            {t("bchrome.fit")}
          </button>
        </div>
      )}
    </div>
  );
}

/**
 * The confirm before "Clear cookies and cache". T3 removes the profile's whole folder, so every site in it signs out, for every tab
 * on it. A private profile has nothing to clear; the shared one (T3 Code's own, and every Bot's that does not have its own) is said
 * to be shared, in full, and its name has to be typed back before the button works.
 */
export function ClearProfileConfirm({
  offer,
  botName,
  busy,
  error,
  onCancel,
  onConfirm,
}: {
  offer: { profileId: string; shared: boolean } | null;
  botName: string;
  busy: boolean;
  error: string | null;
  onCancel: () => void;
  onConfirm: (typed: string) => void;
}) {
  const [typed, setTyped] = useState("");
  const needsName = !!offer?.shared;
  return (
    <Modal onClose={onCancel} title={t("bchrome.clearAsk")} label={t("bchrome.clear")}>
      <div className="kin-bv-confirm">
        {!offer ? (
          <p>{error ?? t("bchrome.checkingProfile")}</p>
        ) : offer.shared ? (
          <>
            <p className="kin-bv-warn">{t("bchrome.clearSharedText")}</p>
            <p>
              {t("bchrome.clearTypeStart", { name: botName })} <b>{offer.profileId}</b> {t("bchrome.clearTypeEnd")}
            </p>
            <input
              className="kin-bv-field"
              aria-label={t("bchrome.typeName")}
              autoComplete="off"
              spellCheck={false}
              value={typed}
              onChange={(event) => setTyped(event.target.value)}
            />
          </>
        ) : (
          <p>{t("bchrome.clearOne", { name: botName, profile: offer.profileId })}</p>
        )}
        {offer && error && (
          <p role="alert" className="kin-bv-danger">
            {error}
          </p>
        )}
        <div>
          <button type="button" onClick={onCancel}>
            {t("bchrome.keepThem")}
          </button>
          <button
            type="button"
            data-danger=""
            disabled={busy || !offer || (needsName && typed !== offer.profileId)}
            onClick={() => onConfirm(typed)}
          >
            {busy ? t("words.clearing") : t("words.clearShort")}
          </button>
        </div>
      </div>
    </Modal>
  );
}
