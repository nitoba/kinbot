// Focus: the conversation alone in the window, with the sidebar, the bot's chats and the room's panel out of the way and the text a
// step larger (chat-width.css). A view of this tab, not a setting: nothing is saved, and what it hides comes back as it was. App's
// Shell wears it (`data-focus`) and holds its keys; it ends when the page is no longer a conversation.
import { useEffect, useSyncExternalStore } from "react";
import { flushSync } from "react-dom";
import { useApp } from "../../store";
import { hasOpenOverlay } from "../doubleEsc";
import { MOBILE_LAYOUT_QUERY } from "../layout";
import { reducedMotion } from "./faceMotion";
import { keepPlace } from "./keepPlace";
import { pageZoom } from "./pageUnits";
import { useNarrow } from "./useNarrow";

/** `whole`: one conversation has the window. `beside`: asked from a room with a topic open beside it, both stay. */
export type Focus = "whole" | "beside" | null;

let current: Focus = null;
/** Details was open when it began: it leaves with the rest, and opens again at the end. */
let details = false;
const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => (listeners.add(listener), () => void listeners.delete(listener));

function put(next: Focus) {
  if (!!next !== !!current) {
    if (next) {
      details = useApp.getState().detailsOpen;
      if (details) useApp.setState({ detailsOpen: false }); // not setDetailsOpen: that one is saved
    } else if (details && !phone()) useApp.setState({ detailsOpen: true });
  }
  current = next;
  for (const listener of listeners) listener();
}

const phone = () => window.matchMedia?.(MOBILE_LAYOUT_QUERY).matches === true;

/** What is on now; never on a phone, where the conversation has the whole screen. */
export function useFocusView(): Focus {
  const on = useSyncExternalStore(
    subscribe,
    () => current,
    () => null,
  );
  return useNarrow() ? null : on;
}

/** A page with a conversation in it: a room, or a bot's chat. */
const inConversation = (state: ReturnType<typeof useApp.getState>) =>
  state.page === "room"
    ? // One that is gone or didn't load is a notice, with no button to leave by.
      !!state.selectedRoom && (!!state.roomView || !(state.roomGone || state.roomMissing || state.roomError))
    : !state.page && !!state.selected;

/** Whether there is a conversation here to have the window. */
export const canFocus = () => !phone() && inConversation(useApp.getState());
export const focusNow = () => current;

/** The conversation on screen: the topic when it has the window, else the last one drawn (a side chat is inside its chat). */
const onScreen = () =>
  [
    ...document.querySelectorAll<HTMLElement>(
      ".kin-room-channel > .chat-view, .kin-inset > .chat-view, .kin-disc-panel",
    ),
  ]
    .filter((element) => element.offsetWidth > 0)
    .at(-1);
const middle = (element?: HTMLElement) => {
  const box = element?.getBoundingClientRect();
  return box ? box.left + box.width / 2 : 0;
};

/** The conversation glides from where it was, and what comes back slides in after it. */
function glide(from: number, entering: boolean) {
  if (reducedMotion()) return;
  const element = onScreen();
  if (!element?.animate) return;
  const style = getComputedStyle(element);
  const timing = { duration: entering ? 240 : 180, easing: style.getPropertyValue("--ease-kin").trim() || "ease-out" };
  element.animate(
    [{ transform: `translateX(${(from - middle(element)) / pageZoom()}px)` }, { transform: "none" }],
    timing,
  );
  if (entering) return;
  for (const column of document.querySelectorAll<HTMLElement>(
    ".bot-sidebar, .compact-sidebar, .kin-chat-list, .kin-room-panel",
  ))
    column.animate(
      [
        { opacity: 0, transform: "translateX(-24px)" },
        { opacity: 1, transform: "none" },
      ],
      timing,
    );
}

export function setFocusView(next: Focus) {
  if (next === current) return;
  const from = middle(onScreen());
  keepPlace(() => flushSync(() => put(next)));
  glide(from, !!next);
}

/** The topic that was beside the room closed: the room has the window. */
export const besideClosed = () => {
  if (current === "beside") put("whole");
};

/** The keys: ⌘⇧F turns it on and off; Escape ends it, when nothing on the page wanted that Escape. */
export function useFocusKeys() {
  const on = useFocusView();
  const here = useApp(inConversation);
  useEffect(() => {
    if (!here && current) put(null);
  }, [here]);
  useEffect(() => {
    let taken = false;
    // Asked before anyone hears the key: a menu that closes on it is gone by the time it gets here.
    const before = (event: KeyboardEvent) => {
      if (event.key === "Escape") taken = hasOpenOverlay() || typingElsewhere(event.target) || dictating();
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing || event.repeat) return;
      if (event.key === "Escape") {
        if (!on || taken) return;
      } else if (
        !(event.metaKey || event.ctrlKey) ||
        !event.shiftKey ||
        event.altKey ||
        event.key.toLowerCase() !== "f" ||
        hasOpenOverlay() ||
        !canFocus()
      )
        return;
      event.preventDefault();
      setFocusView(on ? null : "whole");
    };
    window.addEventListener("keydown", before, true);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("keydown", before, true);
      window.removeEventListener("keydown", onKey);
    };
  }, [on]);
  return on;
}

/** Escape gives up what is being dictated, wherever the keyboard is (useDictation.ts). */
const dictating = () => document.querySelector(".chat-composer[data-rec]") !== null;

/** A field that is not the place to write to the bots (a name being changed, a search) gives up its words with Escape. */
const typingElsewhere = (target: EventTarget | null) =>
  target instanceof HTMLElement && target.matches("input, textarea") && !target.closest(".composer-shell");
