// "Try it": where a What's new row sends the person. The places are a closed set (shared/whats-new.mts parseGo), so a file can't
// send anyone anywhere else; each one is a page or a Settings section the app already opens.
import { parseGo } from "../../../../shared/whats-new.mts";
import {
  openAllChats,
  openBotMap,
  openHome,
  openNeeds,
  openRoutines,
  openSettings,
  openWork,
} from "../../store/uiSlice";

/** Close nothing here: the page opens clear the dialog themselves. Returns false for a target that isn't one of ours. */
export function goTo(target: string): boolean {
  const go = parseGo(target);
  if (!go) return false;
  if (go.kind === "settings") openSettings(go.section);
  else if (go.page === "home") openHome();
  else if (go.page === "work") openWork();
  else if (go.page === "needs") openNeeds();
  else if (go.page === "chats") openAllChats();
  else if (go.page === "map") openBotMap();
  else openRoutines();
  return true;
}
