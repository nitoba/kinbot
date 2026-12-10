// A screen of the account that comes over the running app (the session ended, a new password): while it is up, nothing else on the
// page can be reached. The app is in #root, but its dialogs, sheets and toasts are beside it in <body>, so everything there goes
// `inert` (no focus, no click, nothing for a screen reader or find-in-page) except the screens marked `data-alone`, and what
// opens later does too. Keys stop before the app's own shortcuts. All of it comes back as it was, and so does the cursor.
import { useEffect, useState } from "react";

export function useAlone() {
  const [before] = useState(() => document.activeElement);
  useEffect(() => {
    const silenced = new Set<Element>();
    const silence = () => {
      for (const child of document.body.children) {
        if (child.hasAttribute("inert") || child.hasAttribute("data-alone")) continue;
        child.setAttribute("inert", "");
        silenced.add(child);
      }
    };
    silence();
    const observer = typeof MutationObserver === "undefined" ? null : new MutationObserver(silence);
    observer?.observe(document.body, { childList: true });
    // React hears a key on <body> at the latest; the app's shortcuts and dialogs listen on the window.
    const hold = (event: KeyboardEvent) => event.stopPropagation();
    document.addEventListener("keydown", hold);
    return () => {
      observer?.disconnect();
      document.removeEventListener("keydown", hold);
      for (const child of silenced) child.removeAttribute("inert");
      // Back where they were: the field they were writing in takes the cursor again.
      if (before instanceof HTMLElement && before.isConnected) before.focus({ preventScroll: true });
    };
  }, [before]);
}
