import { loadRoutineAuthors } from "../lib/kinbot/routineAuthors";
import { api } from "../lib/api";
import { t } from "../lib/i18n.ts";
import { clearOutbox } from "../lib/outbox";
import { resetAssetCopies } from "../lib/assetCopies";
import { clearHomeBox } from "../lib/kinbot/homeBox";
import { forgetPersonalStorage } from "../lib/personalStorage";
import { setRoomDraftScope } from "../lib/roomDrafts";
import { isFolderCopy } from "../../../shared/model.mts";
import { loadProviderStates, onProvidersChanged } from "../lib/kinbot/providers"; // Every provider and its sign-in state
import { allT3Clients, setLocalEnvironment, t3, threadKey, threadTarget } from "../lib/t3";
import { clearCache, FORGET_CHANNEL, readBoot, stopCacheWrites, type CachedBoot } from "../lib/threadCache";
import { isShareId, shareIdFromSearch, withoutShareParam } from "../lib/shareTarget";
import type { Bot, Machine, Provider } from "../lib/types";
import { vaultApi } from "../lib/vault";
import { inPersonMode, setPersonMode } from "../lib/kinbot/people/mode"; // organizations stage 2: the app run as someone invited
import { isPerson } from "../lib/kinbot/people/model";
import { startPerson } from "./personSlice";
import { usePerson } from "../lib/kinbot/people/personStore";
import { botsState, get, keepBoot, PREVIEWS_KEY, set, storeShared, useApp } from "./context";
import { resumeGatewayEvents, startGatewayEvents } from "./events";
import { notifyMcpChange } from "../lib/mcp";
import { loadOnboarding, receiveOnboarding } from "../lib/kinbot/onboarding";
import { gatewayCannotReadAccount } from "../lib/kinbot/account/gatewayState"; // (#240) an account Kinbot can't read opens nothing
import { markEnded, refreshAccountState } from "../lib/kinbot/account/accountStore";
import { forgetWorkerCaches } from "../lib/kinbot/account/workerCaches"; // the service worker's pictures and shares go with the person
import { loadDismissed, receiveDismissed } from "../lib/kinbot/needsDismissedSync"; // Failures dismissed from Needs you
import { loadRoutineEnds, receiveRoutineEnds } from "../lib/kinbot/routineEnds";
import { loadPauses, receivePauses } from "../lib/kinbot/pauseStore";
import { loadSkillOffers, receiveSkillOffers } from "../lib/kinbot/skillOffers";
import { loadCallApprovals, receiveCallApprovals } from "../lib/kinbot/callApprovals";
import { receiveReceipts } from "../lib/kinbot/receipts";
import { receiveToolAccess } from "../lib/kinbot/toolAccess";
import { loadApprovalRules, receiveApprovalRules } from "../lib/kinbot/approvalRules"; // Always allow and Never rules (#62)
import { loadApprovalNotice } from "../lib/kinbot/approvalNotice"; // bots whose apps are approved without asking (#197)
import { loadHelperRequests, receiveHelperRequests } from "../lib/kinbot/helperBots"; // helper bots a bot asked for
import { receiveMemoryEvent } from "../lib/kinbot/memoryReview";
import { routerChanged } from "../lib/kinbot/router";
import { receiveRoutineHealth, refreshRoutineHealth } from "../lib/kinbot/routineHealthStore"; // How each routine has been doing
import { receiveRoutineTriggers } from "../lib/kinbot/routineTriggers"; // what starts a routine besides the clock
import { receiveRoutineChecks } from "../lib/kinbot/routineChecks"; // (#296, #299) checks, held runs, keep awake
import { loadReserve, receiveReserve, useReserve } from "../lib/kinbot/reserve"; // (#423)
import { withWaits } from "../lib/kinbot/reserveWaits";
import { loadToRead, receiveToRead } from "../lib/kinbot/toRead"; // (#292) Home's "To read"
import { loadDashboard, receiveDashboard } from "../lib/kinbot/dashboard"; // (#307) the dashboard of cards
import { loadChatTitles, receiveChatTitles } from "../lib/kinbot/chatTitles"; // (#293) Whose name a chat carries
import { refreshBots, refreshRoutineAlerts, subscribeTasks, syncRemoteTasks } from "./botsSlice";
import { hydrateRooms, loadRoom, loadRooms, selectRoom } from "./roomsSlice";
import { loadOrganizations } from "./organizationsSlice"; // (#306) the current organization's bots and rooms
import { readOrganizations } from "../lib/kinbot/organizations";
import { rememberNodes } from "../lib/nodeFailover";
import {
  flushCache,
  flushPendingOutbox,
  loadArchivedThreads,
  resubscribeThreads,
  subscribeShell,
  syncRemoteShells,
} from "./threadsSlice";
import {
  openAllChats,
  openBotMap,
  openDashboard,
  openHealth,
  openHome,
  openMemory,
  openNeeds,
  openRoutines,
  showRoutinesWeek,
  openBotApps,
  openSettings,
  openWork,
} from "./uiSlice"; // openNeeds, openAllChats, openHome, openRoutines, openSettings, openMemory

