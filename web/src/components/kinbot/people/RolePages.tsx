// The pages a role opens in a person's app (docs/internals.md, "The pages a role opens"): the owner's page of the same name, drawn
// over what the role reaches. What isn't reached is a number and never a name.
import { useNow } from "../useNeedsYou";
import { CalendarClockIcon } from "../../../icons";
import { t } from "../../../lib/i18n";
import { loadRoleRoutines, useRoleRoutines } from "../../../lib/kinbot/people/roleRoutines";
import { useMembership } from "../../../lib/kinbot/people/personStore";
import { openHome } from "../../../store";
import { Pill } from "../../ui";
import { Empty } from "../finish";
import { PageBar } from "../PageBar";
import { RoutinesScreen } from "../Routines";

/** A right was taken away while its page was open: said in its place, and nothing of the page is left. */
export function RightGone({ onHome = openHome }: { onHome?: () => void }) {
  const membership = useMembership();
  return (
    <section className="grid min-w-0 flex-1 place-items-center bg-chat px-6" role="alert" data-testid="right-gone">
      <Empty
        mood="surprised"
        title={t("rolePage.gone.title")}
        action={<Pill onClick={onHome}>{t("rolePage.gone.home")}</Pill>}
      >
        {t("rolePage.gone.text", { org: membership?.name ?? "" })}
      </Empty>
    </section>
  );
}

/** The gateway didn't answer: nothing to show yet, and a way to ask again. */
export function PageFailed({ onRetry }: { onRetry: () => void }) {
  return (
    <div className="grid min-h-0 flex-1 place-items-center px-6" role="alert">
      <Empty
        mood="surprised"
        title={t("rolePage.loadFailed.title")}
        action={<Pill onClick={onRetry}>{t("rolePage.tryAgain")}</Pill>}
      >
        {t("rolePage.loadFailed.text")}
      </Empty>
    </div>
  );
}

export function RoleRoutinesPage({ narrow, onBack }: { narrow: boolean; onBack: () => void }) {
  const now = useNow();
  const data = useRoleRoutines(now);
  if (data.failed && !data.loaded)
    return (
      <div className="routines-page flex min-h-0 min-w-0 flex-1 flex-col">
        <PageBar
          icon={CalendarClockIcon}
          title={t("routines.title")}
          narrow={narrow}
          back={t("routines.back")}
          onBack={onBack}
        />
        <PageFailed onRetry={() => void loadRoleRoutines()} />
      </div>
    );
  return <RoutinesScreen narrow={narrow} onBack={onBack} {...data} now={now} unlinked={0} />;
}
