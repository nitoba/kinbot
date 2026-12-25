import { useState } from "react";
import { offerError } from "../../lib/kinbot/skillOffers";

/** One press at a time on an offer's card, and in words why it didn't go through. */
export function useAnswer() {
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const run = (name: string, work: () => Promise<unknown>) => {
    if (busy) return;
    setBusy(name);
    setError(null);
    work()
      .catch((cause: unknown) => setError(offerError(cause)))
      .finally(() => setBusy(null));
  };
  return { busy, error, run };
}
