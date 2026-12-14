// (#306) What an organization connects: its AI accounts, Executor and MCP servers (server/organization-connections.mts).
// Read from the gateway for the organization a page shows, and changed only by the owner in Settings › Organization.
import { useEffect } from "react";
import { create } from "zustand";
import { useOrganizations } from "./organizations.ts";

export type ChoiceKind = "own" | "shared" | "everything" | "none";
/** `ids`: what its bots may use; `available`: what it could take (no other organization has it). */
export type ChoiceView = { kind: ChoiceKind; ids: string[]; available: string[] };
export type OrgConnectionsView = {
  ai: ChoiceView;
  mcp: ChoiceView;
  executor: { kind: ChoiceKind; configured: boolean };
  first: boolean;
};
type ListChoice = { ids: string[] } | { shared: true } | null;
export type ConnectionsPatch = { ai?: ListChoice; mcp?: ListChoice; executorShared?: boolean };

export const useOrgConnections = create<{ byOrg: Record<string, OrgConnectionsView> }>(() => ({ byOrg: {} }));

async function call(id: string, init: RequestInit = {}): Promise<OrgConnectionsView> {
  const response = await fetch(`/api/organizations/${id}/connections`, {
    cache: "no-store",
    ...init,
    headers: init.body ? { "content-type": "application/json" } : undefined,
  });
  const body = await response.json().catch(() => ({}));
  if (!response.ok)
    throw Object.assign(new Error(body.error ?? `HTTP ${response.status}`), { status: response.status });
  const view = parseView(body);
  if (!view) throw new Error("bad answer");
  useOrgConnections.setState((s) => ({ byOrg: { ...s.byOrg, [id]: view } }));
  return view;
}

const KINDS: readonly ChoiceKind[] = ["own", "shared", "everything", "none"];
const strings = (value: unknown) =>
  Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];
const choice = (value: unknown): ChoiceView | null => {
  const raw = value as Partial<ChoiceView> | null;
  return raw && KINDS.includes(raw.kind as ChoiceKind)
    ? { kind: raw.kind as ChoiceKind, ids: strings(raw.ids), available: strings(raw.available) }
    : null;
};
/** The gateway's answer, or null for one from a gateway that doesn't know organizations' connections. */
function parseView(body: unknown): OrgConnectionsView | null {
  const raw = (body ?? {}) as Record<string, unknown>;
  const ai = choice(raw.ai);
  const mcp = choice(raw.mcp);
  const executor = raw.executor as { kind?: unknown; configured?: unknown } | undefined;
  if (!ai || !mcp || !executor || !KINDS.includes(executor.kind as ChoiceKind)) return null;
  return {
    ai,
    mcp,
    executor: { kind: executor.kind as ChoiceKind, configured: executor.configured === true },
    first: raw.first === true,
  };
}

export const readConnections = (id: string) => call(id).catch(() => null);
export const saveConnections = (id: string, patch: ConnectionsPatch) =>
  call(id, { method: "PUT", body: JSON.stringify(patch) });

/** An organization's connections, read when it opens and every time the organizations are read again. Null until then. */
export function useConnectionsOf(id: string | null | undefined): OrgConnectionsView | null {
  const list = useOrganizations((s) => s.list);
  useEffect(() => {
    // Read again each time the organizations are (an event, a switch): what another tab changed shows here too.
    if (id && list) void readConnections(id);
  }, [id, list]);
  return useOrgConnections((s) => (id ? (s.byOrg[id] ?? null) : null));
}
