// The pieces every onboarding step is made of: what the page hands its steps (`StepContext`), the frame (eyebrow, title,
// lede, body) with its footer pinned under it, a card, and the step's own words for "locked". The page is Onboarding.tsx; the
// bodies are OnboardingSteps.tsx and OnboardingFirstBot.tsx.
import { t } from "../../lib/i18n";
import { clsx } from "clsx";
import { ArrowLeftIcon, ArrowRightIcon } from "../../icons";
import { createContext, useContext, useEffect, useRef, type ReactNode } from "react";
import type { OnboardingState, StepId } from "../../../../shared/onboarding.mts";
import type { CrewEvent } from "../../lib/kinbot/crewReactions";
import { copyOf, progressOf, stepBefore, type Live } from "../../lib/kinbot/onboardingModel";
import { Pill, Spinner } from "../ui";

/** What the page gives each step: where things stand, what is true now, and the ways to move on and to make the crew react. */
export type StepContext = {
  state: OnboardingState;
  live: Live;
  narrow: boolean;
  send: (event: CrewEvent) => void;
  /** The step is settled (done): moves on and the crew hops along. */
  next: (step: StepId, botSlug?: string) => void;
  /** The step is skipped: moves on and the crew droops, then says it is fine. */
  skip: (step: StepId, sub?: string) => void;
  back: () => void;
  go: (step: StepId) => void;
  setNotifying: (on: boolean) => void;
  /** The colour the page glows with: the bot being made, or null for the usual one. */
  setTint: (color: string | null) => void;
};

export const Step = createContext<StepContext | null>(null);

export function useStep(): StepContext {
  const context = useContext(Step);
  // i18n-ok: a developer error, never on screen
  if (!context) throw new Error("An onboarding step needs the page around it.");
  return context;
}

export type FooterProps = {
  /** Back, to the step before; left out on the first step. */
  back?: boolean;
  secondary?: { label: string; onClick: () => void };
  note?: ReactNode;
  primary: {
    label: string;
    onClick: () => void;
    disabled?: boolean;
    busy?: boolean;
    /** A softer button, for "Not now". */
    quiet?: boolean;
    arrow?: boolean;
    /** Before the label, instead of the arrow after it. */
    icon?: ReactNode;
  };
};

export function StepFooter({ back, secondary, note, primary }: FooterProps) {
  const step = useStep();
  return (
    <footer className="kin-ob-footer">
      {back && stepBefore(step.state, step.live) && (
        <Pill variant="soft" className="kin-ob-back" onClick={step.back}>
          <ArrowLeftIcon size={14} aria-hidden="true" />
          <span>{t("onboarding.back")}</span>
        </Pill>
      )}
      {secondary && (
        <button type="button" data-skip className="kin-ob-skip-step" onClick={secondary.onClick}>
          {secondary.label}
        </button>
      )}
      <span className="kin-ob-note" aria-live="polite">
        <span className="kin-ob-note-text">{note}</span>
      </span>
      <Pill
        variant={primary.quiet ? "soft" : "primary"}
        className="kin-ob-primary"
        data-quiet={primary.quiet || undefined}
        disabled={primary.disabled || primary.busy}
        aria-busy={primary.busy || undefined}
        aria-label={primary.label}
        title={primary.label}
        onClick={primary.onClick}
      >
        {primary.busy && <Spinner size={14} />}
        {primary.icon}
        <span key={primary.label} className="kin-swap kin-ob-label">
          {primary.label}
        </span>
        {primary.arrow !== false && !primary.quiet && !primary.icon && !primary.busy && (
          <ArrowRightIcon size={15} aria-hidden="true" />
        )}
      </Pill>
    </footer>
  );
}

/** A step: its eyebrow, title and lede (`title` and `lede` override the table's), the body, and the footer pinned to the bottom. */
export function StepFrame({
  step,
  eyebrow,
  heading,
  lede,
  footer,
  children,
}: {
  step: StepId;
  eyebrow?: ReactNode;
  heading?: string;
  lede?: ReactNode;
  footer: FooterProps;
  children: ReactNode;
}) {
  const { state, live } = useStep();
  const progress = progressOf(state, live);
  const title = useRef<HTMLHeadingElement>(null);
  // A new step puts the reader at its title, which a screen reader then announces; the page doesn't jump.
  useEffect(() => title.current?.focus({ preventScroll: true }), []);
  const copy = copyOf(step);
  return (
    <section className="kin-ob-step" data-step={step} aria-labelledby="kin-ob-title">
      <div className="kin-ob-body">
        <p className="kin-ob-eyebrow" data-ready={step === "ready" || undefined}>
          {eyebrow ?? t("onboarding.eyebrow", progress)}
        </p>
        <h1 id="kin-ob-title" ref={title} tabIndex={-1} className="kin-ob-title">
          {heading ?? copy.title}
        </h1>
        {(lede ?? copy.lede) && <p className="kin-ob-lede">{lede ?? copy.lede}</p>}
        {children}
      </div>
      <StepFooter {...footer} />
    </section>
  );
}

/** The boxed block most bodies are: a quiet card, or one that carries a tone (good, bad, busy). */
export function Card({
  tone,
  className,
  children,
  ...rest
}: {
  tone?: "good" | "bad" | "warn" | "busy";
  className?: string;
  children: ReactNode;
} & Omit<React.HTMLAttributes<HTMLDivElement>, "className">) {
  return (
    <div {...rest} className={clsx("kin-ob-card", className)} data-tone={tone}>
      {children}
    </div>
  );
}
