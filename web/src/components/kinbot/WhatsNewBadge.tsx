// The sidebar's corner for What's new (boards "25 · What's new · State sheet"): above the footer, a "What's new · v0.2.2" row
// with a slowly pulsing dot until the notes are read; after that only an icon next to Settings; on the collapsed rail, the
// icon with the dot. While an update waits for a restart the corner shows only "Restart for X" (Sidebar's UpdateButton),
// so none of this draws then. And the host: it loads the notes and opens the dialog by itself, once, when it may.
// The sidebar's corner for What's new (boards "25 · What's new · State sheet"): above the footer, a "What's new · v0.2.2" row
// with a slowly pulsing dot until the notes are read; after that only an icon next to Settings; on the collapsed rail, the
// icon with the dot. While an update waits for a restart the corner shows only "Restart for X" (Sidebar's UpdateButton),
// so none of this draws then. And the host: it loads the notes once and opens the dialog by itself, once, when it may.
import { useEffect, useLayoutEffect, useRef } from "react";
import { clsx } from "clsx";
import { SparklesIcon } from "../../icons";
import { api } from "../../lib/api";
import { chatDraft } from "../../lib/chatDrafts";
import { t } from "../../lib/i18n";
import { hasOpenOverlay } from "../../lib/kinbot/overlayExit";
import { usePresence } from "../../lib/kinbot/presence";
import { useSystemInfo, watchSystem } from "../../lib/kinbot/systemInfo";
import { IDLE_MS, isUnseen, typingNow, unseenEntries, wantsToOpen, whatsNewMayOpen } from "../../lib/kinbot/whatsNew";
import { loadWhatsNew, openedFor, rememberOpened, takeRefocus, useWhatsNew } from "../../lib/kinbot/whatsNewStore";
import { statsQuestionPending, useStatsPromptMayOpen } from "../../lib/kinbot/usageStatsPrompt";
import { botMainThreadKey, openDialog, useApp } from "../../store";
import { useUpdateNotice } from "../RemoteAccess";
import { useAwaitsOwner } from "./useAwaitsOwner";
import { WHATS_NEW_TRIGGER } from "./WhatsNew";

/** What the corner shows: the running version and whether its notes are unread. `unseen` is false until the answer is in. */
function useBadgeState() {
  const answer = useWhatsNew((store) => store.answer);
  const seen = useApp((state) => state.settings?.whatsNewSeen ?? null);
  const current = answer?.current ?? null;
  return { current, unseen: isUnseen(seen, current) };
}

/**
 * The corner is What's new's: no update waits for a restart there ("Restart for X", Sidebar's UpdateButton, reads the same answer).
 * Before the gateway has been asked nobody knows, so neither shows.
 */
function useCornerFree() {
  const update = useUpdateNotice();
  const asked = useSystemInfo((store) => store.asked);
  return asked && !update?.installable;
}

const open = () => openDialog({ kind: "whats-new" });

/** The dot: green, pulsing slowly while the notes are unread (off with reduced motion); it shrinks away when they are read. */
function Dot({ leaving = false }: { leaving?: boolean }) {
  return <span className="wn-dot" data-leaving={leaving ? "" : undefined} aria-hidden="true" />;
}

/** The expanded sidebar's row above the footer: "What's new  v0.2.2  ●". Only while the notes are unread. */
export function WhatsNewBadge() {
  const { current, unseen } = useBadgeState();
  const free = useCornerFree();
  // Read: the dot shrinks and the row fades before it goes.
  const { mounted, leaving } = usePresence(unseen && free);
  if (!mounted || !current || !free) return null;
  return (
    <button
      type="button"
      {...{ [WHATS_NEW_TRIGGER]: "" }}
      data-leaving={leaving ? "" : undefined}
      inert={leaving}
      onClick={open}
      aria-label={t("whatsNew.badgeUnseen", { version: current })}
      title={t("whatsNew.badge")}
      className="wn-badge"
    >
      <SparklesIcon size={16} aria-hidden="true" className="wn-badge-icon" />
      <span className="wn-badge-name">{t("whatsNew.badge")}</span>
      <span className="wn-badge-version">v{current}</span>
      <Dot leaving={leaving} />
    </button>
  );
}

/**
 * The icon alone: next to Settings once the notes are read, on the collapsed rail and in the phone's toolbar always (with the
 * dot while unread). `shown` is for the footer, which has the row instead while the notes are unread.
 */
export function WhatsNewIconButton({
  large = false,
  rail = false,
  onlySeen = false,
  className,
}: {
  large?: boolean;
  /** The collapsed rail: a green tile. */
  rail?: boolean;
  /** The footer: the row has the unread notes, so the icon only shows once they are read. */
  onlySeen?: boolean;
  className?: string;
}) {
  const { current, unseen } = useBadgeState();
  const free = useCornerFree();
  const dot = usePresence(unseen);
  const visible = free && !(onlySeen && unseen);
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
      data-rail={rail ? "" : undefined}
      className={clsx("wn-icon-button", large ? "size-11" : "size-[34px]", className)}
    >
      <SparklesIcon size={large ? 21 : 16} aria-hidden="true" />
      {dot.mounted && <Dot leaving={dot.leaving} />}
    </button>
  );
}

/** How often the host looks for the calm moment. */
const TICK_MS = 500;

