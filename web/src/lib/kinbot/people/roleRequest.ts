// Asking the routes of the pages a role opens (`/api/organizations/<org>/…`, server/role-route-classes.mts), always about the
// organization in view. "Not found" for the page itself means the role no longer has it: the session is read again, which is what
// says so on the screen (PersonShell).
import type { MessageKey } from "../../../../../shared/i18n/index.mts";
import { apiRequest } from "../../api.ts";
import { t } from "../../i18n.ts";
import { EN_ROLE_PAGES } from "../../../../../shared/i18n/en/role-pages.mts";
import { currentMembership } from "./personStore.ts";

export class RoleRequestError extends Error {
  readonly status: number;
  readonly code: string | null;
  constructor(message: string, status: number, code: string | null) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

let reread: () => unknown = () => {};
/** What reads the session again (store/personSlice.ts); given once by the page's start. */
export const onRoleLost = (work: () => unknown) => void (reread = work);

export const orgInView = () => currentMembership()?.orgId ?? null;

/** A refusal in the reader's words, by the code the gateway gave it. */
const wordsOf = (code: string | null) =>
  t(
    (code && `rolePage.error.${code}` in EN_ROLE_PAGES
      ? `rolePage.error.${code}`
      : "rolePage.error.other") as MessageKey,
  );

/** One request about the organization in view; `path` starts with a slash. */
export async function roleRequest<T>(path: string, init: RequestInit = {}): Promise<T> {
  const org = orgInView();
  if (!org) throw new RoleRequestError(wordsOf("not-found"), 404, "not-found");
  try {
    return await apiRequest<T>(`/api/organizations/${org}${path}`, { cache: "no-store", ...init });
  } catch (error) {
    const { status = 0, code = null } = error as { status?: number; code?: string | null };
    if (status === 404 || status === 403) void reread();
    const why = code ?? (status === 404 ? "not-found" : null);
    throw new RoleRequestError(wordsOf(why), status, why);
  }
}
