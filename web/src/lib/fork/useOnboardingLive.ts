// fork: what is true now for the onboarding (lib/fork/onboardingModel.ts's `Live`), read from the stores the app already has and
// never kept anywhere else: the T3 link (the connection and the offline flag the sidebar's footer reads), the providers' list
// (R3), whether the app is installed (R4) and the first bot. Notifications (R5) live in the step's own device read, so the step
// reports them (`setNotifying`).
import { useMemo, useState } from "react";
import { useApp } from "../../store";
import { useInstall } from "./install";
import { noLive, type Live, type T3Link } from "./onboardingModel";
import { useProviders } from "./providers";
import { canRun } from "./providersModel";

export function t3LinkOf(connection: "connecting" | "open" | "closed", offline: boolean): T3Link {
  if (connection === "open") return "open";
  return connection === "closed" && offline ? "down" : "connecting";
}

export function useOnboardingLive(botSlug: string | undefined) {
  const connection = useApp((state) => state.connection);
  const offline = useApp((state) => state.offline);
  const list = useProviders((state) => state.list);
  const { kind } = useInstall();
  const bot = useApp((state) => (botSlug ? state.bots[botSlug] : undefined));
  const [notifying, setNotifying] = useState(false);
  const live: Live = useMemo(
    () => ({
      ...noLive,
      t3: t3LinkOf(connection, offline),
      providersKnown: list !== null,
      connected: (list ?? []).filter(canRun).map((provider) => provider.name),
      installed: kind === "installed",
      notifying,
      botName: bot?.name ?? null,
    }),
    [connection, offline, list, kind, notifying, bot?.name],
  );
  return { live, setNotifying };
}
