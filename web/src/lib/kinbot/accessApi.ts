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

/** (#306) The Vault items the bot may see and use: every item, or a list of ids. */
export type VaultGrant = "all" | string[];
export const getVaultAccess = (slug: string) =>
  apiRequest<{ items: VaultGrant; later?: true }>(`/api/bots/${encodeURIComponent(slug)}/vault`, { cache: "no-store" });
/**
 * `shown`: the items the dialog listed; one the bot may use that it didn't list (saved while it was open) stays. `later`: the list takes in
 * the items saved later.
 */
export const setVaultAccess = (slug: string, items: VaultGrant, shown?: readonly string[], later = false) =>
  apiRequest<{ items: VaultGrant }>(`/api/bots/${encodeURIComponent(slug)}/vault`, {
    method: "PUT",
    body: JSON.stringify({ items, ...(shown ? { shown } : {}), ...(later ? { later } : {}) }),
  });