/** The conversation on screen has something typed, attached or undelivered in its composer. A draft left in another one can wait. */
function openDraftUnsent(): boolean {
  const { page, selected, bots, selectedThreadId } = useApp.getState();
  const bot = selected && !page ? bots[selected] : undefined;
  if (!bot) return false;
  const draft = chatDraft(bot, selectedThreadId ?? botMainThreadKey(bot)).getSnapshot();
  return Boolean(draft.text.trim() || draft.attachments.length || draft.failed.length);
}

/**
 * Loads What's new once the settings are in (and again, after a failure, when the network or the person comes back), and opens
 * the dialog by itself, once per version: see `Arrival`.
 */
export function WhatsNewHost() {
  const seen = useApp((state) => state.settings?.whatsNewSeen);
  const { status, answer } = useWhatsNew();
  useEffect(watchSystem, []);
  // Settings not loaded (undefined) waits; a gateway with no baseline yet (null) asks for the running version alone.
  useEffect(() => {
    if (seen !== undefined) void loadWhatsNew(seen);
  }, [seen]);
  const failed = status === "error";
  useEffect(() => {
    if (!failed || seen === undefined) return;
    const again = () => {
      if (!document.hidden) void loadWhatsNew(seen);
    };
    window.addEventListener("online", again);
    document.addEventListener("visibilitychange", again);
    return () => {
      window.removeEventListener("online", again);
      document.removeEventListener("visibilitychange", again);
    };
  }, [failed, seen]);

  // An update waits for its restart: the notes of everything since come together in one dialog after it, not one now and one then.
  const corner = useCornerFree();
  const guideCalm = useStatsPromptMayOpen();
  const unseen = status === "ready" ? unseenEntries(answer, seen) : [];
  const newest = unseen[0]?.version;
  return newest && corner && wantsToOpen(unseen, null) ? <Arrival newest={newest} guideCalm={guideCalm} /> : null;
}

/**
 * Waits for the moment the dialog may arrive without costing the person anything: nothing else is open, the first-run guide and
 * the usage-stats question are done, nothing waits on them, the open conversation has no draft, and the hands are off the keyboard
 * and the pointer. The moment is looked at again after the gateway's answer, which can take a while.
 */
function Arrival({ newest, guideCalm }: { newest: string; guideCalm: boolean }) {
  const awaits = useAwaitsOwner();
  const now = useRef({ awaits, guideCalm });
  useLayoutEffect(() => {
    now.current = { awaits, guideCalm };
  });

  const lastInput = useRef(0);
  useEffect(() => {
    const touch = () => void (lastInput.current = performance.now());
    touch(); // the page just loaded: that counts as the person's last touch
    // A layout change under a still mouse makes the browser send moves that go nowhere.
    let at = "";
    const move = (event: PointerEvent) => {
      const here = `${event.screenX},${event.screenY}`;
      if (here !== at) touch();
      at = here;
    };
    const events = ["keydown", "pointerdown", "touchstart", "wheel", "focus"] as const;
    for (const name of events) window.addEventListener(name, touch, { capture: true, passive: true });
    window.addEventListener("pointermove", move, { capture: true, passive: true });
    document.addEventListener("visibilitychange", touch);
    return () => {
      for (const name of events) window.removeEventListener(name, touch, { capture: true });
      window.removeEventListener("pointermove", move, { capture: true });
      document.removeEventListener("visibilitychange", touch);
    };
  }, []);

  useEffect(() => {
    let live = true;
    let asking = false;
    let retryAt = 0; // the usage-stats question is open, or the gateway didn't answer: look again in a while, not every tick
    const calm = () => {
      const idleFor = performance.now() - lastInput.current;
      // The cheap ones first: this runs twice a second, in hidden tabs too.
      if (document.hidden || idleFor < IDLE_MS) return false;
      return whatsNewMayOpen({
        wants: openedFor() !== newest, // another tab may have opened it since
        dialogOpen: useApp.getState().dialog !== null || hasOpenOverlay(),
        guideBusy: !now.current.guideCalm,
        statsPending: false,
        awaitsOwner: now.current.awaits,
        draftInProgress: typingNow(document) || openDraftUnsent(),
        hidden: document.hidden,
        idleFor,
      });
    };
    /** The usage-stats question is asked first when it is due, and another device may have read the notes since this page loaded. */
    const arrive = async () => {
      const [stats, settings] = await Promise.all([api.telemetry().catch(() => null), api.settings()]);
      if (!live) return;
      const read = settings.whatsNewSeen ?? null;
      const mine = useApp.getState().settings;
      if (mine && isUnseen(mine.whatsNewSeen, read)) {
        useApp.setState({ settings: { ...mine, whatsNewSeen: read } });
        if (!isUnseen(read, newest)) return;
      }
      if (stats && statsQuestionPending(stats)) return void (retryAt = performance.now() + 15_000);
      if (!calm()) return;
      rememberOpened(newest);
      openDialog({ kind: "whats-new", auto: true });
    };
    const tick = window.setInterval(() => {
      if (asking || performance.now() < retryAt || !calm()) return;
      asking = true;
      void arrive()
        .catch(() => void (retryAt = performance.now() + 15_000))
        .finally(() => void (asking = false));
    }, TICK_MS);
    return () => {
      live = false;
      window.clearInterval(tick);
    };
  }, [newest]);
  return null;
}
