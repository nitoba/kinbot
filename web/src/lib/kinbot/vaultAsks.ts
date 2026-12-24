// Which Vault logins ask before each use (server/vault-asks.mts).
import type { VaultAsksAnswer } from "../../../../shared/vault-asks.mts";
import { apiRequest } from "../api";
import { inPersonMode } from "./people/mode";
import { orgInView } from "./people/roleRequest";

/** Somebody whose role has the Vault asks about the organization in view: the gatekeeper lets them in for no other. */
export const getVaultAsks = () =>
  apiRequest<VaultAsksAnswer>(inPersonMode() ? `/api/vault-asks?org=${orgInView()}` : "/api/vault-asks", {
    cache: "no-store",
  });
export const setVaultAsk = (id: string, ask: boolean) =>
  apiRequest<{ ask: boolean }>(`/api/vault/${encodeURIComponent(id)}/ask`, {
    method: "PUT",
    body: JSON.stringify({ ask }),
  });
export const resetVaultAsks = () =>
  apiRequest<{ ok: boolean }>("/api/vault-asks/reset", { method: "POST", body: "{}" });
