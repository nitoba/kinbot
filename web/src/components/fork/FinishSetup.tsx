// fork: Home's "Finish setting up" card ("09 · Onboarding · Home"): shown while the guide is paused ("Skip setup for now"), in the
// place of the notifications nudge. Continue setup goes back into the guide where it stopped; the X says "not interested" and
// ends the guide for good (it can still be started from Settings › General › Set up again).
import { t } from "../../lib/i18n";
import { ArrowRight, X } from "lucide-react";
import { STEPS } from "../../../../shared/fork-onboarding.mts";
import { onboard, useOnboardingStore } from "../../lib/fork/onboarding";
import { leftLabel, nextLine } from "../../lib/fork/onboardingModel";
import { useOnboardingLive } from "../../lib/fork/useOnboardingLive";
import { Pill } from "../ui";
import { KinbotMark } from "./KinbotMark";

/** Whether the guide is paused: Home shows the resume card then. */
export const useGuidePaused = () => useOnboardingStore((store) => store.state?.status === "paused");

export function FinishSetup() {
  const state = useOnboardingStore((store) => store.state);
  const { live } = useOnboardingLive(state?.botSlug);
  if (state?.status !== "paused") return null;
  const settled = STEPS.filter((step) => state.outcomes[step]).length;
  return (
    <section className="kin-finish kin-swap" aria-label={t("onboarding.finish.label")} data-testid="finish-setup">
      <KinbotMark size={44} mood="idle" />
      <div className="kin-finish-main">
        <div className="kin-finish-head">
          <h2>{t("onboarding.finish.label")}</h2>
          <span>{leftLabel(state)}</span>
        </div>
        <div className="kin-finish-segs" role="img" aria-label={`${settled} of ${STEPS.length} steps settled`}>
          {STEPS.map((step) => (
            <span key={step} data-done={state.outcomes[step] ? "" : undefined} />
          ))}
        </div>
        <p>{nextLine(state, live)}</p>
      </div>
      <Pill className="kin-finish-go" onClick={() => void onboard({ op: "resume" })}>
        {t("onboarding.finish.continue")} <ArrowRight size={14} aria-hidden="true" />
      </Pill>
      <button
        type="button"
        className="kin-finish-x"
        aria-label={t("onboarding.finish.dismiss")}
        onClick={() => void onboard({ op: "dismiss" })}
      >
        <X size={15} aria-hidden="true" />
      </button>
    </section>
  );
}
