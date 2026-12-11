// "Install app" (docs/design/ROUND-APP.md, R4). One button, three places to put it: `row` above the expanded
// sidebar's footer, `rail` on the collapsed rail, and the onboarding's step later (it reads `useInstall` itself). It
// shows only while installing is possible: Chromium, Edge or Brave said the page can be installed, and the app isn't
// installed yet. Firefox on Linux can't install a web app, so its row says so and what to do instead; Safari on a Mac installs
// it from its own menu (File › Add to Dock), which no page can open, so its row says where. The row arrives and
// leaves with the rest of the app's motion (`usePresence`), its arrow moves on hover, and the words swap as the install
// goes from asking to installing.
import { t } from "../../lib/i18n";
import { useState } from "react";
import { DownloadIcon } from "../../icons";
import { useInstall, type InstallKind, type InstallStep } from "../../lib/kinbot/install";
import { usePresence } from "../../lib/kinbot/presence";
import { RoundButton } from "../ui";

/** What the person is told about Firefox on Linux. */
export const firefoxNote = () => t("install.firefoxNote");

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
  const explains = firefox || kind === "safari"; // no install to ask for: the row says what to do
  const { mounted, leaving } = usePresence(kind === "ready" || (explains && variant === "row"));
  if (!mounted) return null;
  const busy = step !== "idle";
  const press = () => (explains ? setNote((open) => !open) : onInstall());

  if (variant === "rail") {
    return (
      <RoundButton
        className="kin-install-rail pop-in"
        data-leaving={leaving || undefined}
        title={t("install.title")}
        aria-label={t("install.title")}
        aria-busy={busy || undefined}
        disabled={busy}
        onClick={press}
      >
        <DownloadIcon size={15} aria-hidden="true" />
      </RoundButton>
    );
  }

  const label =
    step === "asking" ? t("install.waiting") : step === "accepted" ? t("install.installing") : t("install.title");
  return (
    <div className="kin-install px-2 pb-1" data-leaving={leaving || undefined}>
      <button
        type="button"
        onClick={press}
        disabled={busy}
        aria-busy={busy || undefined}
        aria-expanded={explains ? note : undefined}
        className="kin-install-row flex w-full min-w-0 items-center gap-2.5 rounded-[10px] px-2.5 py-[7px] text-left enabled:hover:bg-hover"
      >
        <span className="kin-install-icon grid size-8 shrink-0 place-items-center rounded-[10px] bg-fill-1 text-bot-text">
          <DownloadIcon size={15} aria-hidden="true" />
        </span>
        <span className="min-w-0 flex-1">
          <span key={label} className="kin-swap block truncate text-[13.5px] leading-5">
            {label}
          </span>
          <span className="block truncate text-[12px] leading-4 text-muted">
            {firefox ? t("install.noFirefox") : t("install.own")}
          </span>
        </span>
      </button>
      {explains && note && (
        <p role="note" className="kin-install-note pop-in px-2.5 pt-1.5 pb-1 text-[12px] leading-[17px] text-muted">
          {firefox ? firefoxNote() : t("install.safariNote")}
        </p>
      )}
    </div>
  );
}
