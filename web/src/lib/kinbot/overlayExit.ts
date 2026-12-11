// Overlays fade out instead of vanishing (DESIGN.md "Interface viva": leaving is about two thirds as long as arriving).
// Kinbot's dialogs, menus and popovers are conditional JSX: the parent drops them and React removes the node at once.
// Instead of teaching each one to unmount late, this one observer catches an overlay that React just removed and puts
// the same, already-rendered node back at the start of <body> as a ghost: inert, unclickable, fading out, then gone.
// Overlays are `position: fixed`, so the ghost stays exactly where it was. Nothing else changes: React has let go of
// the node, and a ghost is invisible to `openOverlays()` so the dialogs under it, and the page, keep their focus and keys.
// Reduced motion: no ghost, the overlay leaves at once. Not installed in tests, so they never see a ghost.

type Kind = "backdrop" | "popover";

/** What leaves with a fade, and which keyframe it gets (motion.css "7. Overlays"). */
const OVERLAYS: ReadonlyArray<{ selector: string; kind: Kind }> = [
  { selector: ".bot-modal-backdrop", kind: "backdrop" }, // Modal (dialogs, the ⌘K palette, phone sheets)
  { selector: ".kin-sheet-backdrop", kind: "backdrop" }, // the phone's chat switcher
  { selector: ".app-menu", kind: "popover" },
  { selector: ".kin-popup", kind: "popover" }, // Select's list, the calendar and the time list (components/kinbot/Popup.tsx)
  { selector: ".kin-peek", kind: "popover" }, // the collapsed rail's hover card
  { selector: ".update-popover", kind: "popover" },
  { selector: '[role="status"].pop-in.fixed', kind: "popover" }, // the toast
];
const ANY = OVERLAYS.map((overlay) => overlay.selector).join(", ");

/** Longer than the slowest exit (--motion-panel-out, 180 ms), so a sheet finishes sliding before it goes. */
export const GHOST_MS = 220;

/** Anything that takes the keyboard from the page while it is open: a modal, a dialog or popover, a menu. */
export const OVERLAY_SELECTOR =
  '[data-bot-modal], [role="dialog"], [role="alertdialog"], [aria-modal="true"], [role="menu"]';

/** The overlays open now, in document order: a ghost on its way out is not one. Every overlay query goes through here. */
export const openOverlays = (selector = OVERLAY_SELECTOR, root: Pick<ParentNode, "querySelectorAll"> = document) =>
  Array.from(root.querySelectorAll(selector)).filter((element) => !element.closest("[data-exiting]"));

export const hasOpenOverlay = (root?: Pick<ParentNode, "querySelectorAll">, selector?: string) =>
  openOverlays(selector, root).length > 0;

/** The dialogs that are open now, the top one last. */
export const modalPanels = (): Element[] => openOverlays("[data-bot-modal]");

const kindOf = (element: Element): Kind =>
  OVERLAYS.find((overlay) => element.matches(overlay.selector))?.kind ?? "popover";

/** The overlays inside a removed node (or the node itself), outermost first. */
function overlaysIn(node: Node): Element[] {
  if (!(node instanceof Element)) return [];
  const found = node.matches(ANY) ? [node] : Array.from(node.querySelectorAll(ANY));
  return found.filter((element, index) => !found.slice(0, index).some((outer) => outer.contains(element)));
}

/** Start catching removed overlays; returns the way back. */
export function installOverlayExit(win: Window & typeof globalThis = window): () => void {
  const reduced = () => win.matchMedia?.("(prefers-reduced-motion: reduce)").matches === true;
  const observer = new win.MutationObserver((records) => {
    if (reduced()) return;
    for (const record of records) {
      for (const removed of record.removedNodes) {
        for (const overlay of overlaysIn(removed)) {
          // A node React only moved is connected again by now; one that is already leaving is not left twice.
          if (overlay.isConnected || overlay.hasAttribute("data-exiting")) continue;
          overlay.setAttribute("data-exiting", kindOf(overlay));
          overlay.removeAttribute("popover"); // a closed popover is `display: none`: there would be nothing to fade
          overlay.setAttribute("inert", "");
          overlay.setAttribute("aria-hidden", "true");
          overlay.classList.add("kin-exit");
          // Re-attached, an iframe would load its page again (a signed URL, in a file preview) and media would play on.
          for (const frame of overlay.querySelectorAll("iframe")) frame.remove();
          for (const media of overlay.querySelectorAll("audio, video")) (media as HTMLMediaElement).pause();
          // First in <body>: an overlay opened in the same moment (a menu item that opens a dialog) paints over it.
          win.document.body.prepend(overlay);
          win.setTimeout(() => overlay.remove(), GHOST_MS);
        }
      }
    }
  });
  observer.observe(win.document.body, { childList: true, subtree: true });
  return () => observer.disconnect();
}
