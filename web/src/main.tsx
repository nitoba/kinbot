import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "./index.css";
import App from "./App";
import "./kinbot.css";
import "./foundations.css"; // Kinbot's foundations, after Kinbot's styles
import "./icons.css"; // The icon tones (src/icons)
import "./details.css"; // The Details panel beside a conversation
import "./dialogs.css"; // The dialogs around a conversation
import "./cut.css"; // An answer that was cut, and "Go on from here"
import "./rooms.css";
import "./lines.css"; // The messages of a conversation, on the screen and far from it
import "./month.css"; // The routines' month
import "./composer.css"; // The composer: the place to write, its tools and Send
import "./dictation.css"; // Local dictation: the models, the offer over the composer, the microphone's notes
import "./queued.css"; // A message in line: its buttons, and its words while they are changed
import "./questions.css"; // The bot's question that rises from behind the composer (#227)
import "./scroll-strip.css";
import "./pause.css"; // A paused bot: its card, "Pause Atlas" and what was left
import "./fine-access.css"; // "Acesso fino": a bot's apps and tools, and the approval of one call
import { keepBeat } from "./lib/kinbot/beat"; // What moves while bots work steps together
import { LocaleBoundary } from "./components/LocaleBoundary";
import { applyCorners } from "./lib/corners";
import { watchChatWidth } from "./lib/kinbot/chatWidth";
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
import { whenSignedInAsOwner } from "./lib/kinbot/people/whenOwner"; // push and presence wait for the gateway to say this is the owner

installPageKey(); // before anything asks the gateway
captureLink();
watchLinks(); // a link opened in a tab that is already running changes only the hash
watchSession();
applyCorners();
applyTextSize();
watchChatWidth();
installOverlayExit();
installReplyVoices();
keepBeat();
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
