import { useEffect, useState } from "react";
import { accountApi } from "../../../lib/kinbot/account/accountApi";

export type Verdict = "checking" | "valid" | "bad" | "unreachable";

/** Whether the link the address carried still works. A link that can't be checked yet is not a bad link. */
export function useLinkVerdict(kind: "setup" | "password", token: string | null): Verdict {
  const key = token ? `${kind}:${token}` : null;
  const [answer, setAnswer] = useState<{ key: string; verdict: Verdict } | null>(null);
  useEffect(() => {
    if (!token || !key) return;
    let stopped = false;
    let retry: number | undefined;
    const ask = () =>
      accountApi.link(kind, token).then(
        ({ valid }) => !stopped && setAnswer({ key, verdict: valid ? "valid" : "bad" }),
        () => {
          if (stopped) return;
          setAnswer({ key, verdict: "unreachable" });
          retry = window.setTimeout(ask, 4000);
        },
      );
    void ask();
    return () => {
      stopped = true;
      window.clearTimeout(retry);
    };
  }, [kind, token, key]);
  return answer && answer.key === key ? answer.verdict : "checking";
}
