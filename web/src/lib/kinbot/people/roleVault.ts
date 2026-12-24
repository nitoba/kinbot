// The Vault of somebody whose role has it (`/api/organizations/<org>/vault`, server/role-vault.mts), in the shape the owner's page
// reads: the logins the bots in reach use and the ones they typed. Changes go through the Vault's own routes, about the organization in
// view, and the list is read again after each.
import { create } from "zustand";
import type { RoleVaultView } from "../../../../../shared/role-vault.mts";
import { apiRequest } from "../../api.ts";
import { orgInView, roleRequest, saidAs } from "./roleRequest.ts";

export const useRoleVault = create<{ org: string | null; view: RoleVaultView | null }>(() => ({
  org: null,
  view: null,
}));

export async function loadRoleVault() {
  const org = orgInView();
  const view = await roleRequest<RoleVaultView>("/vault");
  if (orgInView() === org) useRoleVault.setState({ org, view });
  return view.items;
}
export const forgetRoleVault = () => useRoleVault.setState({ org: null, view: null });

const send = async <T>(path: string, init: RequestInit): Promise<T> => {
  try {
    return await apiRequest<T>(path, { cache: "no-store", ...init });
  } catch (error) {
    throw saidAs(error);
  }
};
/** One item's own route; `body`: what is written. */
export const roleVaultItem = <T>(id: string, init: { method?: string; body?: unknown; query?: string } = {}) =>
  send<T>(`/api/vault/${encodeURIComponent(id)}${init.query ?? ""}`, {
    ...(init.method ? { method: init.method } : {}),
    ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
  });
export const createRoleLogin = (body: unknown) =>
  send<{ id: string }>(`/api/vault?org=${orgInView()}`, { method: "POST", body: JSON.stringify(body) });
/** The item as the list has it once saved: with whose it is and who uses it. */
export async function savedRoleLogin(id: string) {
  const item = (await loadRoleVault()).find((one) => one.id === id);
  if (!item) throw saidAs({ status: 404 });
  return item;
}
/** The bots in reach that use a login, all of them named. */
export async function setLoginBots(id: string, bots: readonly string[]) {
  const org = orgInView();
  const view = await roleRequest<RoleVaultView>(`/vault/${id}/bots`, { method: "PUT", body: JSON.stringify({ bots }) });
  if (orgInView() === org) useRoleVault.setState({ org, view });
  return view.items;
}