type Session = Awaited<ReturnType<typeof api.session>>;

let booted = false;
let runtimeStarted = false;
let bootRequest: Promise<void> | null = null;
let routeRoomOpened = false;
let heldShare: string | null = null;
/** This page asked the gateway and was let in (not just opened from the saved copy): a session that ends later ends under a running app. */
let sessionConfirmed = false;
const PENDING_SHARE = "bot.pendingShare";
let forgetListener: BroadcastChannel | null = null;
/** This tab, in what the tabs tell each other: a tab also hears its own news. */
const TAB = Math.random().toString(36).slice(2);

export function boot(): Promise<void> {
  if (booted) return Promise.resolve();
  if (bootRequest) return bootRequest;
  bootRequest = Promise.resolve()
    .then(initialize)
    .finally(() => {
      bootRequest = null;
    });
  return bootRequest;
}

async function initialData() {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadlinePromise = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      controller.abort();
      reject(new Error(t("st.startTimeout")));
    }, 15_000);
  });
  try {
    return await Promise.race([
      Promise.all([
        api.config(controller.signal),
        api.settings(controller.signal),
        api.bots(controller.signal),
        api.botIdentities(controller.signal).catch(() => []),
      ]),
      deadlinePromise,
    ]);
  } finally {
    clearTimeout(timer);
    controller.abort();
  }
}

function leaveLoginRoute() {
  if (!/\/login\/?$/.test(location.pathname)) return;
  const next = new URLSearchParams(location.search).get("next") ?? location.pathname.replace(/login\/?$/, "");
  const target = new URL(next, location.origin);
  history.replaceState(
    null,
    "",
    target.origin === location.origin ? target.pathname + target.search : location.pathname.replace(/login\/?$/, ""),
  );
}

