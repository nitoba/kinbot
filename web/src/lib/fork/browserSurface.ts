// fork: where the Browser view is open right now (#119). The place is the person's choice for this device (browserPlace.ts);
// `open` is which Bot's browser the right panel or the floating player is showing. A Bot has one browser view at a time, so
// switching place moves it: the card in the chat becomes a row that says where the picture went.
import { useSyncExternalStore } from "react";
import { loadPlace, savePlace, windowUrl, type Place } from "./browserPlace.ts";

export type BrowserTarget = { slug: string; threadId: string };
type Surface = { place: Place; open: BrowserTarget | null };

let state: Surface = { place: "chat", open: null };
let started = false;
const listeners = new Set<() => void>();
const set = (next: Surface) => {
  state = next;
  for (const listener of listeners) listener();
};
const start = () => {
  if (started) return;
  started = true;
  state = { place: loadPlace(), open: null };
};

export function useSurface(): Surface {
  return useSyncExternalStore(
    (listener) => {
      start();
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => {
      start();
      return state;
    },
    () => state,
  );
}
export const surface = () => {
  start();
  return state;
};

export const sameTarget = (a: BrowserTarget | null, b: BrowserTarget | null) =>
  !!a && !!b && a.slug === b.slug && a.threadId === b.threadId;

/** The one switch: remembered per device; beside and floating open the view for that Bot, a window opens a new one. */
export function choosePlace(
  place: Place,
  target: BrowserTarget,
  open: (url: string) => void = (url) =>
    void window.open(url, `kinbot-browser-${target.slug}`, "popup,width=1100,height=760"),
) {
  start();
  savePlace(place);
  if (place === "window") open(windowUrl(target.slug, target.threadId));
  set({ place, open: place === "beside" || place === "floating" ? target : null });
}
/** Show a Bot's browser in the current place (a row in the chat said "Open in the panel"). */
export function openSurface(target: BrowserTarget) {
  start();
  if (state.place === "beside" || state.place === "floating") set({ place: state.place, open: target });
}
export function closeSurface() {
  start();
  if (state.open) set({ place: state.place, open: null });
}
/** Tests only: back to what a fresh load reads. */
export function resetSurface() {
  started = false;
  state = { place: "chat", open: null };
}
