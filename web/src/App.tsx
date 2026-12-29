import { onUnreadKey } from "./lib/kinbot/unread";
import { useWatchSpend } from "./lib/kinbot/spendStore";
import { textScale, useDeviceTextSize } from "./lib/kinbot/textSize";
import { focusNow, setFocusView, useFocusKeys } from "./lib/kinbot/focusView";
import { Component, lazy, Suspense, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import clsx from "clsx";
import { usePresence } from "./lib/kinbot/presence"; // The details panel slides in and out
import { HelperPanelHost, inScope } from "./components/kinbot/HelperPanelHost"; // A helper's panel beside the chat (#220)
import { useHelperPanel } from "./lib/kinbot/helperPanel";
import { Avatar } from "./components/Avatar";
import { DefaultFullAccessDialog } from "./components/kinbot/AccessLevel";
import { BotMapPage as BotMap } from "./components/kinbot/BotMapPage"; // The Bot map as an org chart (components/BotMap.tsx is left untouched and unused)
import { Chat } from "./components/Chat";
import { RemoteThread } from "./components/RemoteThread";
import { Details } from "./components/Details";
import { BrowserFloat, BrowserFull, BrowserSide } from "./components/kinbot/BrowserPlaces"; // T3's browser beside the chat, floating, in a window (#119)
import { parseWindowHash } from "./lib/kinbot/browserPlace";
import { useSurface } from "./lib/kinbot/browserSurface";
import { ConnectApps } from "./components/ConnectApps";
import { PauseDialog, PauseLeftDialog } from "./components/kinbot/PauseDialog";
import { RenameBotDialog } from "./components/NewBotDialog";
import { SearchDialog } from "./components/SearchDialog"; // ⌘K opens at once (and is one chunk with the app)
import { DeleteBotDialog } from "./components/kinbot/DeleteBot"; // Kinbot's Delete bot (type the name, Archive instead)
import { NewBot } from "./components/kinbot/NewBot"; // "New bot in 2 steps" replaces Kinbot's single sheet
import { AdoptProjectDialog } from "./components/kinbot/AdoptProject"; // Kinbot's "Make a bot from a project" (delivery 8)
import { WhatsNew } from "./components/kinbot/WhatsNew";
import { WhatsNewHost } from "./components/kinbot/WhatsNewBadge"; // Loads What's new and opens it once after an important version
import { UpdateNotice } from "./components/kinbot/UpdateNotice"; // "New version · Reload"
import { OpenOnPhone as MobileDialog } from "./components/kinbot/OpenOnPhone"; // Kinbot's Open on phone (the QR beside its routes)
import { SettingsPage } from "./components/kinbot/SettingsPage"; // Settings as a page (components/SettingsDialog.tsx is left untouched and unused)
import { UsageStatsPrompt } from "./components/UsageStats";
import { Sidebar } from "./components/Sidebar";
import { useAutoUpdateNotice } from "./components/RemoteAccess";
import { RoomWorkspace } from "./components/kinbot/RoomWorkspace"; // The room beside its discussions
import { WorkBoardPage as WorkPage } from "./components/kinbot/WorkBoard"; // The Work board replaces Kinbot's list (components/Work.tsx)
import { NeedsYouPage } from "./components/kinbot/NeedsYou";
import { HealthPage } from "./components/kinbot/HealthPage"; // The Health page
import { useWatchHealth } from "./lib/kinbot/health";
import { AllChatsPage } from "./components/kinbot/AllChats";
import { RoutinesPage } from "./components/kinbot/Routines";
import { MemoryPage } from "./components/kinbot/MemoryPage"; // (#66) What a bot knows about you
import { MemoryToaster } from "./components/kinbot/MemoryToast"; // (#66) The Undo toast
import { BootFailed, BootScreen } from "./components/kinbot/BootScreen";
import { HomePage } from "./components/kinbot/Home";
import { NewOrganizationDialog, OrgDeletedNotice, OrgSwitching } from "./components/kinbot/Organizations";
import { WorkRows, useWorkOverview } from "./components/useWorkOverview";
import { ColumnDivider } from "./components/ColumnDivider";
import { Modal, Pill, Spinner } from "./components/ui";
import {
  boot,
  botMainThreadKey,
  machineOf,
  openDialog,
  openHome,
  select,
  setDetailsOpen,
  setMainBot,
  setSidebarCompact,
  updateBot,
  useApp,
  useProjectsOn,
  watchThread,
  type MainBotIntent,
} from "./store";
import { NeedsTitleBadge } from "./components/kinbot/NeedsTitleBadge"; // (#89) The title and badge count what Needs you counts
import { api } from "./lib/api";
import { comparePinnedBots, isPinnedBot } from "./lib/botRoles";
import { MOBILE_LAYOUT_QUERY, TIGHT_LAYOUT_QUERY } from "./lib/layout";
import { navigationFor, navigationUrl, readNavigation, restoreNavigation } from "./lib/navigation";
import { runBackGuard } from "./lib/backGuard";
import "./home-avatar.css";
import { applyLook, lookOf } from "./lib/kinbot/themeLook"; // The look every device shares (#118)
import { useThemes, watchThemes } from "./lib/kinbot/themeStore";
import { migrateDeviceCorners } from "./lib/corners";
import { ThemeSafeBanner } from "./components/kinbot/ThemeSafeBanner";
import { PRODUCT_NAME } from "../../shared/brand.mts";
import { usePersonTheme } from "./lib/kinbot/people/look";
import { inPersonMode } from "./lib/kinbot/people/mode";
import { usePerson } from "./lib/kinbot/people/personStore";
import { useLink } from "./lib/kinbot/account/accountLink";
import { InvitePage } from "./components/kinbot/people/InvitePage"; // an invite link's page, before there is an account
import { PersonShell } from "./components/kinbot/people/PersonShell"; // the app, run as someone invited
import { ChatList } from "./components/kinbot/ChatList";
import { settingsShortcut } from "./lib/kinbot/settingsShortcut";
import { Radio } from "./components/kinbot/Checkbox"; // The app's radio, not the browser's
import { KinbotMark } from "./components/kinbot/KinbotMark";
import { useFavicon, useMarkState } from "./lib/kinbot/useMarkState";
import { FirstRun } from "./components/kinbot/FirstRun"; // The first-run guide takes the place of the whole shell while it is active
import { AccountGate } from "./components/kinbot/account/AccountGate"; // (#240) The door: create the access, sign in, a new password
import { UnreadableAccount } from "./components/kinbot/account/DoorScreens";
import { AccountOverApp } from "./components/kinbot/account/AccountOverApp"; // (#240) The session ended while the app was open
import { botTokens } from "./lib/kinbot/botTokens";
import { ModalFooter } from "./components/kinbot/ModalFooter";
import { leadColor, useLead } from "./lib/kinbot/lead";
import { reloadSignedIn, withTicket } from "./lib/pageKey";
import { t as tr } from "./lib/i18n";
import { foldIncludes } from "../../shared/fold.mts";
import { overComposer } from "./lib/kinbot/overComposer";

// Upstream loads what a person opens on demand. Kinbot's own screens above stay in the main bundle, as before.
const ComputerOverlay = lazy(() =>
  import("./components/ComputerOverlay").then((module) => ({ default: module.ComputerOverlay })),
);
const ShareDialog = lazy(() => import("./components/ShareDialog").then((module) => ({ default: module.ShareDialog })));
const DashboardPage = lazy(() =>
  import("./components/kinbot/DashboardPage").then((module) => ({ default: module.DashboardPage })),
); // (#307)
const ProjectsPage = lazy(() => import("./components/Projects").then((module) => ({ default: module.ProjectsPage })));
const RoomDialog = lazy(() => import("./components/RoomDialog").then((module) => ({ default: module.RoomDialog })));

function useTheme() {
  const settings = useApp((s) => s.settings);
  const themes = useThemes((s) => s.items);
  const loaded = !!settings;
  useEffect(() => {
    if (loaded) {
      watchThemes();
      migrateDeviceCorners(settings?.corners);
    }
  }, [loaded]);
  // The door (sign-in, first access) is drawn before the settings can be read: it follows the system, as the design's light and dark do.
  const atTheDoor = useApp((s) => s.auth === "password" || s.auth === "unreadable");
  const { theme: chosen, palette, themeId, corners, font, messageSides, uiScale: sharedScale } = settings ?? {};
  const uiScale = textScale(useDeviceTextSize(), sharedScale); // Text size: this device's choice wins over the old shared one
  // A person has no settings to read: their look is this device's (lib/kinbot/people/look.ts).
  const personal = usePersonTheme((state) => state.theme);
  const asPerson = usePerson((state) => state.person !== null);
  const theme = chosen ?? (atTheDoor || asPerson ? (asPerson ? personal : "system") : undefined);
  useEffect(() => {
    const mq = matchMedia("(prefers-color-scheme: dark)");
    // The look is a preset or one of your own themes (a preset with no light face, AMOLED and Graphite, wears Midnight's in light mode), plus corners, font and Interface size.
    const apply = () =>
      applyLook(
        lookOf(
          { theme, palette, themeId, corners, font, messageSides, uiScale },
          themes.map((t) => t.theme),
          mq.matches,
        ),
      );
    apply();
    mq.addEventListener("change", apply);
    return () => mq.removeEventListener("change", apply);
  }, [theme, palette, themeId, corners, font, messageSides, uiScale, themes]);
}

/** The main button of the whole app wears the main bot's colour (lib/kinbot/lead.ts). */
function useAccent() {
  const bots = useApp((s) => s.bots);
  const accent = useApp((s) => s.settings?.accent);
  useLead(useMemo(() => leadColor(bots, accent), [bots, accent]));
}

function useShortcuts() {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const mod = e.metaKey || e.ctrlKey;
      if (!mod || inPersonMode()) return; // search, new bot and the bots' numbers are the owner's
      if (e.key === "k") {
        e.preventDefault();
        openDialog("search");
      } else if (e.key === ",") {
        e.preventDefault();
        settingsShortcut();
      } // On the Settings page, ⌘, goes to its search
      else if (e.key === "n" && !e.shiftKey) {
        e.preventDefault();
        openDialog("new-bot");
      } else if (e.key === "b") {
        e.preventDefault();
        if (e.altKey) setDetailsOpen(!useApp.getState().detailsOpen);
        else if (focusNow())
          setFocusView(null); // hidden, it can only be asked back
        else setSidebarCompact(!useApp.getState().sidebarCompact);
      } else if (/^[1-9]$/.test(e.key)) {
        const bots = Object.values(useApp.getState().bots).filter((b) => !b.hidden);
        const pinned = bots.filter(isPinnedBot).sort(comparePinnedBots);
        const ordered = [...pinned, ...bots.filter((bot) => !isPinnedBot(bot))];
        const b = ordered[Number(e.key) - 1];
        if (b) {
          e.preventDefault();
          select(b.slug);
        }
      }
    };
    window.addEventListener("keydown", onKey);
    window.addEventListener("keydown", onUnreadKey); // U marks the chat or room as unread
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("keydown", onUnreadKey);
    };
  }, []);
}