async function initialize() {
  set({ auth: "loading" });
  try {
    leaveLoginRoute();
    holdShareRoute();
    // A device that was a person's keeps no copy of the owner's data, and a person's app keeps none of its own.
    const cachedBoot = inPersonMode() ? null : await readBoot();
    const asked = api.session();
    if (cachedBoot) {
      // The copy is someone's: a moment for the gateway to say who this browser is now, before any of it is shown.
      const early = await Promise.race([
        asked.catch(() => null),
        new Promise<undefined>((resolve) => setTimeout(resolve, COPY_WAIT_MS)),
      ]);
      // No answer yet (a slow or absent gateway): the copy paints, and is checked when the answer comes.
      if (!early || ownsCopy(early, cachedBoot)) {
        openFromCopy(cachedBoot, early ?? null);
        void confirmLaunch(asked);
        return;
      }
      // Signed out, a person, or another account: the copy goes before anything of it shows (and nothing is saved until the
      // next launch, which keeps the right one).
      await forgetDeviceCopy();
    }
    const session = await asked;
    if (!session.authenticated) return signedOut(session);
    sessionConfirmed = true;
    // Someone invited: only what the gatekeeper opens to them is asked, never T3 or an owner's route.
    if (isPerson(session.person)) {
      startPerson(session.person);
      booted = true;
      return;
    }
    setPersonMode(false);
    confirmOwner(session);
    const [config, settings, bots, historical] = await initialData();
    set({
      botsRoot: config.botsRoot,
      executorUrl: config.executorUrl ?? null,
      settings,
      ...botsState(bots),
      historicalBots: Object.fromEntries(historical.map((b) => [`archived:${b.mainThreadId}`, b])),
    });
    keepBoot({ botsRoot: config.botsRoot, executorUrl: config.executorUrl ?? null, settings, bots, historical });
    openRoute(bots, historical);
    void loadRooms().catch(() => {});
    void loadOrganizations();
    startRuntime();
    t3.connect();
    void loadVault();
    void loadMachines();
    void refreshRoutineAlerts();
    booted = true;
    set({ auth: "ready", shellPending: true }); // shellPending, faces wait for the snapshot
    void refreshAccountState(); // who is signed in, for the guide's first step and Settings › Your account
  } catch {
    // The gateway answering 503 "can't read the account" is not a connection problem, and says so.
    set({ auth: (await gatewayCannotReadAccount()) ? "unreadable" : "error" });
  }
}

/** How long a launch with a saved copy waits for the gateway to say who this browser is, before painting the copy. */
const COPY_WAIT_MS = 250;
/** How often a launch from the copy that couldn't reach the gateway asks again. */
const CONFIRM_RETRY_MS = 15_000;

/** The session is the copy's: the same account, and the server's owner (a person never opens one). */
function ownsCopy(session: Session, copy: CachedBoot) {
  return session.authenticated && !isPerson(session.person) && (session.person?.id ?? null) === (copy.personId ?? null);
}

/** The gateway said this page is the server's owner: what waits for that (T3, push, presence, the copy kept) may start. */
function confirmOwner(session: Session) {
  sessionConfirmed = true;
  storeShared.bootOwner = session.person?.id ?? null;
  setRoomDraftScope(storeShared.bootOwner ?? "owner");
  set({ ownerConfirmed: true });
}

let confirming: Promise<void> | null = null;
/** Asks the gateway once more (the network came back on a launch from the copy that couldn't ask). */
function confirmAgain() {
  if (sessionConfirmed || !storeShared.copied || confirming) return;
  confirming = confirmLaunch(api.session()).finally(() => {
    confirming = null;
  });
}

async function confirmLaunch(asked: Promise<Session>) {
  const session = await asked.catch(() => null);
  if (!session) {
    // An account the gateway can't read answers; it is not "offline", and the copy of someone's data must not stand in for it.
    if (await gatewayCannotReadAccount()) return signedOutUnreadable();
    // Offline on the saved copy: the share sheet still opens, and sends once the connection is back. The gateway is asked again
    // in a while (and when the browser says the network is back), and T3 opens only once it says this is still the owner.
    const retry = setTimeout(confirmAgain, CONFIRM_RETRY_MS);
    (retry as { unref?: () => void }).unref?.();
    openShareRoute();
    return get().connection === "open" ? undefined : set({ offline: true });
  }
  if (!session.authenticated) return signedOut(session);
  const copyOwner = storeShared.bootOwner;
  if (isPerson(session.person) || (session.person?.id ?? null) !== copyOwner) {
    // The saved copy that opened was someone else's (the owner's on this browser): it goes, and the page starts over as
    // whoever this is.
    if (isPerson(session.person)) setPersonMode(true);
    await forgetDeviceCopy();
    location.reload();
    return;
  }
  const first = !sessionConfirmed;
  confirmOwner(session);
  if (first) t3.connect();
  try {
    const revision = storeShared.botsRevision;
    const [config, settings, bots, historical] = await initialData();
    if (get().auth !== "ready") return;
    set({ botsRoot: config.botsRoot, executorUrl: config.executorUrl ?? null, settings });
    if (revision === storeShared.botsRevision && !storeShared.pendingBotMutations) {
      set({
        ...botsState(bots),
        historicalBots: Object.fromEntries(historical.map((b) => [`archived:${b.mainThreadId}`, b])),
      });
      keepBoot({ botsRoot: config.botsRoot, executorUrl: config.executorUrl ?? null, settings, bots, historical });
    }
    openRoute(Object.values(get().bots), Object.values(get().historicalBots));
    void loadRooms().catch(() => {});
    void loadOrganizations();
    void loadVault();
    void loadMachines();
    void refreshRoutineAlerts();
  } catch {
    // The gateway answered the session but not the rest: the copy stays, the socket keeps trying.
  }
}

