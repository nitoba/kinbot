// (#67) The card under the isolation switch: t("isolation.criteria.title") (board "24 · Access · State sheet"). Each criterion of
// docs/design/ISOLATION-DEFAULT.md is a row with a check (met) or a dash (waiting) and what the gateway read on this computer.
import { CheckIcon, MinusIcon } from "../../icons";
import type { CSSProperties } from "react";
import { useEffect, useState } from "react";
import { getIsolationCriteria, type CriteriaAnswer } from "../../lib/kinbot/isolationCriteria";
import { Skeleton } from "./Shimmer";
import { t } from "../../lib/i18n";

/** Read when it appears; the page gives it a new `key` when the switch changes, so they are read again (the days it has been on, the sandbox T3 launches). */
export function IsolationCriteria() {
  const [answer, setAnswer] = useState<CriteriaAnswer | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let live = true;
    getIsolationCriteria().then(
      (next) => live && (setAnswer(next), setFailed(false)),
      () => live && setFailed(true),
    );
    return () => {
      live = false;
    };
  }, []);
  return (
    <section className="kin-crit" aria-labelledby="kin-crit-title" data-kin-trusted="">
      <h3 id="kin-crit-title" className="kin-crit-title">
        {t("isolation.criteria.title")}
      </h3>
      {!answer ? (
        failed ? (
          <p role="alert" className="kin-crit-foot">
            {t("isolation.criteria.failed")}
          </p>
        ) : (
          <div className="shimmer-container kin-crit-rows" role="status" aria-label={t("isolation.criteria.loading")}>
            {[0, 1, 2].map((index) => (
              <Skeleton key={index} width="100%" height={34} radius={10} />
            ))}
          </div>
        )
      ) : (
        <>
          <ul className="kin-crit-rows">
            {answer.criteria.map((criterion, index) => (
              <li
                key={criterion.id}
                className="kin-crit-row"
                data-state={criterion.state}
                style={{ ["--i" as string]: index } as CSSProperties}
              >
                <span className="kin-crit-mark" aria-hidden="true">
                  {criterion.state === "met" ? <CheckIcon size={12} /> : <MinusIcon size={12} />}
                </span>
                <span className="min-w-0">
                  <span className="kin-crit-label">
                    {criterion.label}
                    <span className="sr-only">{` (${criterion.state === "met" ? t("isolation.criteria.met") : t("isolation.criteria.notYet")})`}</span>
                  </span>
                  <span className="kin-crit-detail">{criterion.detail}</span>
                </span>
              </li>
            ))}
          </ul>
          <p className="kin-crit-foot">{answer.summary}</p>
        </>
      )}
    </section>
  );
}
