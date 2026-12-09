// fork (#67): "Show" on a masked secret. `POST /api/secrets/reveal` (server/fork-secret-routes.mts) gives the value of one mark to the
// owner; the page holds it for REVEAL_MS and then forgets it. Nothing here keeps a value anywhere but in the one component showing it.
import { apiRequest } from "../api";

export { REVEAL_MS, splitSecretMarks, secretMarkPattern } from "../../../../shared/fork-secret-mark.mts";

export type Revealed = { value: string; ttlMs: number };

/** The value behind a mark, for the time it says (`ttlMs`). Rejects with the gateway's sentence when it can't be shown. */
export const revealSecret = (id: string) =>
  apiRequest<Revealed>("/api/secrets/reveal", { method: "POST", body: JSON.stringify({ id }), cache: "no-store" });

/** The state of one mark: hidden, asking, showing the value, or told it can't. */
export type RevealState =
  { kind: "hidden" } | { kind: "asking" } | { kind: "shown"; value: string } | { kind: "failed"; message: string };