export function openRoute(bots: Bot[], historical: Bot[], { share = true } = {}) {
  // Exported for the Settings deep-link test
  const route = new URLSearchParams(location.search);
  const routeRoom = /^[A-Za-z0-9_-]{1,64}$/.test(route.get("room")?.trim() ?? "") ? route.get("room")!.trim() : null;
  const routeBot =
    bots.find((b) => b.slug === route.get("bot")) ??
    historical.find((b) => `archived:${b.mainThreadId}` === route.get("bot"));
  if (!routeBot && route.get("environment") && route.get("thread"))
    set({
      selected:
        bots.find((bot) => bot.slug === get().selected)?.slug ??
        bots.find((bot) => bot.primary)?.slug ??
        bots[0]?.slug ??
        null,
      selectedThreadId: threadKey({ environmentId: route.get("environment")!, threadId: route.get("thread")! }),
    });
  if (route.get("page") === "projects" || route.get("item"))
    set({
      page: "projects",
      projectItemId: /^[a-z0-9]{4,24}$/.test(route.get("item") ?? "") ? route.get("item") : null,
    });
  else if (route.get("page") === "map") openBotMap();
  else if (route.get("page") === "dashboard") openDashboard();
  else if (route.get("page") === "work") openWork();
  else if (route.get("page") === "needs") openNeeds();
  else if (route.get("page") === "health") openHealth();
  else if (route.get("page") === "chats") openAllChats();
  else if (route.get("page") === "routines") {
    openRoutines();
    if (route.get("week")) showRoutinesWeek(true);
  } else if (route.get("page") === "home") openHome();
  else if (route.get("page") === "settings") {
    openSettings(route.get("section"));
    if (route.get("section") === "bots" && routeBot && bots.includes(routeBot)) openBotApps(routeBot.slug);
  } else if (route.get("page") === "memory" && routeBot && bots.includes(routeBot)) openMemory(routeBot.slug);
  if (routeBot)
    set({
      selected: bots.includes(routeBot) ? routeBot.slug : `archived:${routeBot.mainThreadId}`,
      selectedThreadId:
        route.get("thread") && route.get("environment")
          ? threadKey({ environmentId: route.get("environment")!, threadId: route.get("thread")! })
          : route.get("thread"),
      exchangeBotSlug: bots.some((b) => b.slug === route.get("exchange")) ? route.get("exchange") : null,
    });
  if (routeRoom && !routeRoomOpened) {
    routeRoomOpened = true;
    selectRoom(routeRoom);
  }
  // Last, so opening Work or the Bot Map above can't close the sheet it would have opened.
  if (share) openShareRoute();
}

/**
 * Take ?share=<id> out of the URL before anything renders, and hold it until the sheet opens.
 * Navigation history rewrites the URL as soon as the app mounts, and an expired session goes
 * through sign-in first; sessionStorage keeps the id through both in this tab.
 */
