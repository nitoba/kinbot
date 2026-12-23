import { columnWidth, MOBILE_LAYOUT_QUERY, type Column } from "../lib/layout";
import { sectionForPane } from "../lib/kinbot/settingsModel";
import { chatOnScreen } from "../lib/notificationDots";
import { threadClient, threadKey, threadTarget } from "../lib/t3";
import { get, set, useApp, type Dialog, type ToastLink } from "./context";
import { stopRoomPoll } from "./roomsSlice";

export function select(slug: string | null) {
  stopRoomPoll();
  set({
    selected: slug,
    selectedThreadId: null,
    exchangeBotSlug: null,
    page: null,
    projectItemId: null,
    selectedRoom: null,
    roomView: null,
    roomStale: false,
    roomMissing: false,
    roomGone: false,
    roomError: null,
  });
  if (slug) localStorage.setItem("bot.selected", slug);
  const state = get();
  const bot = slug ? state.bots[slug] : null;
  if (bot?.mainThreadId) {
    const env = bot.activeEnvironmentId ?? bot.environmentId;
    const key =
      env && env !== "local" ? threadKey({ environmentId: env, threadId: bot.mainThreadId }) : bot.mainThreadId;
    // Selecting a Bot in a hidden tab or behind a modal is not reading its chat.
    const onScreen = chatOnScreen(state, bot, key, {
      visible: typeof document === "undefined" || document.visibilityState === "visible",
      narrow: typeof matchMedia === "function" && matchMedia(MOBILE_LAYOUT_QUERY).matches,
    });
    if (onScreen)
      threadClient(key)
        .dispatch({ type: "thread.visit", threadId: threadTarget(key).threadId, visitedAt: new Date().toISOString() })
        .catch(() => {});
  }
}

export function openExchange(otherSlug: string | null) {
  if (otherSlug && !get().bots[otherSlug] && !get().historicalBots[otherSlug]) return;
  set({ exchangeBotSlug: otherSlug });
}

export function setDetailsOpen(open: boolean) {
  set({ detailsOpen: open });
  localStorage.setItem("bot.details", open ? "1" : "0");
}

export function setSidebarCompact(compact: boolean) {
  set({ sidebarCompact: compact });
  localStorage.setItem("bot.sidebar.compact", compact ? "1" : "0");
}

export function setColumnWidth({
  column,
  width,
  persist = true,
}: {
  column: Column;
  width: number;
  persist?: boolean;
}) {
  const next = columnWidth(column, width);
  set(column === "sidebar" ? { sidebarWidth: next } : { detailsWidth: next });
  if (persist) localStorage.setItem(`bot.${column}.width`, String(next));
}

/** Settings → Beta → Projects board. Off until the settings say otherwise. */
export const useProjectsOn = () => useApp((s) => s.settings?.beta?.projects === true);

/** Open the Projects page, optionally on one item. */
export function openProjects(itemId: string | null = null) {
  set({ page: "projects", projectItemId: itemId, exchangeBotSlug: null, dialog: null });
}

export function openBotMap() {
  set({ page: "map", projectItemId: null, exchangeBotSlug: null, dialog: null, detailsOpen: false });
}

/** (#307) The dashboard of cards, on one tab when `tabId` names it. */
export function openDashboard(tabId: string | null = null) {
  set({
    page: "dashboard",
    dashboardTab: tabId,
    projectItemId: null,
    exchangeBotSlug: null,
    dialog: null,
    detailsOpen: false,
  });
}

export function openWork() {
  set({ page: "work", projectItemId: null, exchangeBotSlug: null, dialog: null, detailsOpen: false });
}

// The Needs you page (delivery 4).
// Open on one item when `itemId` names it (Home's rows).
export function openNeeds(itemId: string | null = null) {
  set({
    page: "needs",
    needsFocus: itemId,
    projectItemId: null,
    exchangeBotSlug: null,
    dialog: null,
    detailsOpen: false,
  });
}

// The Health page (issues #69 and #70).
export function openHealth() {
  set({ page: "health", projectItemId: null, exchangeBotSlug: null, dialog: null, detailsOpen: false });
}

// The All chats page (delivery 5).
export function openAllChats() {
  set({ page: "chats", projectItemId: null, exchangeBotSlug: null, dialog: null, detailsOpen: false });
}

/** The Routines page's week, full screen, or back from it to the list. */
export const showRoutinesWeek = (week: boolean) => set({ page: "routines", routinesWeek: week });

/** `openRoutines(NEW_ROUTINE)` opens the page on a new routine, as its own "New routine" button does. */
export const NEW_ROUTINE = "kinbot:new-routine";

// The Routines page (delivery 7), open on one routine when `taskId` names it.
export function openRoutines(taskId: string | null = null) {
  set({
    page: "routines",
    routineFocus: taskId,
    routinesWeek: false,
    projectItemId: null,
    exchangeBotSlug: null,
    dialog: null,
    detailsOpen: false,
  });
}

// (#66) "What <bot> knows about you", the whole page, for the bot with this slug.
export function openMemory(slug: string) {
  set({
    page: "memory",
    selected: slug,
    selectedThreadId: null,
    selectedRoom: null,
    projectItemId: null,
    exchangeBotSlug: null,
    dialog: null,
    detailsOpen: false,
  });
}

// The Home page (delivery 7).
export function openHome() {
  set({ page: "home", projectItemId: null, exchangeBotSlug: null, dialog: null, detailsOpen: false });
}

// Settings is a page (delivery 8), open on one section (or a legacy pane id) or on none: General on a wide screen,
// the list of sections on a phone.
export function openSettings(section: string | null = null) {
  set({
    page: "settings",
    settingsSection: sectionForPane(section),
    settingsBot: null,
    settingsPane: "overview",
    projectItemId: null,
    exchangeBotSlug: null,
    dialog: null,
    detailsOpen: false,
  });
}

/** ("Acesso fino") What a bot may do in each app. */
export function openBotApps(slug: string) {
  openSettings("bots");
  set({ settingsBot: slug });
}

export function openDialog(dialog: Dialog) {
  // Every place that used to open the Settings modal opens the page; `settingsPane` is the section it asked for.
  if (dialog === "settings") return openSettings(get().settingsPane);
  set({ dialog });
}

export function toast(msg: string, link: ToastLink | null = null) {
  set({ toast: msg, toastLink: link });
  window.setTimeout(
    () => get().toast === msg && set({ toast: null, toastLink: null }),
    msg.length > 80 || link ? 12_000 : 3500,
  );
}
