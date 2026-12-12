// The first-run guide as a page of its own ("09 · Onboarding", docs/design/ROUND-APP.md R6). While the guide is active it
// takes the place of the whole app: a rail of the steps on the left (a top bar with a progress bar on a phone), the step in
// a rounded panel on the right, Kinbot hosting and the crew watching above it. The guide's state is lib/kinbot/onboarding.ts;
// what is true now (T3, providers, the app, notifications) is read live and never kept; the faces are the crew reducer's.
import { t } from "../../lib/i18n";
import { clsx } from "clsx";
import { WifiOffIcon } from "../../icons";
import { useEffect, useMemo, useRef, useState, type PointerEvent } from "react";
import { botTokens } from "../../lib/kinbot/botTokens";
import type { StepId } from "../../../../shared/onboarding.mts";
import { restOf, TIMING } from "../../lib/kinbot/crewReactions";
import { acknowledgeElsewhere, onboard, useOnboarding, useOnboardingStore } from "../../lib/kinbot/onboarding";
import { progressOf, providerEvent, railOf, stepBefore } from "../../lib/kinbot/onboardingModel";
import { deviceKind } from "../../lib/kinbot/activity";
import { useProviders } from "../../lib/kinbot/providers";
import { useCrew } from "../../lib/kinbot/useCrew";
import { useNarrow, useOnline } from "../../lib/kinbot/useNarrow";
import { useOnboardingLive } from "../../lib/kinbot/useOnboardingLive";
import { useApp } from "../../store";
import { Pill } from "../ui";
import { Rail, segmentsOf, TopBar } from "./OnboardingRail";
import { useAccount } from "../../lib/kinbot/account/accountStore";
import { OnboardingCrew } from "./OnboardingCrew";
import { ConnectStep } from "./OnboardingConnect";
import { FirstBotStep } from "./OnboardingFirstBot";
import { Step, type StepContext } from "./OnboardingParts";
import { AppStep, T3Step } from "./OnboardingSteps";
import { PhoneStep } from "./OnboardingPhone";
import { ProvidersStep } from "./OnboardingAccounts";
import { ReadyStep } from "./OnboardingReady";

const BODIES: Record<StepId, () => React.JSX.Element> = {
  t3: T3Step,
  providers: ProvidersStep,
  bot: FirstBotStep,
  connect: ConnectStep,
  app: AppStep,
  notify: PhoneStep,
  ready: ReadyStep,
};

const reducedMotion = () => window.matchMedia?.("(prefers-reduced-motion: reduce)").matches === true;

/**
 * The step on show: it leaves for 160 ms when the guide moves, then the next one slides in over 240 ms. Reduced motion swaps at once.
 * `shown` lags `at` by the leave, and "leaving" is just that gap.
 */
function useShown(at: StepId) {
  const [shown, setShown] = useState(at);
  const reduced = reducedMotion();
  useEffect(() => {
    if (reduced || at === shown) return;
    const swap = setTimeout(() => setShown(at), TIMING.slideOut);
    return () => clearTimeout(swap);
  }, [at, shown, reduced]);
  return { shown: reduced ? at : shown, leaving: !reduced && at !== shown };
}

export function Onboarding({ elsewhere = false }: { elsewhere?: boolean }) {
  const { state } = useOnboarding();
  if (!state) return null;
  return <Guide state={state} elsewhere={elsewhere} />;
}

