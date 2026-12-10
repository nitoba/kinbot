// What an imported server runs, shown in full before anything is saved (issue #82, part 2, security round): the whole command line
// (never cut off), every variable it sets with its value (a credential only as a mask), the ones that change how a program starts
// highlighted, and any key found inside the command or address named as not copied. Used by Settings' Import (always open) and the
// onboarding step (behind "What it runs"), so the person decides with the same facts in front of them.
import { t } from "../../lib/i18n";
import { importWords } from "../../lib/kinbot/importWords";
import { clsx } from "clsx";
import { TriangleAlertIcon } from "../../icons";
import { RISKY_VARIABLE } from "../../../../shared/mcp-import.mts";
import type { FoundServer } from "../../lib/kinbot/connectorsAdd";

export const runsLine = () => t("connect.runsLine");
const MASK = "••••••••";

export function ServerDetails({ server, className }: { server: FoundServer; className?: string }) {
  const variables = server.variables;
  return (
    <div data-details={server.key} className={clsx("flex flex-col gap-1.5 text-[12px]", className)}>
      <div>
        <span className="text-text-subtle">
          {server.transport === "stdio" ? t("connect.runs1") : t("connect.connectsTo")}{" "}
        </span>
        <code data-command className="font-mono break-all whitespace-pre-wrap">
          {server.summary}
        </code>
      </div>
      {variables.length > 0 && (
        <dl data-variables className="m-0 flex flex-col gap-0.5">
          {variables.map((variable) => {
            const risky = RISKY_VARIABLE.test(variable.name);
            return (
              <div
                key={variable.name}
                data-variable={variable.name}
                data-risky={risky || undefined}
                className={clsx("flex gap-1.5 font-mono break-all", risky && "text-warn-text")}
              >
                <dt className="shrink-0 font-semibold">{variable.name}</dt>
                <dd className="m-0">
                  {variable.secret ? (
                    <span className="text-text-subtle">{t("connect.secretHidden", { mask: MASK })}</span>
                  ) : variable.missing ? (
                    <span className="text-text-subtle">{t("connect.empty")}</span>
                  ) : (
                    variable.value
                  )}
                </dd>
              </div>
            );
          })}
        </dl>
      )}
      {server.risks.map((risk) => (
        <p key={risk} data-risk className="m-0 flex items-start gap-1.5 text-warn-text">
          <TriangleAlertIcon size={13} aria-hidden="true" className="mt-0.5 shrink-0" />
          {importWords(risk)}
        </p>
      ))}
      {server.argSecrets.length > 0 && (
        <p data-arg-secrets className="m-0 text-warn-text">
          {t("connect.argSecrets", { names: server.argSecrets.map(importWords).join(", ") })}
        </p>
      )}
    </div>
  );
}
