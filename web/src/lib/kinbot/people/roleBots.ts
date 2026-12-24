// The bots somebody's role manages (`/api/organizations/<org>/bots`, server/role-bots.mts), put where the owner's components read a
// bot, and changed by the same routes the owner's page uses (`/api/bots/<slug>`…), which the gatekeeper holds to these bots.
import { useEffect } from "react";
import { create } from "zustand";
import type { ManagedBot, RoleBotsView } from "../../../../../shared/role-bots.mts";
import { useApp } from "../../../store";
import { apiRequest } from "../../api.ts";
import type { Bot } from "../../types.ts";
import { botOfRole } from "./roleRoutines.ts";
import { useMembership } from "./personStore.ts";
import { orgInView, roleRequest, saidAs } from "./roleRequest.ts";

type Store = { org: string | null; view: RoleBotsView | null; failed: boolean };
export const useRoleBots = create<Store>(() => ({ org: null, view: null, failed: false }));

const botOf = (one: ManagedBot): Bot => ({
  ...botOfRole(one),
  label: one.label,
  accessLevel: one.accessLevel,
  primary: one.primary,
});

/** Reads them again. The bots of another organization never stay where the components read them. */
export async function loadRoleBots(): Promise<void> {
  const org = orgInView();
  try {
    const view = await roleRequest<RoleBotsView>("/bots");
    if (orgInView() !== org) return;
    useRoleBots.setState({ org, view, failed: false });
    useApp.setState({ bots: Object.fromEntries(view.bots.map((one) => [one.slug, botOf(one)])) });
  } catch {
    if (orgInView() !== org) return;
    useRoleBots.setState((was) => ({ ...was, failed: true }));
  }
}
/** A bot's own route, answered for somebody who manages it; the list is read again after. */
export async function changeRoleBot(slug: string, init: { method: "PUT" | "DELETE"; body?: unknown }) {
  try {
    await apiRequest(`/api/bots/${encodeURIComponent(slug)}`, {
      method: init.method,
      ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
    });
  } catch (error) {
    throw saidAs(error);
  } finally {
    await loadRoleBots();
  }
}

/** The page's data: read when it opens and when the window is looked at again; nothing of it stays behind. */
export function useRoleBotsPage() {
  const { org, view, failed } = useRoleBots();
  const here = orgInView();
  // A change of the role is a change of the list.
  const permissions = JSON.stringify(useMembership()?.permissions);
  useEffect(() => {
    if (here && permissions) void loadRoleBots();
  }, [here, permissions]);
  useEffect(() => {
    const refresh = () => document.visibilityState === "visible" && void loadRoleBots();
    document.addEventListener("visibilitychange", refresh);
    return () => {
      document.removeEventListener("visibilitychange", refresh);
      useApp.setState({ bots: {} });
      useRoleBots.setState({ org: null, view: null, failed: false });
    };
  }, []);
  return { view: org === here ? view : null, failed };
}
