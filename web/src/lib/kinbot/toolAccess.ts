// A bot's Apps and tools page: the levels, read and written (server/tool-access.mts).
import type { AppLevel, ToolAccessView, ToolLevel } from "../../../../shared/tool-access.mts";
import { apiRequest } from "../api";
import { withOrganization } from "./orgRequest";

const at = (slug: string) => `/api/bots/${encodeURIComponent(slug)}/tool-access`;

export const getToolAccess = (slug: string, signal?: AbortSignal) =>
  apiRequest<ToolAccessView>(at(slug), { cache: "no-store", signal });

/** The bots that connecting this app (by any of these names) would limit: Executor's programs go off for them. */
export const botsAnAppLimits = (app: readonly string[], signal?: AbortSignal) =>
  apiRequest<{ bots: string[] }>(
    `/api/executor/programs?${app.map((id) => `app=${encodeURIComponent(id)}`).join("&")}`,
    {
      cache: "no-store",
      signal,
      headers: withOrganization(),
    },
  ).then(({ bots }) => (Array.isArray(bots) ? bots.filter((name) => typeof name === "string") : []));

export const setAppLevel = (slug: string, app: string, level: AppLevel | null) =>
  apiRequest<ToolAccessView>(at(slug), { method: "PUT", body: JSON.stringify({ app, level }) });

export const setToolLevel = (slug: string, app: string, tool: string, level: ToolLevel) =>
  apiRequest<ToolAccessView>(at(slug), { method: "PUT", body: JSON.stringify({ app, tool, level }) });

export const removeAlways = (slug: string, id: string) =>
  apiRequest<ToolAccessView>(`${at(slug)}/always/${encodeURIComponent(id)}`, { method: "DELETE" });

export const resetToolAccess = () =>
  apiRequest<{ ok: boolean }>("/api/tool-access/reset", { method: "POST", body: "{}" });

/** Told of `tool-access` events: a level changed here or on another device. */
const listeners = new Set<(slug: string | null) => void>();
export const onToolAccessChange = (listen: (slug: string | null) => void) => {
  listeners.add(listen);
  return () => void listeners.delete(listen);
};
export const receiveToolAccess = (data?: { slug?: string }) => {
  for (const listen of listeners) listen(data?.slug ?? null);
};