export default function App() {
  const auth = useApp((s) => s.auth);
  const announcement = useApp((s) => s.announcement);
  const picture = useApp((s) => (s.selected ? s.bots[s.selected]?.avatarImage : null));
  useFavicon(withTicket(picture)); // The tab's icon follows the logo's state (a bot's own picture still wins)
  useTheme();
  useAccent();
  useShortcuts();
  const browserWindow = useMemo(() => parseWindowHash(location.hash), []);
  const asPerson = usePerson((state) => state.person !== null);
  // An invite's link has its own page, whoever is signed in: it asks about the invite, never about the app.
  const invite = useLink((state) => (state.link?.kind === "invite" ? state.link.token : null));
  useEffect(() => {
    boot();
  }, []);
  if (invite)
    return (
      <ErrorBoundary>
        <InvitePage secret={invite} />
      </ErrorBoundary>
    );
  if (auth === "unknown" || auth === "loading") return <BootScreen />;
  if (auth === "error") return <BootFailed onRetry={() => void boot()} />;
  if (auth === "access") return <AccessLogin />;
  if (auth === "password") return <AccountGate legacy={<Login />} />;
  if (auth === "unreadable") return <UnreadableAccount />;
  if (browserWindow)
    return (
      <ErrorBoundary>
        <BrowserWindow slug={browserWindow.slug} threadId={browserWindow.threadId} />
        <AccountOverApp />
      </ErrorBoundary>
    ); // The separate window of the Browser view (#119)
  return (
    <ErrorBoundary>
      {/* Mounted from the first paint and filled on transitions only: a live region added with its
          text is skipped by screen readers, and the first paint is not an event worth announcing. */}
      <div className="sr-only" role="status" aria-live="polite" aria-atomic="true">
        {announcement}
      </div>
      <ThemeSafeBanner />
      {/* (#118) "Theme turned off" when opened with ?safe */}
      {asPerson ? (
        <PersonHost />
      ) : (
        <>
          <SpendWatch />
          {/* Keeps what bots spend, and which are paused, fresh */}
          <FirstRun>
            <Shell />
          </FirstRun>
        </>
      )}
      <AccountOverApp />
    </ErrorBoundary>
  );
}