function holdShareRoute() {
  const id = shareIdFromSearch(location.search);
  if (!id) return;
  heldShare = id;
  // Without storage the URL is the only copy that survives a sign-in reload, so it stays.
  try {
    sessionStorage.setItem(PENDING_SHARE, id);
  } catch {
    return;
  }
  const query = withoutShareParam(location.search);
  history.replaceState(history.state, "", `${location.pathname}${query ? `?${query}` : ""}${location.hash}`);
}

/** A share hands the app one route: the sheet over whatever was open, once the session is known. */
function openShareRoute() {
  let stored: string | null = null;
  try {
    stored = sessionStorage.getItem(PENDING_SHARE);
    sessionStorage.removeItem(PENDING_SHARE);
  } catch {
    /* storage may be unavailable */
  }
  const id = heldShare ?? (isShareId(stored) ? stored : null);
  heldShare = null;
  if (id) set({ dialog: { kind: "share", id } });
}

/** Paints the saved copy. `session` is the gateway's answer when it came in time (and is the copy's owner): T3 opens only then. */
function openFromCopy(cachedBoot: CachedBoot, session: Session | null) {
  storeShared.copied = true;
  storeShared.bootOwner = cachedBoot.personId ?? null;
  setRoomDraftScope(storeShared.bootOwner ?? "owner");
  if (session) confirmOwner(session);
  set({
    botsRoot: cachedBoot.botsRoot,
    executorUrl: cachedBoot.executorUrl,
    settings: cachedBoot.settings,
    ...botsState(cachedBoot.bots),
    historicalBots: Object.fromEntries(cachedBoot.historical.map((b) => [`archived:${b.mainThreadId}`, b])),
  });
  // The share waits for confirmLaunch: an expired session must keep it through sign-in.
  openRoute(cachedBoot.bots, cachedBoot.historical, { share: false });
  void refreshAccountState();
  void hydrateRooms();
  void loadRooms().catch(() => {});
  startRuntime();
  // T3 is the owner's: with no answer yet, it opens once the gateway says this is still them (confirmLaunch).
  if (session) t3.connect();
  booted = true;
  set({ auth: "ready", offline: navigator.onLine === false, shellPending: true }); // shellPending, faces wait for the snapshot
}

function signedOutUnreadable() {
  void forgetDeviceCopy();
  set({ auth: "unreadable" });
}

/**
 * The gateway says nobody is signed in. At the door that is the sign-in. Over an app that is running (issue #240), with an account,
 * it is the session that ended elsewhere: the sign-in comes over the app, which stays where it is with what was being written in it.
 * An app that only opened from the saved copy never keeps it up: what the copy holds is not for someone who can't sign in.
 */
export function signedOut(session: { accessLogin: boolean; passwordRequired: boolean }) {
  if (get().auth === "ready" && sessionConfirmed && !session.accessLogin) {
    void refreshAccountState().then((account) => {
      if (account?.status === "ready") markEnded();
      else toTheDoor(session);
    });
    return;
  }
  toTheDoor(session);
}

function toTheDoor(session: { accessLogin: boolean; passwordRequired: boolean }) {
  sessionConfirmed = false;
  storeShared.bootOwner = undefined;
  set({ ownerConfirmed: false });
  void forgetDeviceCopy();
  set({ auth: session.accessLogin ? "access" : session.passwordRequired ? "password" : "error" });
}

