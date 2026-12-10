// The sidebar's corner for What's new (boards "25 · What's new · State sheet"): above the footer, a "What's new · v0.2.2" row
// with a slowly pulsing dot until the notes are read; after that only an icon next to Settings; on the collapsed rail, the
// icon with the dot. While an update waits for a restart the corner shows only "Restart for X" (Sidebar's UpdateButton),
// so none of this draws then. And the host: it loads the notes once and opens the dialog by itself, once, when it may.
import { useEffect, useRef, useState } from "react";
import { clsx } from "clsx";
import { SparklesIcon } from "../../icons";
import { api } from "../../lib/api";
import { t } from "../../lib/i18n";
import {
  isUnseen,
  requestOnScreen,
  typingNow,
  hasUnsentDraft,
  unseenEntries,
  wantsToOpen,
  whatsNewMayOpen,
} from "../../lib/kinbot/whatsNew";
import { loadWhatsNew, openedFor, rememberOpened, takeRefocus, useWhatsNew } from "../../lib/kinbot/whatsNewStore";
import { statsQuestionPending, useStatsPromptMayOpen } from "../../lib/kinbot/usageStatsPrompt";
import { openDialog, useApp } from "../../store";
import { useUpdateNotice } from "../RemoteAccess";
import { WHATS_NEW_TRIGGER } from "./WhatsNew";

/** What the corner shows: the running version and whether its notes are unread. `unseen` is false until the answer is in. */
function useBadgeState() {
  const answer = useWhatsNew((store) => store.answer);
  const seen = useApp((state) => state.settings?.whatsNewSeen ?? null);
  const current = answer?.current ?? null;
  return { current, unseen: isUnseen(seen, current) };
}

/** An update waits for a restart: the corner is its, and What's new waits for the version to come in. (The host polls once for all.) */
const useRestartPending = () => useWhatsNew((store) => store.restart !== null);

const open = () => openDialog({ kind: "whats-new" });

/** The dot: green, pulsing slowly while the notes are unread (off with reduced motion); it shrinks away when they are read. */
function Dot() {
  return <span className="wn-dot" aria-hidden="true" />;
}

/** The expanded sidebar's row above the footer: "What's new  v0.2.2  ●". Only while the notes are unread. */
export function WhatsNewBadge() {
  const { current, unseen } = useBadgeState();
  const restart = useRestartPending();
  if (!unseen || !current || restart) return null;
  return (
    <button
      type="button"
      {...{ [WHATS_NEW_TRIGGER]: "" }}
      onClick={open}
      aria-label={t("whatsNew.badgeUnseen", { version: current })}
      title={t("whatsNew.badge")}
      className="wn-badge"
    >
      <SparklesIcon size={16} aria-hidden="true" className="wn-badge-icon" />
      <span className="wn-badge-name">{t("whatsNew.badge")}</span>
      <span className="wn-badge-version">v{current}</span>
      <Dot />
    </button>
  );
}

/**
 * The icon alone: next to Settings once the notes are read, on the collapsed rail and in the phone's toolbar always (with the
 * dot while unread). `shown` is for the footer, which has the row instead while the notes are unread.
 */
export function WhatsNewIconButton({
  large = false,
  onlySeen = false,
  className,
}: {
  large?: boolean;
  /** The footer: the row has the unread notes, so the icon only shows once they are read. */
  onlySeen?: boolean;
  className?: string;
}) {
  const { current, unseen } = useBadgeState();
  const restart = useRestartPending();
  const visible = !restart && !(onlySeen && unseen);
  const button = useRef<HTMLButtonElement>(null);
  // "Got it" took the badge away while it had the focus: the icon that replaces it takes it.
  useEffect(() => {
    if (visible && takeRefocus()) button.current?.focus({ preventScroll: true });
  }, [visible]);
  if (!visible) return null;
  return (
    <button
      ref={button}
      type="button"
      {...{ [WHATS_NEW_TRIGGER]: "" }}
      onClick={open}
      aria-label={unseen && current ? t("whatsNew.badgeUnseen", { version: current }) : t("whatsNew.open")}
      title={t("whatsNew.badge")}
      className={clsx("wn-icon-button", large ? "size-11" : "size-[34px]", className)}
    >
      <SparklesIcon size={large ? 21 : 16} aria-hidden="true" />
      {unseen && <Dot />}
    </button>
  );
}

/** How long the person must leave the keyboard and pointer alone before the dialog may arrive; the tick looks this often. */
const TICK_MS = 500;

/**
 * Loads What's new once the settings are in, and opens the dialog by itself, once per version, when the person won't lose
 * anything to it: a version marked important is unseen, nothing else is open, the first-run guide and the usage-stats
 * question are done, no approval waits on screen, no draft is unsent, and the keyboard and pointer have been quiet.
 */
export function WhatsNewHost() {
  const seen = useApp((state) => state.settings?.whatsNewSeen);
  const { status, answer } = useWhatsNew();
  const guideCalm = useStatsPromptMayOpen();
  const update = useUpdateNotice();
  const restart = update?.installable ? update.version : null;
  useEffect(() => useWhatsNew.setState({ restart }), [restart]);
  // Settings not loaded (undefined) waits; a gateway with no baseline yet (null) asks for the running version alone.
  useEffect(() => {
    if (seen !== undefined) void loadWhatsNew(seen);
  }, [seen]);

  const lastInput = useRef(0);
  useEffect(() => {
    lastInput.current = performance.now(); // the page just loaded: that counts as the person's last touch
    const touch = () => void (lastInput.current = performance.now());
    const events = ["keydown", "pointerdown", "touchstart", "wheel"] as const;
    for (const name of events) window.addEventListener(name, touch, { capture: true, passive: true });
    return () => {
      for (const name of events) window.removeEventListener(name, touch, { capture: true });
    };
  }, []);

  const unseen = status === "ready" ? unseenEntries(answer, seen) : [];
  // An update waits for its restart: the notes of everything since come together in one dialog after it, not one now and one then.
  const restartWaiting = useRestartPending();
  const wants = !restartWaiting && wantsToOpen(unseen, openedFor());
  const newest = unseen[0]?.version ?? null;
  const [arming, setArming] = useState(false);
  const retryAt = useRef(0); // the usage-stats question is open: look again in a while, not every tick
  useEffect(() => {
    if (!wants || !newest || arming) return;
    const tick = window.setInterval(() => {
      if (performance.now() < retryAt.current) return;
      const calm = whatsNewMayOpen({
        wants: true,
        dialogOpen:
          useApp.getState().dialog !== null || document.querySelector('[role="dialog"], [role="menu"]') !== null,
        guideBusy: !guideCalm,
        statsPending: false,
        requestOnScreen: requestOnScreen(document),
        draftInProgress: typingNow(document) || hasUnsentDraft(localStorage),
        hidden: document.hidden,
        idleFor: performance.now() - lastInput.current,
      });
      if (!calm) return;
      window.clearInterval(tick);
      setArming(true);
      // The usage-stats question is asked first when it is due: answer it, then this one has its calm moment.
      void api
        .telemetry()
        .then((state) => !statsQuestionPending(state))
        .catch(() => true)
        .then((free) => {
          setArming(false);
          if (!free) retryAt.current = performance.now() + 15_000;
          if (!free || useApp.getState().dialog !== null) return;
          rememberOpened(newest);
          openDialog({ kind: "whats-new", auto: true });
        });
    }, TICK_MS);
    return () => window.clearInterval(tick);
  }, [wants, newest, arming, guideCalm]);
  return null;
}
