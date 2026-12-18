import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "./index.css";
import App from "./App";
import "./kinbot.css";
import "./foundations.css"; // Kinbot's foundations, after Kinbot's styles
import "./icons.css"; // The icon tones (src/icons)
import "./details.css"; // The Details panel beside a conversation
import "./dialogs.css"; // The dialogs around a conversation
import "./rooms.css";
import "./composer.css"; // The composer: the place to write, its tools and Send
import "./dictation.css"; // Local dictation: the models, the offer over the composer, the microphone's notes
import "./questions.css"; // The bot's question that rises from behind the composer (#227)
import "./scroll-strip.css";
import { LocaleBoundary } from "./components/LocaleBoundary";
import { applyCorners } from "./lib/corners";
import { applyTextSize } from "./lib/kinbot/textSize"; // this device's text size, before the first paint
import { watchAppUpdate } from "./lib/kinbot/appUpdate"; // "New version · Reload"
import { watchInstall } from "./lib/kinbot/install"; // "Install app"
import { installOverlayExit } from "./lib/kinbot/overlayExit"; // Overlays fade out
import { keepFullscreen } from "./lib/fullscreen";
import { ensurePushSubscription, startPushPresence } from "./lib/push";
import { useApp, watchedView } from "./store";
import { captureLink, watchLinks } from "./lib/kinbot/account/accountLink"; // `/#setup=…` and `/#password=…` leave the address bar at once
import { watchSession } from "./lib/kinbot/account/sessionWatch"; // A session that ends under the open app
import { installPageKey } from "./lib/pageKey"; // (#245) The cookie and this page's own key, together
import { installReplyVoices } from "./lib/kinbot/replyVoicePlayer"; // (#304) Listen reads with the bot's local voice
import { inPersonMode } from "./lib/kinbot/people/mode"; // organizations stage 2: someone invited has no push and no presence to report

/** Runs `job` once the page is signed in. A person's app never does: push and presence are routes of the owner's. */
function whenSignedInAsOwner(job: () => void) {
  const run = () => {
    if (!inPersonMode()) job();
  };
  if (useApp.getState().auth === "ready") return run();
  const stop = useApp.subscribe((state) => {
    if (state.auth !== "ready") return;
    stop();
    run();
  });
}

installPageKey(); // before anything asks the gateway
captureLink();
watchLinks(); // a link opened in a tab that is already running changes only the hash
watchSession();
applyCorners();
applyTextSize();
installOverlayExit();
installReplyVoices();
watchInstall(); // The install event can fire before the app renders, so listen first
createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <LocaleBoundary>
      <App />
    </LocaleBoundary>
  </StrictMode>,
);
keepFullscreen();

if ("serviceWorker" in navigator && window.isSecureContext && !import.meta.env.DEV) {
  // The page looks for a newer worker itself and says so when one takes over (lib/kinbot/appUpdate.ts); the worker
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
  // A worker that takes over asks which windows know the page's key (sw.ts, #245).
  navigator.serviceWorker.addEventListener("message", (event) => {
    if (event.data === "kinbot-key?") event.ports[0]?.postMessage(true);
  });
  navigator.serviceWorker.startMessages();
  window.addEventListener("load", () => {
    void navigator.serviceWorker
      .register(`${import.meta.env.BASE_URL}sw.js`, { scope: import.meta.env.BASE_URL, updateViaCache: "none" })
      .then(() => whenSignedInAsOwner(() => void ensurePushSubscription()))
      .catch(() => {});
  });
  whenSignedInAsOwner(() => startPushPresence(watchedView, (listener) => useApp.subscribe(listener)));
}
