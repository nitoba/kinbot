// fork: the logo's state, read from the store the sidebar's footer and rows already read.
import { useEffect } from "react";
import { useApp } from "../../store";
import { anyBotWorking, FAVICON, markState, type MarkState } from "./markState";

export function useMarkState(): MarkState {
  const connection = useApp((s) => s.connection);
  const offline = useApp((s) => s.offline);
  const working = useApp((s) => anyBotWorking(s.bots, s.threads));
  return markState({ connection, offline, working });
}

/** Point the tab's icon at `href`; false when it already is there, so a state that did not change touches nothing. */
export function setFavicon(doc: Document, href: string): boolean {
  const icon = doc.querySelector<HTMLLinkElement>('link[rel="icon"]');
  if (!icon || icon.getAttribute("href") === href) return false;
  icon.setAttribute("href", href);
  return true;
}

/** The tab's icon follows the logo's state; a bot's own picture, while its chat is open, still wins (as before). */
export function useFavicon(picture: string | null | undefined) {
  const ready = useApp((s) => s.auth === "ready"); // before the sign-in there is no link to report on
  const state = useMarkState();
  const href = picture ?? FAVICON[ready ? state : "ok"];
  useEffect(() => {
    setFavicon(document, href);
  }, [href]);
}
