// fork: the "Actions" group of ⌘K (frame 07 · Search): what the palette can do besides finding things. Only actions that
// exist are listed, and a shortcut is shown only where the app really binds it (App.tsx: ⌘N opens the new bot dialog,
// ⌘, opens Settings, ⌘K this palette); an action with no key has no chip.
import { openBotMap, openDialog, openProjects, openSettings, saveSettings, toast, useApp } from "../../store";
import type { Bot } from "../types";
import { createChat } from "./chatActions";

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

/** What a shortcut's chip says: "⌘N", "Ctrl N". */
export const shortcutLabel = (keys: string, platform?: string) => {
  const mod = modifierCap(platform);
  return mod === "⌘" ? `${mod}${keys}` : `${mod} ${keys}`;
};

/** The palette's actions, in order. New chat is there only when there is a bot with a project to start it in. */
export function searchActions(chatBot: Bot | undefined): SearchAction[] {
  return [
    ...(chatBot?.projectId
      ? [
          {
            id: "new-chat",
            title: `New chat with ${chatBot.name}`,
            detail: "New chat",
            run: () => {
              openDialog(null);
              void createChat(chatBot).catch((error: Error) => toast(error.message));
            },
          },
        ]
      : []),
    { id: "new-bot", title: "Create New Bot", detail: "New Bot dialog", keys: "N", run: () => openDialog("new-bot") },
    {
      id: "projects",
      title: "Open Projects Board",
      detail: "Projects page",
      run: () => {
        openDialog(null);
        openProjects();
      },
    },
    {
      id: "map",
      title: "Open Bot Map",
      detail: "Bot map",
      run: () => {
        openDialog(null);
        openBotMap();
      },
    },
    { id: "permissions", title: "Permissions", detail: "Settings", run: () => openSettings("permissions") },
    { id: "settings", title: "Open Settings", detail: "Settings", keys: ",", run: () => openDialog("settings") },
    {
      id: "auto-review",
      title: "Toggle Auto-review",
      detail: "Permissions",
      run: () => {
        const current = useApp.getState().settings?.autoReview !== false;
        openDialog(null);
        void saveSettings({ autoReview: !current });
        toast(current ? "Auto-review off" : "Auto-review on");
      },
    },
  ];
}