async function loadProviders() {
  void loadProviderStates(); // The gateway's view (signed in or not), beside T3's models
  const cfg = await t3.call("server.getConfig", {}).catch(() => null);
  if (cfg) {
    set({
      providers: cfg.providers.filter(
        (p: Provider) => p.enabled && p.status === "ready" && !isFolderCopy(p.instanceId),
      ),
      providerModelPreferences: cfg.settings?.providerModelPreferences ?? {},
      runtimeFeatures: {
        shellOlderSettled: cfg.shellOlderSettled === true,
        threadFind: cfg.threadFind === true,
        threadResumeCompletionMarker: cfg.threadResumeCompletionMarker === true,
        sideChats: cfg.environment?.capabilities?.sideChats === true,
        threadForceStop: cfg.environment?.capabilities?.threadForceStop === true,
        voiceTranscription: cfg.environment?.capabilities?.voiceTranscription === true,
        freshContext: cfg.environment?.capabilities?.freshContext === true,
        scheduledTaskThreadModes: cfg.environment?.capabilities?.scheduledTaskThreadModes === true,
        linkThreadStream: cfg.environment?.capabilities?.linkThreadStream === true,
        questionAttachments: cfg.environment?.capabilities?.questionAttachments === true,
      },
      snoozePresets: cfg.settings?.snoozePresets ?? [],
      fallbackModel: cfg.settings?.fallbackModelSelection ?? null,
    });
  }
}

onProvidersChanged(() => void loadProviders()); // a sign-in or install finished, so T3's models are read again

/** (#423) A thread whose message waits for its AI plan is no failed one, whoever says it first: T3 or the gateway. */
export function markWaits() {
  const { threads } = get();
  const shown = withWaits(threads, useReserve.getState().view, t("reserve.askLine"));
  if (shown !== threads) set({ threads: shown });
}
export function watchWaits() {
  const stops = [
    useApp.subscribe((state, before) => state.threads !== before.threads && markWaits()),
    useReserve.subscribe((state, before) => state.view !== before.view && markWaits()),
  ];
  return () => stops.forEach((stop) => stop());
}

