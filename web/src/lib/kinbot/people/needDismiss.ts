// The one request a person's dismissal of a failure makes: their own file on the gateway (`POST /api/needs/dismissed`, the same
// route the server owner's page uses, answered for the signed-in person alone). A failure is for one run: `at` is when it failed.
import { apiRequest } from "../../api";
import type { NeedView } from "../../../../../shared/room-people.mts";

/**
 * Sends the dismissal. False when the gateway didn't take it (the failure stays in Needs you). `leaving`: the tab is closing, so
 * the request is `keepalive` and outlives the page.
 */
export async function commitDismissal(need: Pick<NeedView, "id" | "at">, leaving = false): Promise<boolean> {
  if (!need.at) return false;
  try {
    await apiRequest("/api/needs/dismissed", {
      method: "POST",
      body: JSON.stringify({ id: need.id, at: need.at }),
      ...(leaving ? { keepalive: true } : {}),
    });
    return true;
  } catch {
    return false;
  }
}
