// (#67, #168) The calls behind Details › Access (`GET /api/bots/:slug/access`, server/access-view-routes.mts).
import { apiRequest } from "../api";
import type { AccessAnswer } from "./accessView";

export const getAccessView = (slug: string) =>
  apiRequest<AccessAnswer>(`/api/bots/${encodeURIComponent(slug)}/access`, { cache: "no-store" });

/** Lets the bot use Podman and Docker, or hides them again. `allowed` only after the person confirmed it. */
export const setContainerAccess = (slug: string, allowed: boolean) =>
  apiRequest<{ allowed: boolean }>(`/api/bots/${encodeURIComponent(slug)}/containers`, {
    method: "PUT",
    body: JSON.stringify(allowed ? { allowed, confirmed: true } : { allowed }),
  });