/** The Browser view in a window of its own: the same app, opened on one Bot's browser, with no chat around it. */
function BrowserWindow({ slug, threadId }: { slug: string; threadId: string }) {
  const bot = useApp((s) => s.bots[slug]);
  useEffect(() => watchThread(threadId), [threadId]); // the window has no chat to keep the thread's items
  useEffect(() => {
    if (bot) document.title = tr("app.botBrowser", { name: bot.name });
  }, [bot]);
  if (!bot)
    return (
      <div className="grid h-full place-items-center bg-app text-muted" role="status">
        {tr("app.openingBrowser")}
      </div>
    );
  return <BrowserFull bot={bot} threadId={threadId} windowed />;
}

/** The one place that watches spend for the whole app; faces, chats and Needs you read what it keeps. */
function SpendWatch() {
  useWatchSpend({ passive: true });
  useWatchHealth({ passive: true }); // The brand's link and Needs you only need to know what is wrong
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
          <div className="text-[15px] font-medium">{tr("words.somethingWrong")}</div>
          <div className="mt-2 max-w-[420px] font-mono text-[12px] text-muted">{this.state.error.message}</div>
          <Pill className="mt-4" onClick={() => this.setState({ error: null })}>
            {tr("words.tryAgain")}
          </Pill>
        </div>
      </div>
    );
  }
}

