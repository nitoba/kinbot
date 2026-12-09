// fork: what the app opens on (docs/design/ROUND-APP.md, R6): the first-run guide in place of the whole shell while it is active,
// otherwise the shell. The rule that keeps an existing install unchanged: the shell never waits for the guide's state. A boot
// that opened from the saved copy (it shows at once, even offline) draws the shell now and lets the guide take over only if the
// gateway then says `active`; a boot with no copy already waited for the gateway, so it waits (at most
// `ONBOARDING_TIMEOUT_MS`) for the one answer that says which of the two to draw. A gateway that doesn't answer, or has no
// guide, means the shell.
import { t } from "../../lib/i18n";
import { Component, useEffect, type ReactNode } from "react";
import { Spinner, Pill } from "../ui";
import { bypassGuide, dismissNote, useOnboarding } from "../../lib/fork/onboarding";
import { storeShared } from "../../store/context";
import { Onboarding } from "./Onboarding";

const NOTE_MS = 9_000;

/** The guide's own boundary: a guide that throws every time must not be the only way into the app. */
class GuideBoundary extends Component<{ children: ReactNode; onOpenApp: () => void }, { error: Error | null }> {
  state = { error: null as Error | null };
  static getDerivedStateFromError(error: Error) {
    return { error };
  }
  render() {
    if (!this.state.error) return this.props.children;
    return (
      <div className="grid flex-1 place-items-center bg-chat p-8 text-center" role="alert">
        <div>
          <div className="text-[15px] font-medium">{t("error.wrong")}</div>
          <div className="mt-2 max-w-[420px] font-mono text-[12px] text-muted">{this.state.error.message}</div>
          <div className="mt-4 flex flex-wrap justify-center gap-2">
            <Pill onClick={() => this.setState({ error: null })}>{t("provider.tryAgain")}</Pill>
            <Pill onClick={this.props.onOpenApp}>{t("error.openKinbot")}</Pill>
          </div>
        </div>
      </div>
    );
  }
}

const Waiting = () => (
  <div className="grid h-full place-items-center bg-app">
    <div role="status" className="flex items-center gap-2 text-[14px] text-muted">
      <Spinner size={16} />
      {t("error.loadingBot")}
    </div>
  </div>
);

/** A small line for what the gateway couldn't save and the page kept for this session. It never blocks anything. */
function Note({ text }: { text: string }) {
  // Keyed by its text, so a new note starts its own clock.
  useEffect(() => {
    const timer = setTimeout(dismissNote, NOTE_MS);
    return () => clearTimeout(timer);
  }, []);
  return (
    <div className="kin-ob-note-hold pop-in" role="status" data-testid="onboarding-note">
      <span>{text}</span>
      <button type="button" onClick={dismissNote}>
        {t("common.dismiss")}
      </button>
    </div>
  );
}

export function FirstRun({ children }: { children: ReactNode }) {
  const { state, loaded, elsewhere, note, bypassed } = useOnboarding();
  const guide = !bypassed && (state?.status === "active" || (elsewhere && state?.status === "done"));
  const body =
    !loaded && !storeShared.copied ? (
      <Waiting />
    ) : guide ? (
      <GuideBoundary onOpenApp={bypassGuide}>
        <Onboarding elsewhere={state?.status === "done"} />
      </GuideBoundary>
    ) : (
      children
    );
  return (
    <>
      {body}
      {note && <Note key={note} text={note} />}
    </>
  );
}
