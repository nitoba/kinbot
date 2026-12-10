// What is true now for the onboarding (lib/kinbot/onboardingModel.ts's `Live`), read from the stores the app already has and
// never kept anywhere else: the T3 link (the connection and the offline flag the sidebar's footer reads), the providers' list
// (R3), whether the app is installed (R4) and the first bot. Notifications (R5) live in the step's own device read, so the step
// reports them (`setNotifying`).
import { useEffect, useMemo, useState } from "react";
import { useApp } from "../../store";
import { importable, importApi } from "./connectorsAdd";
import { useInstall } from "./install";
import { noLive, type Live, type T3Link } from "./onboardingModel";
import { useProviders } from "./providers";
import { canRun } from "./providersModel";

export function t3LinkOf(connection: "connecting" | "open" | "closed", offline: boolean): T3Link {
  if (connection === "open") return "open";
  return connection === "closed" && offline ? "down" : "connecting";
}

/** How long the search of the other apps may keep the guide waiting. */
export const TOOLS_WAIT_MS = 1_500;

/**
 * One look at what other apps on this computer could bring. Only the guide asks (`on`): Home's card doesn't need it. The first
 * answer stands: a search that fails or takes too long found nothing, so the number of steps never changes under the person.
 */
function useToolsFound(on: boolean) {
  const [found, setFound] = useState<number | null>(null);
  useEffect(() => {
    if (!on) return;
    const request = new AbortController();
    let open = true;
    const settle = (count: number) => {
      if (!open) return;
      open = false;
      clearTimeout(late);
      setFound(count);
    };
    const late = setTimeout(() => settle(0), TOOLS_WAIT_MS);
    importApi.sources(request.signal).then(
      ({ sources, unavailable }) =>
        settle(unavailable ? 0 : sources.reduce((sum, source) => sum + importable(source).length, 0)),
      () => settle(0),
    );
    return () => {
      open = false;
      clearTimeout(late);
      request.abort();
    };
  }, [on]);
  return found;
}

export function useOnboardingLive(botSlug: string | undefined, { tools = false }: { tools?: boolean } = {}) {
  const toolsFound = useToolsFound(tools);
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
      toolsFound,
    }),
    [connection, offline, list, kind, notifying, bot?.name, toolsFound],
  );
  return { live, setNotifying };
}