// (#89) The title and the icon badge count what Needs you counts: components/kinbot/NeedsTitleBadge.tsx, in WorkScope.

function WorkScope({ open, children }: { open: boolean; children: ReactNode }) {
  const rows = useWorkOverview(open);
  return (
    <WorkRows.Provider value={rows}>
      <NeedsTitleBadge />
      {children}
    </WorkRows.Provider>
  );
}

/** Folds the sidebar to its rail while the window is too small for both, and puts it back as it was; nothing is saved. */
function useTightSidebar() {
  useEffect(() => {
    const media = window.matchMedia?.(TIGHT_LAYOUT_QUERY);
    if (!media) return;
    const follow = () =>
      useApp.setState({ sidebarCompact: media.matches || localStorage.getItem("bot.sidebar.compact") === "1" });
    if (media.matches) follow();
    media.addEventListener?.("change", follow);
    return () => media.removeEventListener?.("change", follow);
  }, []);
}

function Shell() {
  const bots = useApp((s) => s.bots);
  const selected = useApp((s) => s.selected);
  const historicalBots = useApp((s) => s.historicalBots);
  const detailsOpen = useApp((s) => s.detailsOpen);
  const surface = useSurface(); // Where the Browser view is open (#119)
  const detailsWidth = useApp((s) => s.detailsWidth);
  const sidebarCompact = useApp((s) => s.sidebarCompact);
  const selectedThreadId = useApp((s) => s.selectedThreadId);
  const settings = useApp((s) => s.settings);
  const projectsOn = useProjectsOn();
  // Settings → Beta → Projects board off: the page (and links to it) lead home instead.
  const page = useApp((s) => (s.page === "projects" && !projectsOn ? null : s.page));
  const selectedRoom = useApp((s) => s.selectedRoom);
  const bot = selected ? (bots[selected] ?? historicalBots[selected]) : undefined;
  const activeThreadId = selectedThreadId ?? (bot ? botMainThreadKey(bot) : null);
  // (#119) The Browser view beside the chat takes the place of Details; floating it sits over the chat.
  const browserOpen = !!bot && surface.open?.slug === bot.slug ? surface.open : null;
  const sideOpen = !!browserOpen && surface.place === "beside";
  // (#220) A helper's panel takes the place of Details while it is open; Details comes back when it closes.
  const helperPanelOpen = useHelperPanel();
  const helperOpen =
    !!bot && !!activeThreadId && inScope(helperPanelOpen, { kind: "chat", slug: bot.slug, threadId: activeThreadId });
  const detailsPresence = usePresence((detailsOpen || sideOpen) && !helperOpen, 190);
  // A thread on a machine Kinbot reaches only through T3's link reads over the gateway.
  const remoteLinked = useApp((s) => {
    const route = machineOf(activeThreadId, s.machines)?.route;
    return route === "linked" || route === "none";
  });
  const narrow = useNarrow();
  useNavigationHistory(narrow);
  useTightSidebar();
  const focus = useFocusKeys();

  useEffect(() => {
    if (settings && !projectsOn && useApp.getState().page === "projects")
      useApp.setState({ page: null, projectItemId: null });
  }, [settings, projectsOn]);

  // With nothing selected the desktop app opens on Home (it used to open the first bot's chat).
  useEffect(() => {
    if (!narrow && !bot && !page && settings) openHome();
  }, [bot, narrow, page, settings]);

  const content = (
    <div
      className={clsx("kin-shell flex h-full", narrow ? "bg-app" : "bg-sidebar")}
      data-focus={focus ? "" : undefined}
    >
      {/* On the desktop the frame is the sidebar's own colour, the page sits inset in it */}
      <div className={focus || (narrow && (bot || page)) ? "hidden" : "contents"}>
        <Sidebar wide={narrow} />
      </div>
      {!narrow && !focus && !sidebarCompact && <ColumnDivider column="sidebar" />}
      <main
        data-inset={narrow ? undefined : ""}
        className={
          narrow
            ? bot || page
              ? "relative flex min-w-0 flex-1 overflow-clip bg-chat"
              : "hidden"
            : "kin-inset flex min-w-0 flex-1"
        }
      >
        {/* The page in one rounded container (inset.css) */}
        <Suspense
          fallback={
            <div className="grid flex-1 place-items-center bg-chat text-muted">
              <Spinner size={18} />
            </div>
          }
        >
          {page === "projects" ? (
            <ErrorBoundary key="projects">
              <ProjectsPage narrow={narrow} onBack={narrow ? () => history.back() : undefined} />
            </ErrorBoundary>
          ) : page === "map" ? (
            <BotMap narrow={narrow} onBack={narrow ? () => history.back() : () => useApp.setState({ page: null })} />
          ) : page === "dashboard" ? ( // (#307) The dashboard of cards
            <ErrorBoundary key="dashboard">
              <DashboardPage
                narrow={narrow}
                onBack={narrow ? () => history.back() : () => useApp.setState({ page: null })}
              />
            </ErrorBoundary>
          ) : page === "work" ? (
            <WorkPage onBack={narrow ? () => history.back() : undefined} />
          ) : page === "needs" ? ( // The Needs you page
            <NeedsYouPage
              narrow={narrow}
              onBack={narrow ? () => history.back() : () => useApp.setState({ page: null })}
            />
          ) : page === "health" ? ( // The Health page
            <ErrorBoundary key="health">
              <HealthPage
                narrow={narrow}
                onBack={narrow ? () => history.back() : () => useApp.setState({ page: null })}
              />
            </ErrorBoundary>
          ) : page === "home" ? ( // The Home page
            <ErrorBoundary key="home">
              <OrgSwitching>
                <HomePage narrow={narrow} onBack={narrow ? () => history.back() : undefined} />
              </OrgSwitching>
            </ErrorBoundary>
          ) : page === "chats" ? ( // The All chats page
            <ErrorBoundary key="chats">
              <AllChatsPage
                narrow={narrow}
                onBack={narrow ? () => history.back() : () => useApp.setState({ page: null })}
              />
            </ErrorBoundary>
          ) : page === "settings" ? ( // The Settings page
            <ErrorBoundary key="settings">
              <SettingsPage
                narrow={narrow}
                onBack={narrow ? () => history.back() : () => useApp.setState({ page: null })}
              />
            </ErrorBoundary>
          ) : page === "routines" ? ( // The Routines page
            <ErrorBoundary key="routines">
              <RoutinesPage
                narrow={narrow}
                onBack={narrow ? () => history.back() : () => useApp.setState({ page: null })}
              />
            </ErrorBoundary>
          ) : page === "memory" ? ( // (#66) What a bot knows about you
            <ErrorBoundary key="memory">
              <MemoryPage
                narrow={narrow}
                onBack={narrow ? () => history.back() : () => useApp.setState({ page: null })}
              />
            </ErrorBoundary>
          ) : page === "room" && selectedRoom ? (
            <ErrorBoundary key={`room:${selectedRoom}`}>
              <RoomWorkspace roomId={selectedRoom} onBack={narrow ? () => history.back() : undefined} />
            </ErrorBoundary> // The room beside its discussions
          ) : bot ? (
            <ErrorBoundary key={bot.slug}>
              {!narrow && !remoteLinked && <ChatList bot={bot} />}
              {/* The bot's chats */}
              {remoteLinked && activeThreadId ? (
                <RemoteThread bot={bot} threadId={activeThreadId} onBack={narrow ? () => history.back() : undefined} />
              ) : (
                <Chat bot={bot} threadId={activeThreadId} onBack={narrow ? () => history.back() : undefined} />
              )}
              {/* The panel stays mounted for its leave (it slides out; on a phone its dim fades out) */}
              {detailsPresence.mounted && (
                <div
                  data-leaving={detailsPresence.leaving ? "" : undefined}
                  className={clsx(
                    "kin-details-wrap",
                    narrow ? "fixed inset-0 z-40 flex justify-end bg-[var(--overlay)]" : "contents",
                  )}
                  onClick={(event) => {
                    if (narrow && event.target === event.currentTarget) setDetailsOpen(false);
                  }}
                >
                  {!narrow && <ColumnDivider key="divider" column="details" />}
                  {sideOpen && browserOpen ? (
                    <BrowserSide key="browser" bot={bot} threadId={browserOpen.threadId} width={detailsWidth} />
                  ) : (
                    <Details key="details" bot={bot} threadId={remoteLinked ? botMainThreadKey(bot) : activeThreadId} />
                  )}
                </div>
              )}
              {activeThreadId && !remoteLinked && (
                <HelperPanelHost scope={{ kind: "chat", slug: bot.slug, threadId: activeThreadId }} />
              )}
              {!narrow && surface.place === "floating" && browserOpen && (
                <BrowserFloat key={browserOpen.threadId} bot={bot} threadId={browserOpen.threadId} />
              )}
            </ErrorBoundary>
          ) : settings ? (
            <Welcome />
          ) : null}
        </Suspense>
      </main>
      <Dialogs />
      <NewOrganizationDialog />
      <OrgDeletedNotice />
      {/* (#306) making an organization, and the one in view deleted elsewhere */}
      <MemoryToaster />
      {/* (#66) "Remembered … Undo ⌘Z" for what the bot you are looking at saves */}
    </div>
  );
  return <WorkScope open={page === "work" || page === "needs" || page === "home"}>{content}</WorkScope>;
}

