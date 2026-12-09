// fork (#67): Settings › Permissions › "When it turns on by default": the five criteria of docs/design/ISOLATION-DEFAULT.md with their live
// state on this computer (`GET /api/isolation/criteria`). The conditions and the count are the gateway's (`shared/fork-isolation-default.mts`).
import type { CriteriaAnswer } from "../../../../shared/fork-isolation-default.mts";
import { apiRequest } from "../api";

export type { Criterion, CriteriaAnswer } from "../../../../shared/fork-isolation-default.mts";

export const getIsolationCriteria = () => apiRequest<CriteriaAnswer>("/api/isolation/criteria", { cache: "no-store" });
