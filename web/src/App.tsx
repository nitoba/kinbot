import { useWatchSpend } from "./lib/fork/spendStore"; // fork
import { Component, lazy, Suspense, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import clsx from "clsx"; // fork
import { usePresence } from "./lib/fork/presence"; // fork: the details panel slides in and out
import { Avatar } from "./components/Avatar";
import { BotMapPage as BotMap } from "./components/fork/BotMapPage"; // fork: the Bot map as an org chart (components/BotMap.tsx is left untouched and unused)
import { Chat } from "./components/Chat";
import { RemoteThread } from "./components/RemoteThread";
import { Details } from "./components/Details";
import { BrowserFloat, BrowserFull, BrowserSide } from "./components/fork/BrowserPlaces"; // fork: T3's browser beside the chat, floating, in a window (#119)
import { parseWindowHash } from "./lib/fork/browserPlace";
import { useSurface } from "./lib/fork/browserSurface";
import { ConnectApps } from "./components/ConnectApps";
import { RenameBotDialog } from "./components/NewBotDialog";
import { SearchDialog } from "./components/SearchDialog"; // fork: ⌘K opens at once (and is one chunk with the app)
import { DeleteBotDialog } from "./components/fork/DeleteBot"; // fork: Kinbot's Delete bot (type the name, Archive instead)
import { NewBot } from "./components/fork/NewBot"; // fork: "New bot in 2 steps" replaces Threebot's single sheet
import { AdoptProjectDialog } from "./components/fork/AdoptProject"; // fork: Kinbot's "Make a bot from a project" (delivery 8)
import { WhatsNew } from "./components/fork/WhatsNew"; // fork
import { UpdateNotice } from "./components/fork/UpdateNotice"; // fork: "New version · Reload"
import { OpenOnPhone as MobileDialog } from "./components/fork/OpenOnPhone"; // fork: Kinbot's Open on phone (the QR beside its routes)
import { SettingsPage } from "./components/fork/SettingsPage"; // fork: Settings as a page (components/SettingsDialog.tsx is left untouched and unused)
import { UsageStatsPrompt } from "./components/UsageStats";
import { Sidebar } from "./components/Sidebar";
import { useAutoUpdateNotice } from "./components/RemoteAccess";
import { RoomWorkspace } from "./components/fork/RoomWorkspace"; // fork: the room beside its discussions
import { WorkBoardPage as WorkPage } from "./components/fork/WorkBoard"; // fork: the Work board replaces Threebot's list (components/Work.tsx)
import { NeedsYouPage } from "./components/fork/NeedsYou"; // fork
import { HealthPage } from "./components/fork/HealthPage"; // fork: the Health page
import { useWatchHealth } from "./lib/fork/health"; // fork
import { AllChatsPage } from "./components/fork/AllChats"; // fork
import { RoutinesPage } from "./components/fork/Routines"; // fork
import { MemoryPage } from "./components/fork/MemoryPage"; // fork (#66): What a bot knows about you
import { MemoryToaster } from "./components/fork/MemoryToast"; // fork (#66): the Undo toast
import { HomePage } from "./components/fork/Home"; // fork
import { WorkRows, useWorkOverview } from "./components/useWorkOverview";
import { ColumnDivider } from "./components/ColumnDivider";
import { Modal, Pill, Spinner } from "./components/ui";
import { boot, botMainThreadKey, botStatus, mainThread, machineOf, openDialog, openHome, select, setDetailsOpen, setMainBot, setSidebarCompact, updateBot, useApp, useProjectsOn, watchThread, type MainBotIntent } from "./store";
import { appBadgeCount, syncAppBadge } from "./lib/notification";
import { threadDot } from "./lib/notificationDots";
import { api } from "./lib/api";
import { comparePinnedBots, isPinnedBot } from "./lib/botRoles";
import { MOBILE_LAYOUT_QUERY } from "./lib/layout";
import { navigationFor, navigationUrl, readNavigation, restoreNavigation } from "./lib/navigation";
import { runBackGuard } from "./lib/backGuard";
import "./home-avatar.css";
import { applyLook, lookOf } from "./lib/fork/themeLook"; // fork: the look every device shares (#118)
import { useThemes, watchThemes } from "./lib/fork/themeStore"; // fork
import { migrateDeviceCorners } from "./lib/corners"; // fork
import { ThemeSafeBanner } from "./components/fork/ThemeSafeBanner"; // fork
import { PRODUCT_NAME } from "../../shared/brand.mts"; // fork
import { ChatList } from "./components/fork/ChatList"; // fork
import { settingsShortcut } from "./lib/fork/settingsShortcut"; // fork
import { Radio } from "./components/fork/Checkbox"; // fork: the app's radio, not the browser's
import { KinbotMark } from "./components/fork/KinbotMark"; // fork
import { useFavicon, useMarkState } from "./lib/fork/useMarkState"; // fork
import { FirstRun } from "./components/fork/FirstRun"; // fork: the first-run guide takes the place of the whole shell while it is active

// Upstream loads what a person opens on demand. The fork's own screens above stay in the main bundle, as before.
const ComputerOverlay = lazy(() => import("./components/ComputerOverlay").then((module) => ({ default: module.ComputerOverlay })));
const ShareDialog = lazy(() => import("./components/ShareDialog").then((module) => ({ default: module.ShareDialog })));
const ProjectsPage = lazy(() => import("./components/Projects").then((module) => ({ default: module.ProjectsPage })));
const RoomDialog = lazy(() => import("./components/RoomDialog").then((module) => ({ default: module.RoomDialog })));

function useTheme() {
  const settings = useApp((s) => s.settings);
  const themes = useThemes((s) => s.items);
  const loaded = !!settings;
  useEffect(() => { if (loaded) { watchThemes(); migrateDeviceCorners(settings?.corners); } }, [loaded]);
  const { theme, palette, themeId, corners, font, uiScale } = settings ?? {};
  useEffect(() => {
    const mq = matchMedia("(prefers-color-scheme: dark)");
    // fork: the look is a preset or one of your own themes (a preset with no light face, AMOLED and Graphite, wears Midnight's in light mode), plus corners, font and Interface size.
    const apply = () => applyLook(lookOf({ theme, palette, themeId, corners, font, uiScale }, themes.map((t) => t.theme), mq.matches));
    apply();
    mq.addEventListener("change", apply);
    return () => mq.removeEventListener("change", apply);
  }, [theme, palette, themeId, corners, font, uiScale, themes]);
}

function useShortcuts() {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const mod = e.metaKey || e.ctrlKey;
      if (!mod) return;
      if (e.key === "k") { e.preventDefault(); openDialog("search"); }
      else if (e.key === ",") { e.preventDefault(); settingsShortcut(); } // fork: on the Settings page, ⌘, goes to its search
      else if (e.key === "n" && !e.shiftKey) { e.preventDefault(); openDialog("new-bot"); }
      else if (e.key === "b") { e.preventDefault(); if (e.altKey) setDetailsOpen(!useApp.getState().detailsOpen); else setSidebarCompact(!useApp.getState().sidebarCompact); }
      else if (/^[1-9]$/.test(e.key)) {
        const bots = Object.values(useApp.getState().bots).filter((b) => !b.hidden);
        const pinned = bots.filter(isPinnedBot).sort(comparePinnedBots);
        const ordered = [...pinned, ...bots.filter((bot) => !isPinnedBot(bot))];
        const b = ordered[Number(e.key) - 1];
        if (b) { e.preventDefault(); select(b.slug); }
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
}

export default function App() {
  const auth = useApp((s) => s.auth);
  const announcement = useApp((s) => s.announcement);
  const picture = useApp(s => s.selected ? s.bots[s.selected]?.avatarImage : null);
  useFavicon(picture); // fork: the tab's icon follows the logo's state (a bot's own picture still wins)
  useTheme();
  useShortcuts();
  const browserWindow = useMemo(() => parseWindowHash(location.hash), []); // fork
  useEffect(() => {
    boot();
  }, []);
  if (auth === "unknown" || auth === "loading") return <div className="grid h-full place-items-center bg-app"><div role="status" className="flex items-center gap-2 text-[14px] text-muted"><Spinner size={16} />Loading Bot…</div></div>;
  if (auth === "error") return <div className="grid h-full place-items-center bg-app"><div className="flex w-full max-w-[340px] flex-col items-center px-5 text-center"><h1 className="text-[22px] font-medium">Couldn't load Bot</h1><p role="alert" className="mt-2 text-[13.5px] text-muted">Check your connection and try again.</p><Pill className="mt-5 h-10 w-full text-[14px]" onClick={() => { void boot(); }}>Try again</Pill><a href={`${location.pathname}${location.search}`} className="mt-3 text-[13.5px] text-muted underline">Reload page</a></div></div>;
  if (auth === "access") return <AccessLogin />;
  if (auth === "password") return <Login />;
  if (browserWindow) return <ErrorBoundary><BrowserWindow slug={browserWindow.slug} threadId={browserWindow.threadId} /></ErrorBoundary>; // fork: the separate window of the Browser view (#119)
  return (
    <ErrorBoundary>
      {/* Mounted from the first paint and filled on transitions only: a live region added with its
          text is skipped by screen readers, and the first paint is not an event worth announcing. */}
      <div className="sr-only" role="status" aria-live="polite" aria-atomic="true">{announcement}</div>
      <ThemeSafeBanner />{/* fork (#118): "Theme turned off" when opened with ?safe */}
      <SpendWatch />{/* fork: keeps what bots spend, and which are paused, fresh */}
      <FirstRun><Shell /></FirstRun>
    </ErrorBoundary>
  );
}

/** fork: the Browser view in a window of its own: the same app, opened on one Bot's browser, with no chat around it. */
function BrowserWindow({ slug, threadId }: { slug: string; threadId: string }) {
  const bot = useApp((s) => s.bots[slug]);
  useEffect(() => watchThread(threadId), [threadId]); // the window has no chat to keep the thread's items
  useEffect(() => { if (bot) document.title = `${bot.name}’s browser`; }, [bot]);
  if (!bot) return <div className="grid h-full place-items-center bg-app text-muted" role="status">Opening the browser…</div>;
  return <BrowserFull bot={bot} threadId={threadId} windowed />;
}

/** fork: the one place that watches spend for the whole app; faces, chats and Needs you read what it keeps. */
function SpendWatch() {
  useWatchSpend({ passive: true });
  useWatchHealth({ passive: true }); // fork: the brand's link and Needs you only need to know what is wrong
  return null;
}

class ErrorBoundary extends Component<{ children: ReactNode }, { error: Error | null }> {
  state = { error: null as Error | null };
  static getDerivedStateFromError(error: Error) {
    return { error };
  }
  render() {
    if (!this.state.error) return this.props.children;
    return (
      <div className="grid flex-1 place-items-center bg-chat p-8 text-center">
        <div>
          <div className="text-[15px] font-medium">Something went wrong</div>
          <div className="mt-2 max-w-[420px] font-mono text-[12px] text-muted">{this.state.error.message}</div>
          <Pill className="mt-4" onClick={() => this.setState({ error: null })}>Try again</Pill>
        </div>
      </div>
    );
  }
}

function useTitleBadge() {
  const bots = useApp((s) => s.bots);
  const threads = useApp((s) => s.threads);
  const previews = useApp((s) => s.previews);
  const quietRuns = useApp((s) => s.quietRuns);
  useEffect(() => {
    const n = Object.values(bots).filter((b) => !b.hidden && ["unread", "waiting"].includes(botStatus(b))).length;
    document.title = n ? `(${n}) ${PRODUCT_NAME}` : PRODUCT_NAME;
    // The PWA icon badge is for what needs a person (amber) only: unread replies and routine noise stay out.
    syncAppBadge(appBadgeCount(Object.values(bots).filter((bot) => !bot.hidden).map((bot) => threadDot(mainThread(bot)))));
  }, [bots, threads, previews, quietRuns]);
}

function WorkScope({ open, children }: { open: boolean; children: ReactNode }) {
  const rows = useWorkOverview(open);
  return <WorkRows.Provider value={rows}>{children}</WorkRows.Provider>;
}

function Shell() {
  useTitleBadge();
  const bots = useApp((s) => s.bots);
  const selected = useApp((s) => s.selected);
  const historicalBots = useApp((s) => s.historicalBots);
  const detailsOpen = useApp((s) => s.detailsOpen);
  const surface = useSurface(); // fork: where the Browser view is open (#119)
  const detailsWidth = useApp((s) => s.detailsWidth);
  const sidebarCompact = useApp((s) => s.sidebarCompact);
  const selectedThreadId = useApp((s) => s.selectedThreadId);
  const settings = useApp((s) => s.settings);
  const projectsOn = useProjectsOn();
  // Settings → Beta → Projects board off: the page (and links to it) lead home instead.
  const page = useApp((s) => (s.page === "projects" && !projectsOn ? null : s.page));
  const selectedRoom = useApp((s) => s.selectedRoom);
  const bot = selected ? bots[selected] ?? historicalBots[selected] : undefined;
  const activeThreadId = selectedThreadId ?? (bot ? botMainThreadKey(bot) : null);
  // fork (#119): the Browser view beside the chat takes the place of Details; floating it sits over the chat.
  const browserOpen = !!bot && surface.open?.slug === bot.slug ? surface.open : null;
  const sideOpen = !!browserOpen && surface.place === "beside";
  const detailsPresence = usePresence(detailsOpen || sideOpen, 190);
  // A thread on a machine Threebot reaches only through T3's link reads over the gateway.
  const remoteLinked = useApp((s) => { const route = machineOf(activeThreadId, s.machines)?.route; return route === "linked" || route === "none"; });
  const narrow = useNarrow();
  useNavigationHistory(narrow);

  useEffect(() => {
    if (settings && !projectsOn && useApp.getState().page === "projects") useApp.setState({ page: null, projectItemId: null });
  }, [settings, projectsOn]);

  // fork: with nothing selected the desktop app opens on Home (it used to open the first bot's chat).
  useEffect(() => {
    if (!narrow && !bot && !page && settings) openHome();
  }, [bot, narrow, page, settings]);

  const content = (
    <div className={clsx("flex h-full", narrow ? "bg-app" : "bg-sidebar")}>{/* fork: on the desktop the frame is the sidebar's own colour, the page sits inset in it */}
      <div className={narrow && (bot || page) ? "hidden" : "contents"}><Sidebar wide={narrow} /></div>
      {!narrow && !sidebarCompact && <ColumnDivider column="sidebar" />}
      <main data-inset={narrow ? undefined : ""} className={narrow ? bot || page ? "flex min-w-0 flex-1 overflow-hidden" : "hidden" : "kin-inset flex min-w-0 flex-1"}>{/* fork: the page in one rounded container (fork-inset.css) */}
        <Suspense fallback={<div className="grid flex-1 place-items-center bg-chat text-muted"><Spinner size={18} /></div>}>
        {page === "projects" ? (
          <ErrorBoundary key="projects"><ProjectsPage narrow={narrow} onBack={narrow ? () => history.back() : undefined} /></ErrorBoundary>
        ) : page === "map" ? (
          <BotMap narrow={narrow} onBack={narrow ? () => history.back() : () => useApp.setState({ page: null })} />
        ) : page === "work" ? (
          <WorkPage onBack={narrow ? () => history.back() : undefined} />
        ) : page === "needs" ? ( // fork: the Needs you page
          <NeedsYouPage narrow={narrow} onBack={narrow ? () => history.back() : () => useApp.setState({ page: null })} />
        ) : page === "health" ? ( // fork: the Health page
          <ErrorBoundary key="health"><HealthPage narrow={narrow} onBack={narrow ? () => history.back() : () => useApp.setState({ page: null })} /></ErrorBoundary>
        ) : page === "home" ? ( // fork: the Home page
          <ErrorBoundary key="home"><HomePage narrow={narrow} onBack={narrow ? () => history.back() : undefined} /></ErrorBoundary>
        ) : page === "chats" ? ( // fork: the All chats page
          <ErrorBoundary key="chats"><AllChatsPage narrow={narrow} onBack={narrow ? () => history.back() : () => useApp.setState({ page: null })} /></ErrorBoundary>
        ) : page === "settings" ? ( // fork: the Settings page
          <ErrorBoundary key="settings"><SettingsPage narrow={narrow} onBack={narrow ? () => history.back() : () => useApp.setState({ page: null })} /></ErrorBoundary>
        ) : page === "routines" ? ( // fork: the Routines page
          <ErrorBoundary key="routines"><RoutinesPage narrow={narrow} onBack={narrow ? () => history.back() : () => useApp.setState({ page: null })} /></ErrorBoundary>
        ) : page === "memory" ? ( // fork (#66): What a bot knows about you
          <ErrorBoundary key="memory"><MemoryPage narrow={narrow} onBack={narrow ? () => history.back() : () => useApp.setState({ page: null })} /></ErrorBoundary>
        ) : page === "room" && selectedRoom ? (
          <ErrorBoundary key={`room:${selectedRoom}`}><RoomWorkspace roomId={selectedRoom} onBack={narrow ? () => history.back() : undefined} /></ErrorBoundary> // fork: the room beside its discussions
        ) : bot ? (
          <ErrorBoundary key={bot.slug}>
            {!narrow && !remoteLinked && <ChatList bot={bot} />}{/* fork: the bot's chats */}
            {remoteLinked && activeThreadId
              ? <RemoteThread bot={bot} threadId={activeThreadId} onBack={narrow ? () => history.back() : undefined} />
              : <Chat bot={bot} threadId={activeThreadId} onBack={narrow ? () => history.back() : undefined} />}
            {/* fork: the panel stays mounted for its leave (it slides out; on a phone its dim fades out) */}
            {detailsPresence.mounted && <div data-leaving={detailsPresence.leaving ? "" : undefined} className={clsx("kin-details-wrap", narrow ? "fixed inset-0 z-40 flex justify-end bg-[var(--overlay)]" : "contents")} onClick={(event) => { if (narrow && event.target === event.currentTarget) setDetailsOpen(false); }}>
              {!narrow && <ColumnDivider key="divider" column="details" />}
              {sideOpen && browserOpen ? <BrowserSide key="browser" bot={bot} threadId={browserOpen.threadId} width={detailsWidth} /> : <Details key="details" bot={bot} threadId={remoteLinked ? botMainThreadKey(bot) : activeThreadId} />}
            </div>}
            {!narrow && surface.place === "floating" && browserOpen && <BrowserFloat key={browserOpen.threadId} bot={bot} threadId={browserOpen.threadId} />}
          </ErrorBoundary>
        ) : settings ? (
          <Welcome />
        ) : null}
        </Suspense>
      </main>
      <Dialogs />
      <MemoryToaster />{/* fork (#66): "Remembered … Undo ⌘Z" for what the bot you are looking at saves */}
    </div>
  );
  return <WorkScope open={page === "work" || page === "needs" || page === "home"}>{content}</WorkScope>;
}

function useNavigationHistory(narrow: boolean) {
  const narrowRef = useRef(narrow);
  narrowRef.current = narrow;
  useEffect(() => {
    const initialNarrow = narrowRef.current;
    if (initialNarrow) useApp.setState({ detailsOpen: false });
    const initial = navigationFor(useApp.getState(), initialNarrow);
    if (initialNarrow && initial.view !== "list") {
      history.replaceState({ view: "list" }, "", location.pathname);
      history.pushState(initial, "", navigationUrl(initial, location.pathname));
    } else history.replaceState(initial, "", navigationUrl(initial, location.pathname));
    let restoring = false;
    const onPop = (event: PopStateEvent) => {
      const route = readNavigation(event.state);
      if (!route) return;
      // An editor or confirmation opened inside a route can pin it: Back asks that surface to
      // close (or to keep an unsaved draft) instead of popping the screen underneath it.
      if (runBackGuard()) {
        const next = navigationFor(useApp.getState(), narrowRef.current);
        history.pushState(next, "", navigationUrl(next, location.pathname));
        return;
      }
      restoring = true;
      const s = useApp.getState();
      useApp.setState(restoreNavigation(route, { ...s.historicalBots, ...s.bots }));
      restoring = false;
    };
    window.addEventListener("popstate", onPop);
    const unsubscribe = useApp.subscribe((s, prev) => {
      const narrow = narrowRef.current;
      if (s.selected !== prev.selected) {
        if (s.selected) localStorage.setItem("bot.selected", s.selected);
        else localStorage.removeItem("bot.selected");
      }
      if (restoring) return;
      const chatChanged = s.selected !== prev.selected || s.selectedThreadId !== prev.selectedThreadId || s.page !== prev.page || s.settingsSection !== prev.settingsSection || s.projectItemId !== prev.projectItemId || s.selectedRoom !== prev.selectedRoom;
      if (chatChanged || s.searchResultRevision !== prev.searchResultRevision) {
        if (narrow && s.detailsOpen) {
          restoring = true;
          useApp.setState({ detailsOpen: false });
          restoring = false;
        }
        const next = navigationFor(useApp.getState(), narrow);
        history.pushState(next, "", navigationUrl(next, location.pathname));
        return;
      }
      if (s.exchangeBotSlug !== prev.exchangeBotSlug) {
        if (!s.exchangeBotSlug && history.state?.view === "exchange") history.back();
        else { const next = navigationFor(s, narrow); history.pushState(next, "", navigationUrl(next, location.pathname)); }
        return;
      }
      if (!narrow && s.dialog !== "search" && prev.dialog !== "search") return;
      const overlayOpen = (narrow && s.detailsOpen && s.selected) || s.dialog;
      const wasOpen = (narrow && prev.detailsOpen && prev.selected) || prev.dialog;
      if (overlayOpen && !wasOpen) { const next = navigationFor(s, narrow); history.pushState(next, "", navigationUrl(next, location.pathname)); }
      else if (!overlayOpen && wasOpen && history.state?.view === "overlay") history.back();
    });
    return () => { window.removeEventListener("popstate", onPop); unsubscribe(); };
  }, []);
  useEffect(() => {
    const current = navigationFor(useApp.getState(), narrow);
    history.replaceState(current, "", navigationUrl(current, location.pathname));
  }, [narrow]);
}

function useNarrow() {
  const [narrow, setNarrow] = useState(() => matchMedia(MOBILE_LAYOUT_QUERY).matches);
  useEffect(() => {
    const mq = matchMedia(MOBILE_LAYOUT_QUERY);
    const on = () => setNarrow(mq.matches);
    mq.addEventListener("change", on);
    return () => mq.removeEventListener("change", on);
  }, []);
  return narrow;
}

function Dialogs() {
  const dialog = useApp((s) => s.dialog);
  const toastMsg = useApp((s) => s.toast);
  const toastLink = useApp((s) => s.toastLink);
  useAutoUpdateNotice();
  const bots = useApp((s) => s.bots);
  return (
    <>
      <Suspense fallback={null}>
      {typeof dialog === "object" && dialog?.kind === "computer" && <ComputerOverlay slug={dialog.slug} />}
      {dialog === "new-bot" && <NewBot />}
      {dialog === "adopt-project" && <AdoptProjectDialog />}
      {dialog === "search" && <SearchDialog />}
      {dialog === "mobile" && <MobileDialog />}
      {typeof dialog === "object" && dialog?.kind === "share" && <ShareDialog shareId={dialog.id} />}
      {typeof dialog === "object" && dialog?.kind === "whats-new" && <WhatsNew />} {/* fork: the release notes dialog */}
      {dialog === "connect-apps" && <ConnectApps />}
      {typeof dialog === "object" && dialog?.kind === "connect-apps" && <ConnectApps initialUrl={dialog.url} />}
      {typeof dialog === "object" && dialog?.kind === "rename-bot" && <RenameBotDialog slug={dialog.slug} />}
      {typeof dialog === "object" && dialog?.kind === "room" && <RoomDialog roomId={dialog.id} />}
      {typeof dialog === "object" && dialog?.kind === "delete-bot" && (bots[dialog.slug]?.primary && Object.keys(bots).length > 1
        ? <MainBotDialog intent={{ kind: "delete", slug: dialog.slug }} />
        : <DeleteBotDialog slug={dialog.slug} />)}
      {typeof dialog === "object" && dialog?.kind === "main-bot" && <MainBotDialog intent={dialog.intent} initialSlug={dialog.initialSlug} />}
      </Suspense>
      <UsageStatsPrompt />
      <UpdateNotice /> {/* fork */}
      {toastMsg && <div className="pop-in fixed bottom-6 left-1/2 z-[70] w-max max-w-[calc(100vw-32px)] -translate-x-1/2 rounded-2xl bg-pill px-4 py-2 text-[13px] text-pill-fg shadow-[var(--shadow-pop)]" role="status">{toastMsg}{toastLink && <> <a href={toastLink.href} target="_blank" rel="noopener noreferrer" onClick={toastLink.open && ((e) => { e.preventDefault(); toastLink.open!(); useApp.setState({ toast: null, toastLink: null }); })} className="font-medium underline underline-offset-2">{toastLink.label}</a></>}</div>}
    </>
  );
}

function MainBotDialog({ intent, initialSlug }: { intent: MainBotIntent; initialSlug?: string }) {
  const bots = useApp((s) => s.bots);
  const main = Object.values(bots).find((bot) => bot.primary);
  const candidates = Object.values(bots).filter((bot) => !bot.primary).sort((a, b) => a.name.localeCompare(b.name));
  const narrow = useNarrow();
  const [query, setQuery] = useState("");
  const matches = candidates.filter((bot) => `${bot.name} ${bot.label}`.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()));
  const [choice, setChoice] = useState<string | null>(initialSlug ?? null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const close = () => { if (!busy) openDialog(null); };
  const replace = async () => {
    if (!choice || !bots[choice] || bots[choice].primary) return;
    setBusy(true);
    setError("");
    try {
      await setMainBot(choice);
      if (intent.kind === "hide") await updateBot(intent.slug, { hidden: true, pinned: false });
      openDialog(intent.kind === "delete" ? { kind: "delete-bot", slug: intent.slug } : null);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Couldn't change the main Bot");
      setBusy(false);
    }
  };
  return <Modal title="Choose a primary Bot" onClose={close} className="w-[440px] max-w-full">
    <div className="min-h-0 overflow-y-auto p-4">
      <p className="mb-3 text-[13.5px] text-muted">{intent.kind === "replace" ? `Choose a Bot to replace ${main?.name ?? "your main Bot"}.` : `Choose another main Bot before ${intent.kind === "hide" ? "hiding" : "deleting"} ${bots[intent.slug]?.name ?? "this Bot"}.`} Your main Bot appears first with a star.</p>
      <input autoFocus={!narrow} type="search" aria-label="Search Bots" placeholder="Search Bots" disabled={busy} value={query} onChange={(event) => setQuery(event.target.value)} className="mb-3 h-10 w-full rounded-xl border border-line bg-transparent px-3 text-[16px] outline-none focus:border-line-strong" />
      {candidates.length ? <div role="radiogroup" aria-label="Main Bot" className="space-y-1">
        {matches.map((bot) => <label key={bot.slug} className={`flex w-full cursor-pointer items-center gap-3 rounded-xl border px-3 py-2 text-left focus-within:border-line-strong ${choice === bot.slug ? "border-line-strong bg-active" : "border-transparent hover:bg-hover"}`}>
          <Avatar shape={bot.shape} color={bot.color} picture={bot.avatarImage} size={36} />
          <span className="min-w-0 flex-1"><span className="block truncate text-[14px]">{bot.name}</span>{bot.hidden && <span className="text-[12px] text-muted">Hidden · will be shown in sidebar</span>}</span>
          <Radio name="primary-bot" value={bot.slug} checked={choice === bot.slug} disabled={busy} onChange={() => setChoice(bot.slug)} />
        </label>)}
        {!matches.length && <p role="status" className="py-3 text-[13.5px] text-muted">No Bots match your search.</p>}
      </div> : <p className="text-[13.5px] text-muted">Create another Bot to choose a different main Bot.</p>}
      {error && <p role="alert" className="mt-3 text-[13px] text-danger">{error}</p>}
    </div>
    <div className="flex shrink-0 justify-end gap-2 border-t border-line p-3">
      <Pill variant="soft" disabled={busy} onClick={close}>Cancel</Pill>
      {!candidates.length && <Pill variant="soft" onClick={() => openDialog("new-bot")}>Create Bot</Pill>}
      <Pill disabled={busy || !choice || !bots[choice] || bots[choice].primary} onClick={replace}>{busy && <Spinner />} Confirm</Pill>
    </div>
  </Modal>;
}

function Welcome() {
  const state = useMarkState(); // fork
  return (
    <div className="grid flex-1 place-items-center bg-chat">
      <div className="flex flex-col items-center text-center">
        <KinbotMark size={72} state={state} />{/* fork: the logo, with the gateway's state */}
        <h1 className="mt-6 text-[26px] font-medium tracking-tight">{PRODUCT_NAME}</h1>
        <p className="mt-2 max-w-[360px] text-[14px] text-muted">Your personal agents.</p>
        <Pill className="mt-6 h-10 px-5 text-[14px]" onClick={() => openDialog("new-bot")}>
          Meet your first Bot
        </Pill>
      </div>
    </div>
  );
}

function Login() {
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  return (
    <div className="grid h-full place-items-center bg-app">
      <form
        onSubmit={async (e) => {
          e.preventDefault();
          try {
            await api.login(password);
            location.reload();
          } catch {
            setError("Wrong password");
          }
        }}
        className="flex w-[300px] flex-col items-center"
      >
        <KinbotMark size={64} />{/* fork: the logo */}
        <h1 className="mt-5 text-[22px] font-medium">{PRODUCT_NAME}</h1>
        <p className="mt-1 text-[13.5px] text-muted">Your personal agents.</p>
        <input type="password" value={password} onChange={(e) => setPassword(e.target.value)} placeholder="Password" className="mt-6 h-10 w-full rounded-full border border-line bg-transparent px-4 text-[14px] outline-none focus:border-line-strong" />
        {error && <div className="mt-2 text-[12.5px] text-danger">{error}</div>}
        <Pill type="submit" className="mt-3 h-10 w-full text-[14px]">
          Sign in →
        </Pill>
      </form>
    </div>
  );
}

function AccessLogin() {
  // The installed worker answers normal navigations from its cache, so only /login reaches Cloudflare.
  return <div className="grid h-full place-items-center bg-app"><div className="flex w-full max-w-[340px] flex-col items-center px-5 text-center">
    <KinbotMark size={64} />{/* fork: the logo */}
    <h1 className="mt-5 text-[22px] font-medium">{PRODUCT_NAME}</h1>
    <p className="mt-2 text-[13.5px] text-muted">Your session ended. Sign in again with your account.</p>
    <a href={`login?next=${encodeURIComponent(location.pathname + location.search)}`} className="mt-5 flex h-10 w-full items-center justify-center rounded-full bg-pill px-4 text-[14px] font-medium text-pill-fg">Sign in with Cloudflare</a>
  </div></div>;
}
