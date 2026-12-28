// The "Actions" group of ⌘K (frame 07 · Search): what the palette can do besides finding things. Only actions that
// exist are listed, and a shortcut is shown only where the app really binds it (App.tsx: ⌘N opens the new bot dialog,
// ⌘, opens Settings, ⌘⇧F is Focus, ⌘K this palette); an action with no key has no chip.
import { raisesDefaultToFull } from "../../../../shared/access-level.mts";
import {
  openBotMap,
  openDashboard,
  openDialog,
  openProjects,
  openRoutines,
  openSettings,
  openWork,
  toast,
  useApp,
} from "../../store";
import { t } from "../i18n.ts";
import type { Bot } from "../types";
import { setDefaultAccess } from "./accessActions";
import { accessLabel } from "./accessWords";
import { createChat } from "./chatActions";
import { canFocus, setFocusView, focusNow } from "./focusView";

export type SearchAction = {
  id: string;
  title: string;
  /** The place it leads to, said after the title ("Permissions · Settings"); searched too. */
  detail: string;
  /** The keys the app binds to it, as key caps after the modifier ("N", ","). */
  keys?: string;
  run: () => void;
};

/** ⌘ on a Mac, Ctrl elsewhere: the app binds `metaKey || ctrlKey`, and a cap says the one the person has. */
export const modifierCap = (platform = typeof navigator === "undefined" ? "" : navigator.platform) =>
  /mac|iphone|ipad/i.test(platform) ? "⌘" : "Ctrl";

/** Keys a browser tab never gets with Ctrl (Ctrl N opens a new window); an installed app's window does get them. */
const BROWSER_KEYS = new Set(["N"]);

/** Running as an installed app (PWA window), where the app receives the shortcuts a browser tab keeps for itself. */
const installedApp = () =>
  typeof window !== "undefined" &&
  typeof window.matchMedia === "function" &&
  ["standalone", "window-controls-overlay", "fullscreen"].some(
    (mode) => window.matchMedia(`(display-mode: ${mode})`).matches,
  );

/** What a shortcut's chip says: "⌘N", "Ctrl ,"; null for a Ctrl key the browser keeps, so no chip promises it. */
export const shortcutLabel = (
  keys: string,
  { platform, installed = installedApp() }: { platform?: string; installed?: boolean } = {},
): string | null => {
  const mod = modifierCap(platform);
  if (mod === "⌘") return `${mod}${keys}`;
  return BROWSER_KEYS.has(keys) && !installed ? null : `${mod} ${keys.replace("⇧", "Shift ")}`; // i18n-ok: a key name
};

/** The palette's actions, in order. New chat is there only when there is a bot with a project to start it in. */
export function searchActions(chatBot: Bot | undefined): SearchAction[] {
  return [
    ...(chatBot?.projectId
      ? [
          {
            id: "new-chat",
            title: t("searchActions.newWith", { name: chatBot.name }),
            detail: t("words.newChat"),
            run: () => {
              openDialog(null);
              void createChat(chatBot).catch((error: Error) => toast(error.message));
            },
          },
        ]
      : []),
    {
      id: "new-bot",
      title: t("searchActions.createBot"),
      detail: t("searchActions.newBotDialog"),
      keys: "N",
      run: () => openDialog("new-bot"),
    },
    ...(canFocus()
      ? [
          {
            id: "focus",
            title: t(focusNow() ? "focus.leave" : "focus.enter"),
            detail: t("focus.detail"),
            keys: "⇧F",
            run: () => {
              openDialog(null);
              setFocusView(focusNow() ? null : "whole");
            },
          },
        ]
      : []),
    {
      id: "projects",
      title: t("searchActions.projects"),
      detail: t("searchActions.projectsPage"),
      run: () => {
        openDialog(null);
        openProjects();
      },
    },
    {
      id: "map",
      title: t("searchActions.botMap"),
      detail: t("words.botMap"),
      run: () => {
        openDialog(null);
        openBotMap();
      },
    },
    {
      id: "dashboard",
      title: t("dash.openDashboard"),
      detail: t("dash.title"),
      run: () => {
        openDialog(null);
        openDashboard();
      },
    },
    {
      id: "routines",
      title: t("searchActions.routines"),
      detail: t("routines.title"),
      run: () => {
        openDialog(null);
        openRoutines();
      },
    },
    {
      id: "work",
      title: t("searchActions.work"),
      detail: t("work.title"),
      run: () => {
        openDialog(null);
        openWork();
      },
    },
    {
      id: "permissions",
      title: t("words.permissions"),
      detail: t("words.settings"),
      run: () => openSettings("permissions"),
    },
    {
      id: "settings",
      title: t("searchActions.openSettings"),
      detail: t("words.settings"),
      keys: ",",
      run: () => openDialog("settings"),
    },
    {
      id: "auto-review",
      title: t("searchActions.autoReview"),
      detail: t("words.permissions"),
      run: () => {
        // Off means Full access for every bot with no level of its own: the same question one bot gets (#224).
        if (raisesDefaultToFull(useApp.getState().settings, { autoReview: false }))
          return openDialog({ kind: "default-full-access" });
        openDialog(null);
        void setDefaultAccess("auto-review").then(
          () => toast(t("access.isDefault", { level: accessLabel("auto-review") })),
          (error: Error) => toast(error.message),
        );
      },
    },
  ];
}