function startRuntime() {
  if (runtimeStarted) return;
  watchWaits();
  let live = false;
  let failures = 0;
  t3.onState((connection) => {
    if (connection === "open") {
      const was = get().offline;
      live = true;
      failures = 0;
      set({ connection, offline: false });
      if (storeShared.copied && was) announce("Connected");
      return;
    }
    if (connection !== "closed") return set({ connection });
    failures++;
    const known = navigator.onLine === false || live;
    const offlineNow = known || get().offline || (storeShared.copied && failures >= 2);
    if (offlineNow && !get().offline)
      announce(t(navigator.onLine === false ? "st.offlineSaved" : "st.disconnectedSaved"));
    set({ connection, offline: offlineNow });
  });
  t3.onReconnect(() => {
    subscribeShell();
    subscribeTasks();
    void loadProviders();
    void loadArchivedThreads();
    resubscribeThreads();
    void flushPendingOutbox();
  });
  const resyncRooms = () => {
    void loadRooms().catch(() => {});
    const roomId = get().selectedRoom;
    if (roomId) void loadRoom(roomId, true);
  };
  const wake = () => {
    if (document.visibilityState === "visible") {
      for (const client of allT3Clients()) client.checkAlive();
    }
  };
  document.addEventListener("visibilitychange", wake);
  window.addEventListener("online", () => {
    confirmAgain();
    if (get().offline && get().connection === "open") {
      set({ offline: false });
      announce("Connected");
    }
    wake();
    void refreshBots();
    resyncRooms();
    void loadMachines();
    void flushPendingOutbox();
    resumeGatewayEvents();
  });
  window.addEventListener("pageshow", wake);
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") flushCache();
  });
  window.addEventListener("pagehide", flushCache);
  try {
    forgetListener = new BroadcastChannel(FORGET_CHANNEL);
    forgetListener.onmessage = (event: MessageEvent<unknown>) => {
      const from = (event.data as { signedOut?: unknown } | null)?.signedOut;
      if (from === TAB) return;
      stopSaving();
      if (typeof from !== "string") return;
      // Signed out in another tab: nothing of the app stays here either, on screen or in memory. The page comes back at the door.
      set({ auth: "loading" });
      location.reload();
    };
    (forgetListener as BroadcastChannel & { unref?: () => void }).unref?.();
  } catch {
    /* a single tab is all there is */
  }
  window.addEventListener("offline", () => {
    if (!get().offline) announce(t(storeShared.copied ? "st.offlineSaved" : "st.offline"));
    set({ offline: true });
  });
  // Event-driven updates via /api/events SSE (replaces 5s bot poll, 2s room poll, and 60s machine poll).
  startGatewayEvents({
    onBots: () => {
      // (#306) where a new bot is, before the bots are shown
      if (navigator.onLine !== false)
        void readOrganizations()
          .then(() => refreshBots())
          .then(() => flushPendingOutbox());
    }, // a level the gateway applied may free a held message
    onRooms: () => void readOrganizations().then(resyncRooms),
    onOrganizations: () => void loadOrganizations(), // (#306) made, renamed, deleted or chosen elsewhere
    onMachines: () => {
      if (navigator.onLine !== false) void loadMachines(true);
    },
    onMcp: notifyMcpChange,
    onOnboarding: receiveOnboarding, // The first-run guide, on this device or another
    onNeedsDismissed: receiveDismissed, // a failure dismissed on another device
    onApprovalRules: receiveApprovalRules, // a rule saved on another device
    onCallApprovals: receiveCallApprovals, // ("Acesso fino") a call waiting, or answered
    onSkillOffers: receiveSkillOffers, // (section 51) a bot offers to learn something, or it was answered
    onBotPauses: receivePauses, // (section 54) a bot was paused or is back
    onToolAccess: receiveToolAccess,
    onReceipts: receiveReceipts, // (section 53) a bot did something in an app, or it was undone
    onHelperRequests: receiveHelperRequests, // a bot asked for a helper bot, or it was answered
    onMemory: receiveMemoryEvent, // (#66) What a bot remembers changed
    onRouter: routerChanged, // (#125) The room router changed on another device
    onRoutineHealth: () => {
      receiveRoutineHealth(); // a run finished, or the gateway found a missed one
      receiveRoutineChecks();
      receiveRoutineTriggers();
      receiveRoutineEnds(); // (section 54) one ended, or a run counted
      void loadRoutineAuthors(); // (custom roles) a routine was paused with its author's access, or taken over
    },
    onReserve: receiveReserve, // (#423) a conversation went to its reserve model, or back
    onToRead: receiveToRead, // (#292) a routine's result came, or was read on another device
    onDashboard: receiveDashboard, // (#307) a card was pinned, redrawn or unpinned
    onChatTitles: receiveChatTitles, // (#293) whose name a chat carries
    onReconnect: () => {
      void loadOrganizations();
      void refreshBots().then(() => flushPendingOutbox());
      resyncRooms();
      void loadMachines();
      notifyMcpChange();
      void loadOnboarding(); // a change while the stream was out
      void loadDismissed();
      void loadApprovalRules();
      void loadHelperRequests();
      void loadCallApprovals();
      receiveReceipts();
      void loadSkillOffers();
      void loadPauses();
      void loadRoutineEnds();
      void refreshRoutineHealth(); // Runs the gateway saw while the stream was out
      void loadToRead();
      void loadReserve();
      void loadDashboard();
      void loadChatTitles();
    },
  });
  void loadApprovalNotice();
  void loadHelperRequests(); // the Needs you count shows them from the first screen
  void loadCallApprovals(); // ("Acesso fino") and the calls waiting
  void loadPauses();
  void loadRoutineEnds();
  void loadReserve(); // (#423) which conversations are on their reserve model
  void loadSkillOffers(); // (section 51) and what the bots offer to learn
  void loadToRead(); // (#292) Home's "To read" is there when Home opens
  void loadDashboard(); // (#307) the sidebar shows the Dashboard once a card is pinned, Home its strip
  void loadChatTitles(); // (#293) the chats' names say whose they are
  void loadApprovalRules(); // The bot's rules decide where T3 runs it (runtimeMode), so they are here before the first send
  runtimeStarted = true;
}

