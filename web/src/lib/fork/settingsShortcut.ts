// fork: ⌘, opens Settings from anywhere; on the Settings page it moves to the search box instead.
import { openDialog, useApp } from "../../store";

export const SETTINGS_SEARCH_EVENT = "kinbot:settings-search";

export function settingsShortcut() {
  if (useApp.getState().page === "settings") window.dispatchEvent(new Event(SETTINGS_SEARCH_EVENT));
  else openDialog("settings");
}
