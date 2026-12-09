// fork (#67): the call behind Details › Access (`GET /api/bots/:slug/access`, server/fork-access-view-routes.mts).
import { apiRequest } from "../api";
import type { AccessAnswer } from "./accessView";

export const getAccessView = (slug: string) =>
  apiRequest<AccessAnswer>(`/api/bots/${encodeURIComponent(slug)}/access`, { cache: "no-store" });
