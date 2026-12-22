// A bot's Apps and tools page: the levels, read and written (server/tool-access.mts).
import type { AppLevel, ToolAccessView, ToolLevel } from "../../../../shared/tool-access.mts";
import { apiRequest } from "../api";
import { withOrganization } from "./orgRequest";

const at = (slug: string) => `/api/bots/${encodeURIComponent(slug)}/tool-access`;

export const getToolAccess = (slug: string, signal?: AbortSignal) =>
  apiRequest<ToolAccessView>(at(slug), { cache: "no-store", signal });

const namesIn = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((name) => typeof name === "string") : [];
/**
 * What connecting this app (by any of these names) means for the bots there are: `bots` are limited by it, and Executor's programs go
 * off for them; `free` get it with no limit, as it is the first app there.
 */
export const connectingMeans = (app: readonly string[], signal?: AbortSignal) =>
  apiRequest<{ bots?: unknown; free?: unknown }>(
    `/api/executor/programs?${app.map((id) => `app=${encodeURIComponent(id)}`).join("&")}`,
    {
      cache: "no-store",
      signal,
      headers: withOrganization(),
    },
  ).then(({ bots, free }) => ({ bots: namesIn(bots), free: namesIn(free) }));

/** The first app of an Executor with none is to start limited for the bots there are. */
export const limitFirstApp = () =>
  apiRequest<{ ok: boolean }>("/api/executor/programs", { method: "POST", body: "{}", headers: withOrganization() });

export const setAppLevel = (slug: string, app: string, level: AppLevel | null) =>
  apiRequest<ToolAccessView>(at(slug), { method: "PUT", body: JSON.stringify({ app, level }) });

export const setToolLevel = (slug: string, app: string, tool: string, level: ToolLevel) =>
  apiRequest<ToolAccessView>(at(slug), { method: "PUT", body: JSON.stringify({ app, tool, level }) });

/** "No limits", on or off. On is the server owner's alone; the gateway refuses it for anyone else. */
export const setNoLimits = (slug: string, on: boolean) =>
  apiRequest<ToolAccessView>(at(slug), { method: "PUT", body: JSON.stringify({ noLimits: on }) });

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