/** The app of someone invited: the owner's shell, with the same history and layout, around what a person has. */
function PersonHost() {
  const narrow = useNarrow();
  useNavigationHistory(narrow);
  useTightSidebar();
  return <PersonShell narrow={narrow} />;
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
      const chatChanged =
        s.selected !== prev.selected ||
        s.selectedThreadId !== prev.selectedThreadId ||
        s.page !== prev.page ||
        s.routinesWeek !== prev.routinesWeek ||
        s.settingsSection !== prev.settingsSection ||
        s.projectItemId !== prev.projectItemId ||
        s.selectedRoom !== prev.selectedRoom;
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
        else {
          const next = navigationFor(s, narrow);
          history.pushState(next, "", navigationUrl(next, location.pathname));
        }
        return;
      }
      if (!narrow && s.dialog !== "search" && prev.dialog !== "search") return;
      const overlayOpen = (narrow && s.detailsOpen && s.selected) || s.dialog;
      const wasOpen = (narrow && prev.detailsOpen && prev.selected) || prev.dialog;
      if (overlayOpen && !wasOpen) {
        const next = navigationFor(s, narrow);
        history.pushState(next, "", navigationUrl(next, location.pathname));
      } else if (!overlayOpen && wasOpen && history.state?.view === "overlay") history.back();
    });
    return () => {
      window.removeEventListener("popstate", onPop);
      unsubscribe();
    };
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
        {typeof dialog === "object" && dialog?.kind === "default-full-access" && <DefaultFullAccessDialog />}
        {typeof dialog === "object" && dialog?.kind === "whats-new" && <WhatsNew auto={dialog.auto === true} />}{" "}
        {/* The release notes dialog */}
        {dialog === "connect-apps" && <ConnectApps />}
        {typeof dialog === "object" && dialog?.kind === "connect-apps" && <ConnectApps initialUrl={dialog.url} />}
        {typeof dialog === "object" && dialog?.kind === "pause-bot" && <PauseDialog slug={dialog.slug} />}
        {typeof dialog === "object" && dialog?.kind === "pause-left" && <PauseLeftDialog slug={dialog.slug} />}
        {typeof dialog === "object" && dialog?.kind === "rename-bot" && <RenameBotDialog slug={dialog.slug} />}
        {typeof dialog === "object" && dialog?.kind === "room" && <RoomDialog roomId={dialog.id} />}
        {typeof dialog === "object" &&
          dialog?.kind === "delete-bot" &&
          (bots[dialog.slug]?.primary && Object.keys(bots).length > 1 ? (
            <MainBotDialog intent={{ kind: "delete", slug: dialog.slug }} />
          ) : (
            <DeleteBotDialog slug={dialog.slug} />
          ))}
        {typeof dialog === "object" && dialog?.kind === "main-bot" && (
          <MainBotDialog intent={dialog.intent} initialSlug={dialog.initialSlug} />
        )}
      </Suspense>
      <UsageStatsPrompt />
      <WhatsNewHost />
      <UpdateNotice />
      {toastMsg && (
        <div key={toastMsg} className="pop-in kf-toast" role="status" data-over-composer={overComposer()}>
          {toastMsg}
          {toastLink && (
            <>
              {" "}
              <a
                href={toastLink.href}
                target="_blank"
                rel="noopener noreferrer"
                onClick={
                  toastLink.open &&
                  ((e) => {
                    e.preventDefault();
                    toastLink.open!();
                    useApp.setState({ toast: null, toastLink: null });
                  })
                }
                className="font-medium underline underline-offset-2"
              >
                {toastLink.label}
              </a>
            </>
          )}
        </div>
      )}
    </>
  );
}

