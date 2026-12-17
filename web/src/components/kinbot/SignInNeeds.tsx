// One Needs you item for every sign-in (issue #72, board `20 · Phone sign-in · State sheet`, "Needs you · one item for every sign-in"):
// "3 apps need you to sign in", a row for each app with Sign in. It replaces one warning per chat, and clears on its own when the last app is
// signed in: a signed-in app's row folds away, and the card leaves with the last one.
import { t } from "../../lib/i18n";
import { KeyRoundIcon, LogInIcon, PlugIcon } from "../../icons";
import { useEffect, useRef, useState } from "react";
import { needKey, signInDetail, signInTitle, type SignInNeed } from "../../lib/kinbot/signInNeeds";
import { McpSignInHost } from "./McpSignInHost";
import { appName } from "./SignInSheet";
import { useSignInNeeds } from "./useSignInNeeds";

const FOLD_MS = 240;

/** The needs as they stand plus the ones that just left, kept `FOLD_MS` longer so a row can fold away before it goes. */
function useFolding(needs: SignInNeed[]) {
  const shown = useRef<SignInNeed[]>(needs);
  const [leaving, setLeaving] = useState<SignInNeed[]>([]);
  useEffect(() => {
    const now = new Set(needs.map((need) => needKey(need)));
    const gone = shown.current.filter((need) => !now.has(needKey(need)));
    shown.current = needs;
    if (!gone.length) return;
    setLeaving((current) => [
      ...current,
      ...gone.filter((need) => !current.some((entry) => needKey(entry) === needKey(need))),
    ]);
    const timer = setTimeout(
      () => setLeaving((current) => current.filter((entry) => !gone.some((need) => needKey(need) === needKey(entry)))),
      FOLD_MS,
    );
    return () => clearTimeout(timer);
  }, [needs]);
  const rows = [
    ...needs.map((need) => ({ need, leaving: false })),
    ...leaving
      .filter((entry) => !needs.some((need) => needKey(need) === needKey(entry)))
      .map((need) => ({ need, leaving: true })),
  ];
  return rows;
}

/** The card, or nothing when no app waits on a sign-in. */
export function SignInNeeds() {
  const needs = useSignInNeeds();
  const rows = useFolding(needs);
  const [signing, setSigning] = useState<SignInNeed | null>(null);
  // The sheet outlives the card: signing in the last app empties the card, and the sheet still shows it connected.
  const sheet = signing && (
    <McpSignInHost server={signing.server} environmentId={signing.environmentId} onClose={() => setSigning(null)} />
  );
  if (!rows.length) return sheet || null;
  const last = needs.length === 0;
  return (
    <section aria-label={t("needs.signins")} className="px-1 pt-2 pb-1">
      <div className="kin-si-needs" data-leaving={last ? "" : undefined} data-sign-in-needs={needs.length}>
        <div className="kin-si-needs-head">
          <KeyRoundIcon size={16} aria-hidden="true" />
          <h3 className="text-[14px] font-semibold">{signInTitle(Math.max(needs.length, 1))}</h3>
        </div>
        <ul>
          {rows.map(({ need, leaving }) => (
            <li
              key={needKey(need)}
              className="kin-si-row"
              data-leaving={leaving ? "" : undefined}
              data-sign-in-row={need.server}
            >
              <span className="kin-si-row-icon" aria-hidden="true">
                <PlugIcon size={15} />
              </span>
              <span className="min-w-0 flex-1">
                <span className="block truncate text-[14.5px] font-medium">{appName(need.server)}</span>
                <span className="block truncate text-[12.5px] text-muted">{signInDetail(need)}</span>
              </span>
              <button
                type="button"
                disabled={leaving}
                onClick={() => setSigning(need)}
                aria-label={t("needs.signInTo", { app: appName(need.server) })}
                className="inline-flex h-9 shrink-0 items-center gap-1.5 rich-go rounded-[10px] px-4 text-[13px] max-md:h-11"
              >
                <LogInIcon size={14} aria-hidden="true" /> {t("provider.signIn")}
              </button>
            </li>
          ))}
        </ul>
      </div>
      <p className="px-1 pt-2 text-[12.5px] text-muted">{t("needs.signInReplaces")}</p>
      {sheet}
    </section>
  );
}
