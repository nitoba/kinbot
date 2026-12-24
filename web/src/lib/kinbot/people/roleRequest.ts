// Asking the routes of the pages a role opens (`/api/organizations/<org>/…`, server/role-route-classes.mts), always about the
// organization in view. "Not found" for the page itself means the role no longer has it: the session is read again, which is what
// says so on the screen (PersonShell).
import type { MessageKey } from "../../../../../shared/i18n/index.mts";
import { apiRequest } from "../../api.ts";
import { t } from "../../i18n.ts";
import { EN_ROLE_PAGES } from "../../../../../shared/i18n/en/role-pages.mts";
import { SERVER_OWNER_ONLY } from "./serverOwnerOnly.ts";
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
/** Reads the session again: what a person is in, and what their role allows, come from it. */
export const rereadSession = () => reread();

export const orgInView = () => currentMembership()?.orgId ?? null;

/** A refusal in the reader's words, by the code the gateway gave it. */
const wordsOf = (code: string | null) =>
  t(
    (code && `rolePage.error.${code}` in EN_ROLE_PAGES
      ? `rolePage.error.${code}`
      : "rolePage.error.other") as MessageKey,
  );

/** What went wrong, in the reader's words; the session is read again when what they asked for isn't theirs any more. */
export function saidAs(error: unknown): RoleRequestError {
  const { status = 0, code = null } = (error ?? {}) as { status?: number; code?: string | null };
  // "Only the server's owner" (403) is no lost right: the control says it before it is asked.
  if (status === 404 || (status === 403 && code !== SERVER_OWNER_ONLY)) void reread();
  const why = code ?? (status === 404 ? "not-found" : null);
  return new RoleRequestError(why === SERVER_OWNER_ONLY ? t("people.serverOwnerOnly") : wordsOf(why), status, why);
}

/** One request about the organization in view; `path` starts with a slash. */
export async function roleRequest<T>(path: string, init: RequestInit = {}): Promise<T> {
  const org = orgInView();
  if (!org) throw new RoleRequestError(wordsOf("not-found"), 404, "not-found");
  try {
    return await apiRequest<T>(`/api/organizations/${org}${path}`, { cache: "no-store", ...init });
  } catch (error) {
    throw saidAs(error);
  }
}