function MainBotDialog({ intent, initialSlug }: { intent: MainBotIntent; initialSlug?: string }) {
  const bots = useApp((s) => s.bots);
  const main = Object.values(bots).find((bot) => bot.primary);
  const candidates = Object.values(bots)
    .filter((bot) => !bot.primary)
    .sort((a, b) => a.name.localeCompare(b.name));
  const narrow = useNarrow();
  const [query, setQuery] = useState("");
  const matches = candidates.filter((bot) => foldIncludes(`${bot.name} ${bot.label}`, query));
  const [choice, setChoice] = useState<string | null>(initialSlug ?? null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const close = () => {
    if (!busy) openDialog(null);
  };
  const replace = async () => {
    if (!choice || !bots[choice] || bots[choice].primary) return;
    setBusy(true);
    setError("");
    try {
      await setMainBot(choice);
      if (intent.kind === "hide") await updateBot(intent.slug, { hidden: true, pinned: false });
      openDialog(intent.kind === "delete" ? { kind: "delete-bot", slug: intent.slug } : null);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : tr("app.mainFailed"));
      setBusy(false);
    }
  };
  return (
    <Modal title={tr("app.choosePrimary")} onClose={close} className="w-[440px] max-w-full">
      <div className="min-h-0 overflow-y-auto px-5 pt-1 pb-5">
        <p className="mb-4 text-[13.5px] leading-5 text-pretty text-muted">
          {intent.kind === "replace"
            ? tr("mainBot.replace", { name: main?.name ?? tr("mainBot.yourMain") })
            : tr(intent.kind === "hide" ? "mainBot.beforeHide" : "mainBot.beforeDelete", {
                name: bots[intent.slug]?.name ?? tr("mainBot.thisBot"),
              })}{" "}
          {tr("mainBot.star")}
        </p>
        <input
          autoFocus={!narrow}
          type="search"
          aria-label={tr("words.searchBots")}
          placeholder={tr("words.searchBots")}
          disabled={busy}
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          className="kf-input mb-3 w-full"
        />
        {candidates.length ? (
          <div role="radiogroup" aria-label={tr("words.mainBot")} className="space-y-2">
            {matches.map((bot) => (
              <label
                key={bot.slug}
                className="dlg-row"
                data-picked={choice === bot.slug ? "" : undefined}
                style={botTokens(bot.color)}
              >
                <Avatar
                  shape={bot.shape}
                  color={bot.color}
                  picture={bot.avatarImage}
                  size={38}
                  state={choice === bot.slug ? "happy" : "idle"}
                />
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-[14px] font-medium">{bot.name}</span>
                  {bot.hidden && <span className="text-[12px] text-muted">{tr("app.hiddenShown")}</span>}
                </span>
                <Radio
                  name="primary-bot"
                  value={bot.slug}
                  checked={choice === bot.slug}
                  disabled={busy}
                  onChange={() => setChoice(bot.slug)}
                />
              </label>
            ))}
            {!matches.length && (
              <p role="status" className="py-3 text-[13.5px] text-muted">
                {tr("app.noMatch")}
              </p>
            )}
          </div>
        ) : (
          <p className="text-[13.5px] text-muted">{tr("app.createAnother")}</p>
        )}
        {error && (
          <p role="alert" className="mt-3 text-[13px] text-danger">
            {error}
          </p>
        )}
      </div>
      <ModalFooter>
        <Pill variant="soft" disabled={busy} onClick={close}>
          {tr("words.cancel")}
        </Pill>
        {!candidates.length && (
          <Pill variant="soft" onClick={() => openDialog("new-bot")}>
            {tr("words.createBot")}
          </Pill>
        )}
        <Pill loading={busy} disabled={!choice || !bots[choice] || bots[choice].primary} onClick={replace}>
          {tr("words.confirm")}
        </Pill>
      </ModalFooter>
    </Modal>
  );
}

