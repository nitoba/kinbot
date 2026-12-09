// fork (#67): the card under the isolation switch: "When it turns on by default" (board "24 · Access · State sheet"). Each criterion of
// docs/design/ISOLATION-DEFAULT.md is a row with a check (met) or a dash (waiting) and what the gateway read on this computer.
import { Check, Minus } from "lucide-react";
import type { CSSProperties } from "react";
import { useEffect, useState } from "react";
import { getIsolationCriteria, type CriteriaAnswer } from "../../lib/fork/isolationCriteria";
import { Skeleton } from "./Shimmer";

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
        When it turns on by default
      </h3>
      {!answer ? (
        failed ? (
          <p role="alert" className="kin-crit-foot">
            Couldn't read the criteria from this computer.
          </p>
        ) : (
          <div className="shimmer-container kin-crit-rows" role="status" aria-label="Loading the criteria">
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
                  {criterion.state === "met" ? (
                    <Check size={12} strokeWidth={3} />
                  ) : (
                    <Minus size={12} strokeWidth={3} />
                  )}
                </span>
                <span className="min-w-0">
                  <span className="kin-crit-label">
                    {criterion.label}
                    <span className="sr-only">{criterion.state === "met" ? " (met)" : " (not yet)"}</span>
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