function Guide({
  state,
  elsewhere,
}: {
  state: NonNullable<ReturnType<typeof useOnboarding>["state"]>;
  elsewhere: boolean;
}) {
  const narrow = useNarrow();
  const online = useOnline();
  const { live: seen } = useOnboardingLive(state.botSlug, { tools: true });
  // "Create your access" was the first step, and it is done: the account exists (issue #240).
  const hasAccount = useAccount((account) => account.state?.status === "ready");
  // On a phone the phone step is the one that installs the app (issue #288).
  const [phone] = useState(() => deviceKind() === "phone");
  const live = useMemo(() => ({ ...seen, phone, ...(hasAccount ? { account: true } : {}) }), [seen, phone, hasAccount]);
  // The page takes the colour of the bot being made, and keeps the colour of the one that was.
  const [tint, setTint] = useState<string | null>(null);
  const person = useApp((s) => s.settings?.userName);
  const bot = useApp((s) => (state.botSlug ? s.bots[state.botSlug] : undefined));
  const { shown, leaving } = useShown(state.at);
  const locked = shown === "bot" && live.providersKnown && live.connected.length === 0;
  const rest = useMemo(
    () => restOf(shown, { t3: live.t3, locked, person: person || undefined, bot: bot?.name }),
    [shown, live.t3, locked, person, bot?.name],
  );
  const { view, send } = useCrew(rest);
  // Which steps there are waits for the look at the other apps, a moment at most: the total never changes mid-way.
  const known = live.toolsFound !== null;
  const rail = known ? railOf(state, live) : [];

  // The T3 Code step is only for a T3 that doesn't answer: one that answers settles it, with nothing to press. A person who
  // saw it down is left on the card that says it is back.
  const [sawDown, setSawDown] = useState(false);
  if (live.t3 === "down" && !sawDown) setSawDown(true);
  const askedT3 = useRef(false);
  useEffect(() => {
    if (elsewhere || state.at !== "t3" || live.t3 !== "open" || sawDown || askedT3.current) return;
    // Once only: a gateway that can't save it puts the guide back on this step, which then waits for Continue.
    askedT3.current = true;
    void onboard({ op: "complete", step: "t3" });
  }, [elsewhere, state.at, live.t3, sawDown]);

  // With no tool anywhere to bring, "Connect your apps" is passed over on the way out of the first bot: after the gateway
  // has the bot step, so a save that fails never skips past it.
  // On a phone, "Install the app" is passed over the same way: the phone step adds the app to the home screen itself.
  const leave = async (action: { op: "complete" | "skip"; step: StepId; botSlug?: string }) => {
    await onboard(action);
    if (action.step === "bot" && live.toolsFound === 0 && useOnboardingStore.getState().state?.at === "connect")
      await onboard({ op: "skip", step: "connect" });
    if (live.phone && useOnboardingStore.getState().state?.at === "app") await onboard({ op: "go", at: "notify" });
  };

  // The crew arrives with the page.
  useEffect(() => send({ type: "arrive" }), [send]);

  // What the providers' list does (a sign-in ends, an install fails) is the crew's news on the providers step.
  const list = useProviders((s) => s.list);
  const before = useRef(list);
  useEffect(() => {
    const event = shown === "providers" ? providerEvent(before.current, list) : null;
    before.current = list;
    if (event) send(event);
  }, [list, shown, send]);

  const context: StepContext = {
    state,
    live,
    narrow,
    send,
    setTint,
    next: (step, botSlug) => {
      send({ type: "step-done" });
      void leave({ op: "complete", step, ...(botSlug ? { botSlug } : {}) });
    },
    skip: (step, sub) => {
      send({ type: "skip", ...(sub ? { sub } : {}) });
      void leave({ op: "skip", step });
    },
    go: (step) => {
      send({ type: "click" });
      void onboard({ op: "go", at: step });
    },
    back: () => {
      const previous = stepBefore(state, live);
      if (previous) context.go(previous);
    },
  };

  // The crew watches the page: a press blinks, typing is listened to, a row or "Skip" under the pointer is looked at.
  const row = useRef<Element | null>(null);
  const lastTyping = useRef(0);
  const down = (event: PointerEvent<HTMLElement>) => {
    if ((event.target as HTMLElement).closest("button, a, [role=button], summary")) send({ type: "click" });
  };
  const input = () => {
    const now = Date.now();
    if (now - lastTyping.current < 500) return;
    lastTyping.current = now;
    send({ type: "typing" });
  };
  const over = (event: PointerEvent<HTMLElement>) => {
    const skip = (event.target as HTMLElement).closest("[data-skip]");
    if (skip === row.current) return;
    row.current = skip;
    if (skip) send({ type: "hover-skip" });
  };
  const pause = () => {
    send({ type: "skip" });
    void onboard({ op: "pause" });
  };
  const Body = BODIES[shown];
  // A phone's first bot needs the whole screen for the face and the form.
  const crew = !(narrow && shown === "bot" && !locked);
  return (
    <Step.Provider value={context}>
      <div
        className="kin-ob"
        style={botTokens(tint ?? bot?.color ?? "green")}
        data-at={shown}
        data-narrow={narrow || undefined}
        data-testid="onboarding"
        onPointerDown={down}
        onPointerOver={over}
        onInput={input}
      >
        {!narrow && <Rail items={rail} onGo={context.go} onSkip={pause} current={state.at} />}
        <main className={clsx("kin-ob-panel", !narrow && "kin-inset")} data-inset={narrow ? undefined : ""}>
          {narrow && (
            <TopBar
              {...progressOf(state, live)}
              segments={segmentsOf(progressOf(state, live).total, progressOf(state, live).at)}
              known={known}
              onSkip={pause}
            />
          )}
          {!online && (
            <div className="kin-ob-offline" role="status">
              <WifiOffIcon size={15} aria-hidden="true" />
              <div>
                <b>{t("onboarding.offline.title")}</b>
                <span>{t("onboarding.offline.text")}</span>
              </div>
            </div>
          )}
          <div className="kin-ob-col" inert={!online || undefined}>
            {crew && (
              <OnboardingCrew
                view={view}
                lamp={live.t3 === "open" ? "ok" : live.t3 === "down" ? "down" : "reconnecting"}
                newcomer={
                  shown === "ready" && bot
                    ? {
                        name: bot.name,
                        shape: bot.shape,
                        color: bot.color,
                        material: bot.material,
                        picture: bot.avatarImage,
                      }
                    : null
                }
                narrow={narrow}
              />
            )}
            {elsewhere ? (
              <Elsewhere />
            ) : (
              <div key={shown} className="kin-ob-swap" data-leaving={leaving || undefined}>
                {known && <Body />}
              </div>
            )}
          </div>
        </main>
      </div>
    </Step.Provider>
  );
}

/** The guide ended on another device while this page was open: it says so, then goes to Home. */
function Elsewhere() {
  return (
    <section className="kin-ob-step" aria-labelledby="kin-ob-title">
      <div className="kin-ob-body">
        <h1 id="kin-ob-title" className="kin-ob-title">
          {t("onboarding.done.title")}
        </h1>
        <div className="kin-ob-card" data-tone="good">
          <div className="kin-ob-card-main">
            <p className="kin-ob-card-title">{t("onboarding.done.text")}</p>
            <Pill className="kin-ob-light" onClick={acknowledgeElsewhere}>
              {t("onboarding.done.home")}
            </Pill>
          </div>
        </div>
      </div>
    </section>
  );
}
