// The one pending and error state "Continue anyway" and "Dismiss" share (issue #56). A click says it is working, a
// refusal (T3 away, another origin) says why next to the button and leaves it ready to press again; nothing fails silently.
import { useCallback, useState } from "react";
import { t } from "../../lib/i18n.ts";

export function useBudgetAction() {
  const [state, setState] = useState({ pending: false, error: "" });
  const run = useCallback(async (action: () => Promise<unknown>) => {
    setState({ pending: true, error: "" });
    try {
      await action();
      setState({ pending: false, error: "" });
    } catch (cause) {
      const message = cause instanceof Error && cause.message ? cause.message : t("words.doFailedRetry");
      setState({ pending: false, error: message });
    }
  }, []);
  return { ...state, run };
}