function Welcome() {
  const state = useMarkState();
  return (
    <div className="grid flex-1 place-items-center bg-chat">
      <div className="flex flex-col items-center text-center">
        <KinbotMark size={72} state={state} />
        {/* The logo, with the gateway's state */}
        <h1 className="mt-6 text-[26px] font-medium tracking-tight">{PRODUCT_NAME}</h1>
        <p className="mt-2 max-w-[360px] text-[14px] text-muted">{tr("app.tagline")}</p>
        <Pill className="mt-6 h-10 px-5 text-[14px]" onClick={() => openDialog("new-bot")}>
          {tr("app.meetFirst")}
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
            reloadSignedIn();
          } catch (cause) {
            setError(
              (cause as { code?: string }).code === "localhost-taken"
                ? tr("account.error.localhost-taken")
                : tr("app.wrongPassword"),
            );
          }
        }}
        className="flex w-[300px] flex-col items-center"
      >
        <KinbotMark size={64} />
        {/* The logo */}
        <h1 className="mt-5 text-[22px] font-medium">{PRODUCT_NAME}</h1>
        <p className="mt-1 text-[13.5px] text-muted">{tr("app.tagline")}</p>
        <input
          type="password"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          placeholder={tr("words.password")}
          className="kf-input mt-6 w-full px-4"
        />
        {error && <div className="mt-2 text-[12.5px] text-danger">{error}</div>}
        <Pill type="submit" className="mt-3 h-10 w-full text-[14px]">
          {tr("app.signIn")}
        </Pill>
      </form>
    </div>
  );
}

function AccessLogin() {
  // The installed worker answers normal navigations from its cache, so only /login reaches Cloudflare.
  return (
    <div className="grid h-full place-items-center bg-app">
      <div className="flex w-full max-w-[340px] flex-col items-center px-5 text-center">
        <KinbotMark size={64} />
        {/* The logo */}
        <h1 className="mt-5 text-[22px] font-medium">{PRODUCT_NAME}</h1>
        <p className="mt-2 text-[13.5px] text-muted">{tr("app.sessionEnded")}</p>
        <a
          href={`login?next=${encodeURIComponent(location.pathname + location.search)}`}
          className="mt-5 flex h-10 w-full items-center justify-center rounded-full bg-pill px-4 text-[14px] font-medium text-pill-fg"
        >
          {tr("app.cloudflare")}
        </a>
      </div>
    </div>
  );
}
