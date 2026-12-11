// The calls behind the "Isolate bots from Kinbot's secrets" switch (`GET` and `PUT /api/isolation`).
import { apiRequest } from "../api";
import type { IsolationStatus } from "./isolation";

export const getIsolation = () => apiRequest<IsolationStatus>("/api/isolation");

/** Turns it on or off; `keys`, the access keys the owner was shown and keeps. A failure rejects with the gateway's sentence; the page then asks again for the saved state. */
export const setIsolation = (enabled: boolean, keys?: string[]) =>
  apiRequest<IsolationStatus>("/api/isolation", { method: "PUT", body: JSON.stringify({ enabled, keys }) });
