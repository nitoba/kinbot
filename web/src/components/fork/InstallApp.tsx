// fork: "Install app" (docs/design/ROUND-APP.md, R4). One button, three places to put it: `row` above the expanded
// sidebar's footer, `rail` on the collapsed rail, and the onboarding's step later (it reads `useInstall` itself). It
// shows only while installing is possible: Chromium, Edge or Brave said the page can be installed, and the app isn't
// installed yet. Firefox on Linux can't install a web app, so its row says so and what to do instead. The row arrives and
// leaves with the rest of the app's motion (`usePresence`), its arrow moves on hover, and the words swap as the install
// goes from asking to installing.
import { useState } from "react";
import { Download } from "lucide-react";
import { useInstall, type InstallKind, type InstallStep } from "../../lib/fork/install";
import { usePresence } from "../../lib/fork/presence";
import { RoundButton } from "../ui";

/** What the person is told about Firefox on Linux. */
export const FIREFOX_NOTE =
  "Firefox can't install apps on Linux. Open Kinbot in Chromium, Edge or Brave to install it, or keep this tab pinned.";

export function InstallApp({ variant }: { variant: "row" | "rail" }) {
  const { kind, step, install } = useInstall();
  return <InstallView variant={variant} kind={kind} step={step} onInstall={() => void install()} />;
}

/** The button for a state; `InstallApp` feeds it the live one. */
export function InstallView({
  variant,
  kind,
  step,
  onInstall,
}: {
  variant: "row" | "rail";
  kind: InstallKind;
  step: InstallStep;
  onInstall: () => void;
}) {
  const [note, setNote] = useState(false);
  const firefox = kind === "firefox";
  const { mounted, leaving } = usePresence(kind === "ready" || (firefox && variant === "row"));
  if (!mounted) return null;
  const busy = step !== "idle";
  const press = () => (firefox ? setNote((open) => !open) : onInstall());

  if (variant === "rail") {
    return (
      <RoundButton
        className="kin-install-rail pop-in"
        data-leaving={leaving || undefined}
        title="Install app"
        aria-label="Install app"
        aria-busy={busy || undefined}
        disabled={busy}
        onClick={press}
      >
        <Download size={15} aria-hidden="true" />
      </RoundButton>
    );
  }

  const label = step === "asking" ? "Waiting for your browser…" : step === "accepted" ? "Installing…" : "Install app";
  return (
    <div className="kin-install px-2 pb-1" data-leaving={leaving || undefined}>
      <button
        type="button"
        onClick={press}
        disabled={busy}
        aria-busy={busy || undefined}
        aria-expanded={firefox ? note : undefined}
        className="kin-install-row flex w-full min-w-0 items-center gap-2.5 rounded-[10px] px-2.5 py-[7px] text-left enabled:hover:bg-hover"
      >
        <span className="kin-install-icon grid size-8 shrink-0 place-items-center rounded-[10px] bg-fill-1 text-bot-text">
          <Download size={15} aria-hidden="true" />
        </span>
        <span className="min-w-0 flex-1">
          <span key={label} className="kin-swap block truncate text-[13.5px] leading-5">
            {label}
          </span>
          <span className="block truncate text-[12px] leading-4 text-muted">
            {firefox ? "Not available in Firefox" : "Its own window and icon"}
          </span>
        </span>
      </button>
      {firefox && note && (
        <p role="note" className="kin-install-note pop-in px-2.5 pt-1.5 pb-1 text-[12px] leading-[17px] text-muted">
          {FIREFOX_NOTE}
        </p>
      )}
    </div>
  );
}
