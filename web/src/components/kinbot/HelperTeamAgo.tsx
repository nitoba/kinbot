// "38 s ago": the time since the team started, kept apart so only this text re-renders as it ticks.
import { useState } from "react";
import { t } from "../../lib/i18n";
import { useClock } from "../../lib/kinbot/helperClock";
import { coarse } from "../../lib/kinbot/helpers";
import { elapsed } from "../../lib/kinbot/workLog";

export function TeamAgo({ since, live }: { since: number; live: boolean }) {
  const now = useClock(live, 1000);
  const [mountedAt] = useState(() => Date.now()); // a team that is over reads the time once
  return <>{t("team.sub.ago", { time: elapsed(coarse(Math.max(0, (live ? now : mountedAt) - since))) })}</>;
}
