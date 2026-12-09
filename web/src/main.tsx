import "./lib/legacyStorage.run"; // fork: what Threebot stored moves to Kinbot's names before anything reads it
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "./index.css";
import App from "./App";
import "./kinbot.css";
import "./fork.css"; // fork: Kinbot's foundations, after Kinbot's styles
import { applyCorners } from "./lib/corners";
import { watchAppUpdate } from "./lib/fork/appUpdate"; // fork: "New version · Reload"
import { watchInstall } from "./lib/fork/install"; // fork: "Install app"
import { installOverlayExit } from "./lib/fork/overlayExit"; // fork: overlays fade out
import { keepFullscreen } from "./lib/fullscreen";
import { ensurePushSubscription, startPushPresence } from "./lib/push";
import { useApp, watchedView } from "./store";

applyCorners();
installOverlayExit(); // fork
watchInstall(); // fork: the install event can fire before the app renders, so listen first
createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
keepFullscreen();

if ("serviceWorker" in navigator && window.isSecureContext && !import.meta.env.DEV) {
  // fork: the page looks for a newer worker itself and says so when one takes over (lib/fork/appUpdate.ts); the worker
  // no longer reloads the window on its own, so this used to be a silent reload (or none at all) after an upgrade.
  watchAppUpdate({
    serviceWorker: navigator.serviceWorker,
    document,
    window,
    reload: () => window.location.reload(),
    // The gateway coming back after a restart is how an upgrade ends: look for the new worker right then.
    onReconnect: (listener) => {
      let last = useApp.getState().connection;
      return useApp.subscribe((state) => {
        if (state.connection === "open" && last !== "open") listener();
        last = state.connection;
      });
    },
  });
  window.addEventListener("load", () => {
    void navigator.serviceWorker.register(`${import.meta.env.BASE_URL}sw.js`, { scope: import.meta.env.BASE_URL, updateViaCache: "none" })
      .then(() => ensurePushSubscription())
      .catch(() => {});
  });
  startPushPresence(watchedView, (listener) => useApp.subscribe(listener));
}
