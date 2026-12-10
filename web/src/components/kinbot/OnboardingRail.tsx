// The guide's rail (a top bar with a progress bar on a phone): the steps, which one the person is on, what is done. It is its own
// file because two pages draw it: the guide (Onboarding.tsx) and the first step before there is anyone signed in to keep the
// guide's state (account/SetupStep.tsx).
import { t } from "../../lib/i18n";
import { CheckIcon, LockIcon, MinusIcon } from "../../icons";
import type { StepId } from "../../../../shared/onboarding.mts";
import { ACCOUNT_ROW, reachable, type RailItem } from "../../lib/kinbot/onboardingModel";
import type { Locale } from "../../../../shared/i18n/index.mts";
import { LanguagePicker } from "../LanguagePicker";
import { KinbotMark } from "./KinbotMark";

const ICON = { done: CheckIcon, skipped: MinusIcon, locked: LockIcon } as const;

export function Rail({
  items,
  current,
  onGo,
  onSkip,
  sub,
  onLanguage,
}: {
  items: RailItem[];
  current: StepId | typeof ACCOUNT_ROW;
  onGo?: (step: StepId) => void;
  onSkip?: () => void;
  /** The line under the title, when the page has its own (the first step says only it is required). */
  sub?: string;
  /** How the first step, with nobody signed in, keeps a language. */
  onLanguage?: (locale: Locale) => void;
}) {
  return (
    <aside className="kin-ob-rail" aria-label={t("onboarding.rail.label")}>
      <div className="kin-ob-brand">
        <KinbotMark size={28} />
        <span>Kinbot</span>
      </div>
      <LanguagePicker className="kin-ob-language" onChoose={onLanguage} />
      <h2 className="kin-ob-rail-title">{t("onboarding.rail.title")}</h2>
      <p className="kin-ob-rail-sub">{sub ?? t("onboarding.rail.sub")}</p>
      <ol className="kin-ob-steps">
        {items.map((item) => {
          const Icon =
            item.status === "done" || item.status === "skipped" || item.status === "locked" ? ICON[item.status] : null;
          const id = item.id;
          const clickable =
            !!onGo &&
            id !== ACCOUNT_ROW &&
            reachable(item) &&
            id !== current &&
            (item.status === "done" || item.status === "skipped");
          const body = (
            <>
              <span className="kin-ob-dot" aria-hidden="true">
                {Icon ? <Icon size={13} /> : item.number}
              </span>
              <span className="kin-ob-step-text">
                <span className="kin-ob-step-title">{item.title}</span>
                {item.sub && (
                  <span key={item.sub} className="kin-swap kin-ob-step-sub" data-tone={item.tone ?? undefined}>
                    {item.sub}
                  </span>
                )}
              </span>
            </>
          );
          return (
            <li
              key={item.id}
              data-status={item.status}
              data-step={item.id}
              aria-current={item.id === current ? "step" : undefined}
            >
              {clickable ? (
                <button type="button" className="kin-ob-step-row" onClick={() => onGo(id)}>
                  {body}
                </button>
              ) : (
                <div className="kin-ob-step-row" aria-disabled={item.status === "locked" || undefined}>
                  {body}
                </div>
              )}
            </li>
          );
        })}
      </ol>
      {onSkip && (
        <div className="kin-ob-rail-foot">
          <button type="button" data-skip className="kin-ob-skip" onClick={onSkip}>
            {t("onboarding.rail.skip")}
          </button>
          <p>{t("onboarding.rail.later")}</p>
        </div>
      )}
    </aside>
  );
}

export type Segment = "done" | "current" | "next";

/** A step's place in the bar on a phone: the ones before it, the one it is, the ones after. */
export const segmentsOf = (total: number, at: number): Segment[] =>
  Array.from({ length: total }, (_, index) => (index + 1 < at ? "done" : index + 1 === at ? "current" : "next"));

export function TopBar({
  at,
  total,
  segments,
  known,
  onSkip,
  onLanguage,
}: {
  at: number;
  total: number;
  segments: readonly Segment[];
  /** Which steps there are is settled; until then there is no progress to draw. */
  known: boolean;
  onSkip?: () => void;
  onLanguage?: (locale: Locale) => void;
}) {
  return (
    <header className="kin-ob-top">
      <div className="kin-ob-top-row">
        <KinbotMark size={26} />
        <span className="kin-ob-top-title">{t("onboarding.rail.title")}</span>
        <LanguagePicker className="kin-ob-language" short onChoose={onLanguage} />
        {onSkip && (
          <button type="button" data-skip className="kin-ob-skip" onClick={onSkip}>
            {t("onboarding.top.skip")}
          </button>
        )}
      </div>
      {known && (
        <div
          className="kin-ob-progress"
          role="progressbar"
          aria-label={t("onboarding.top.progress")}
          aria-valuemin={1}
          aria-valuemax={total}
          aria-valuenow={at}
        >
          <div className="kin-ob-segs">
            {segments.map((state, index) => (
              <span key={index} data-state={state} />
            ))}
          </div>
          <span className="kin-ob-count">{t("onboarding.top.count", { at, total })}</span>
        </div>
      )}
    </header>
  );
}