export function resetBootForTest() {
  booted = false;
  sessionConfirmed = false;
  confirming = null;
  storeShared.bootOwner = undefined;
  storeShared.copied = false;
  bootRequest = null;
  routeRoomOpened = false;
  heldShare = null;
  storeShared.forgetting = false;
}

let clearAnnouncement: ReturnType<typeof setTimeout> | undefined;
export function announce(text: string) {
  clearTimeout(clearAnnouncement);
  set({ announcement: text });
  clearAnnouncement = setTimeout(() => set({ announcement: "" }), 4_000);
}

export async function forgetDeviceCopy() {
  try {
    const channel = new BroadcastChannel(FORGET_CHANNEL);
    channel.postMessage("forget");
    channel.close();
  } catch {
    /* no other tabs to tell */
  }
  stopSaving();
  await clearCache().catch(() => {});
  await forgetWorkerCaches();
}

/**
 * The account this page was running as: the person's, in person mode; else the server owner's the gateway confirmed (null on
 * an install with no account). Undefined when nobody was confirmed.
 */
export function signedInAccount(): string | null | undefined {
  return inPersonMode() ? (usePerson.getState().person?.id ?? undefined) : storeShared.bootOwner;
}

/** The person signed out here: the other tabs leave the app too. Once the gateway knows, or they would only open it again. */
export function tellSignedOut() {
  try {
    const channel = new BroadcastChannel(FORGET_CHANNEL);
    channel.postMessage({ signedOut: TAB });
    channel.close();
  } catch {
    /* no other tabs to tell */
  }
}

function stopSaving() {
  storeShared.forgetting = true;
  for (const timer of storeShared.cacheTimers.values()) clearTimeout(timer);
  storeShared.cacheTimers.clear();
  stopCacheWrites();
  clearOutbox();
  resetAssetCopies();
  clearHomeBox(); // The Home box's words and files
  forgetPersonalStorage(); // drafts, shares, what was seen and answered: lib/personalStorage.ts
  try {
    localStorage.removeItem(PREVIEWS_KEY); // the last words of each chat
  } catch {
    /* storage is off: nothing was kept */
  }
}

export async function loadVault() {
  const items = await vaultApi.list().catch(() => null);
  if (items) set({ vault: items });
  return items;
}

export async function loadMachines(fresh = false) {
  const result = await api.machines(fresh).catch(() => null);
  if (result) {
    // Only a T3 that answered names this machine; "local" is a placeholder, so keep the last id seen.
    const local = result.machines?.find((machine) => machine.local);
    if (local?.status === "online") setLocalEnvironment(local.environmentId);
    // A link opened before this answer named this machine by id: open it as the local thread it is.
    const selected = get().selectedThreadId;
    const target = selected ? threadTarget(selected) : null;
    set({
      machines: result.machines,
      ...(target && !target.environmentId && target.threadId !== selected ? { selectedThreadId: target.threadId } : {}),
    });
    syncRemoteShells(result.machines);
    syncRemoteTasks(result.machines);
    // Remember peer Kinbot URLs so this browser/PWA can fail over if this host goes down.
    const nodes: Array<{ url: string; label: string; environmentId?: string }> = (result.machines ?? []).flatMap((m) =>
      m.kinbotUrl ? [{ url: m.kinbotUrl, label: m.label, environmentId: m.environmentId }] : [],
    );
    if (typeof location !== "undefined" && location.origin.startsWith("http")) {
      nodes.push({
        url: location.origin,
        label: local?.label ?? location.hostname,
        environmentId: local?.environmentId,
      });
    }
    if (nodes.length) rememberNodes(nodes);
  }
  return result;
}

export function machineOf(threadId: string | null | undefined, machines = get().machines): Machine | undefined {
  const environmentId = threadId ? threadTarget(threadId).environmentId : undefined;
  return environmentId ? machines?.find((machine) => machine.environmentId === environmentId) : undefined;
}

export function linkedOnly(threadId: string | null | undefined) {
  const machine = machineOf(threadId);
  return machine?.route === "linked" || machine?.route === "none";
}
