// Asks the gateway, once the person has typed a whole address, whether that MCP server wants an OAuth sign-in (issue #82, part 2).
// The answer is derived from what came back for this very address, so a half-typed or changed address is "checking" without any state
// being set in an effect: a result for another address is never shown.
import { useEffect, useState } from "react";
import { probeApi, probeTarget, type ProbeResult } from "../../lib/kinbot/connectorsAdd";
import { t } from "../../lib/i18n.ts";

export type ProbeView = { kind: "idle" } | { kind: "checking" } | { kind: "result"; probe: ProbeResult };

export function useProbe(address: string, delayMs = 500): { view: ProbeView; again: () => void } {
  const target = probeTarget(address);
  const [attempt, setAttempt] = useState(0);
  const [found, setFound] = useState<{ key: string; probe: ProbeResult } | null>(null);
  const key = target ? `${attempt}|${target}` : "";
  useEffect(() => {
    if (!key) return;
    const request = new AbortController();
    const timer = setTimeout(() => {
      probeApi.run(key.slice(key.indexOf("|") + 1), request.signal).then(
        (probe) => setFound({ key, probe }),
        () => {
          if (!request.signal.aborted)
            setFound({ key, probe: { status: "unreachable", reason: t("spendLib.probeFailed") } });
        },
      );
    }, delayMs);
    return () => {
      clearTimeout(timer);
      request.abort();
    };
  }, [key, delayMs]);
  const view: ProbeView = !key
    ? { kind: "idle" }
    : found?.key === key
      ? { kind: "result", probe: found.probe }
      : { kind: "checking" };
  return { view, again: () => setAttempt(attempt + 1) };
}
