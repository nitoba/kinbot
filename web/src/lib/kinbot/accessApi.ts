// (#67) The call behind Details › Access (`GET /api/bots/:slug/access`, server/access-view-routes.mts).
import { apiRequest } from "../api";
import type { AccessAnswer } from "./accessView";

export const getAccessView = (slug: string) =>
  apiRequest<AccessAnswer>(`/api/bots/${encodeURIComponent(slug)}/access`, { cache: "no-store" });
