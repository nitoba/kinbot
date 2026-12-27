// The people's routes, as the page asks for them (organizations stage 2). What each takes and answers is in docs/internals.md,
// "People, roles and invites", and the types in shared/people.mts. A refusal is `{ error, code }`: it becomes a `PeopleApiError`
// whose `code` is what the page has words for (`people.error.<code>`). A request that never got an answer is `network`, and an
// answer that is not the gateway's own JSON is `unknown`: neither is ever shown as a refusal of the person.
import type { LogPage } from "../../../../../shared/action-log.mts";
import type { LimitInput, OrgUsageView, OwnUsageView } from "../../../../../shared/org-spend.mts";
import {
  INVITE_HEADER,
  type InviteInfo,
  type InviteReach,
  type InviteRole,
  type InviteView,
  type PeopleErrorCode,
  type PersonView,
  type Role,
  type RoleInput,
  type RoleView,
  type RolesView,
} from "../../../../../shared/people.mts";
import { t } from "../../i18n.ts";

export type PeopleFailure = PeopleErrorCode | "network" | "unknown" | "server-owner-only";

export class PeopleApiError extends Error {
  readonly code: PeopleFailure;
  readonly status: number;
  readonly retryAfterMs: number;
  /** What else the refusal said (who saved a role first, how many have the one being deleted). */
  readonly detail: Readonly<Record<string, unknown>>;
  constructor(
    code: PeopleFailure,
    status: number,
    retryAfterMs = 0,
    message?: string,
    detail: Readonly<Record<string, unknown>> = {},
  ) {
    super(message ?? code);
    this.name = "PeopleApiError";
    this.code = code;
    this.status = status;
    this.retryAfterMs = retryAfterMs;
    this.detail = detail;
  }
}

const KNOWN: ReadonlySet<string> = new Set<PeopleFailure>([
  "forbidden",
  "not-found",
  "last-owner",
  "protected",
  "self",
  "bad-role",
  "bad-rooms",
  "bad-validity",
  "bad-uses",
  "invite-not-found",
  "invite-expired",
  "invite-used-up",
  "invite-cancelled",
  "already-member",
  "signed-in-as-someone-else",
  "sign-in-first",
  "email-taken",
  "name",
  "name-reserved",
  "email",
  "password",
  "password-mismatch",
  "wrong",
  "wait",
  "bad-link",
  "signed-out",
  "unavailable",
  "needs-account",
  "insecure",
  "unlisted-address",
  "bad-limit",
  "role-name",
  "role-taken",
  "role-color",
  "bad-permissions",
  "never-grantable",
  "above-role",
  "built-in",
  "role-changed",
  "role-in-use",
  "room-folder",
  "invite-closed",
  "bad-replacement",
  "too-many-roles",
  "server-owner-only",
]);

async function call<T>(
  path: string,
  method = "GET",
  body?: unknown,
  headers: Record<string, string> = {},
  signal?: AbortSignal,
): Promise<T> {
  let response: Response;
  try {
    response = await fetch(path, {
      method,
      credentials: "same-origin",
      cache: "no-store",
      signal,
      headers: { ...(body === undefined ? {} : { "content-type": "application/json" }), ...headers },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  } catch {
    throw new PeopleApiError("network", 0);
  }
  const json: unknown = await response.json().catch(() => null);
  const record = json && typeof json === "object" ? (json as Record<string, unknown>) : null;
  if (response.ok) {
    if (!record) throw new PeopleApiError("unknown", response.status);
    return record as T;
  }
  const code = typeof record?.code === "string" && KNOWN.has(record.code) ? (record.code as PeopleFailure) : null;
  throw new PeopleApiError(
    code ?? "unknown",
    response.status,
    typeof record?.retryAfterMs === "number" ? record.retryAfterMs : 0,
    typeof record?.error === "string" ? record.error : undefined,
    record ?? {},
  );
}

const org = (id: string) => `/api/organizations/${encodeURIComponent(id)}`;

/** A built-in role goes by `role`, a custom one by `roleId`. */
export type InviteInput = { role?: InviteRole; roleId?: string; rooms: string[]; validityMs: number; uses: number };
export type MadeInvite = { invite: InviteView; link: string };
/** What accepting an invite answers once the browser is signed in. */
export type Accepted = { signedIn: boolean; organization: string; role: Role; rooms: string[]; created: boolean };
export type DeletedRole = { moved: number; invites: number };
export type NewAccountInput = { secret: string; name: string; email: string; password: string; password2: string };

export const peopleApi = {
  /** Settings › Team usage: the organization's month (admins and the owner). `month` is `YYYY-MM`; none is the current one. */
  usage: (orgId: string, month: string | null, signal?: AbortSignal) =>
    call<OrgUsageView>(
      `${org(orgId)}/usage${month ? `?month=${encodeURIComponent(month)}` : ""}`,
      "GET",
      undefined,
      {},
      signal,
    ),
  setLimit: (orgId: string, input: LimitInput) => call<OrgUsageView>(`${org(orgId)}/usage/limits`, "PUT", input),
  /** Settings › Log (stage 4): the organization's action log; `query` is `logQuery`'s. */
  log: (orgId: string, query: string, signal?: AbortSignal) =>
    call<LogPage>(`${org(orgId)}/log${query}`, "GET", undefined, {}, signal),
  /** A person's own use in each organization they are in. */
  ownUsage: (signal?: AbortSignal) => call<OwnUsageView>("/api/account/usage", "GET", undefined, {}, signal),
  people: (orgId: string, signal?: AbortSignal) =>
    call<{ people: PersonView[] }>(`${org(orgId)}/people`, "GET", undefined, {}, signal).then((body) =>
      Array.isArray(body.people) ? body.people : [],
    ),
  /** The organization's roles (stage 4), with the rooms and bots a scope may name. */
  roles: (orgId: string, signal?: AbortSignal) => call<RolesView>(`${org(orgId)}/roles`, "GET", undefined, {}, signal),
  createRole: (orgId: string, input: RoleInput) =>
    call<{ role: RoleView }>(`${org(orgId)}/roles`, "POST", input).then((body) => body.role),
  updateRole: (orgId: string, roleId: string, input: Partial<RoleInput> & { version: number }) =>
    call<{ role: RoleView }>(`${org(orgId)}/roles/${encodeURIComponent(roleId)}`, "PATCH", input).then(
      (body) => body.role,
    ),
  deleteRole: (orgId: string, roleId: string, replacement?: string) =>
    call<DeletedRole>(
      `${org(orgId)}/roles/${encodeURIComponent(roleId)}`,
      "DELETE",
      replacement === undefined ? {} : { replacement },
    ),
  changePerson: (orgId: string, personId: string, patch: { role?: Role; roleId?: string; rooms?: string[] }) =>
    call<{ person: PersonView }>(`${org(orgId)}/people/${encodeURIComponent(personId)}`, "PATCH", patch).then(
      (body) => body.person,
    ),
  removePerson: (orgId: string, personId: string) =>
    call<{ ok: true; left: boolean }>(`${org(orgId)}/people/${encodeURIComponent(personId)}`, "DELETE"),
  passwordLink: (orgId: string, personId: string) =>
    call<{ link: string; expiresAt: string }>(
      `${org(orgId)}/people/${encodeURIComponent(personId)}/password-link`,
      "POST",
    ),
  leave: (orgId: string) => call<{ ok: true; left: boolean }>(`${org(orgId)}/leave`, "POST"),
  invites: (orgId: string, signal?: AbortSignal) =>
    call<{ invites: InviteView[] }>(`${org(orgId)}/invites`, "GET", undefined, {}, signal).then((body) =>
      Array.isArray(body.invites) ? body.invites : [],
    ),
  createInvite: (orgId: string, input: InviteInput) => call<MadeInvite>(`${org(orgId)}/invites`, "POST", input),
  cancelInvite: (orgId: string, inviteId: string) =>
    call<{ invite: InviteView }>(`${org(orgId)}/invites/${encodeURIComponent(inviteId)}`, "DELETE"),
  renewInvite: (orgId: string, inviteId: string) =>
    call<MadeInvite>(`${org(orgId)}/invites/${encodeURIComponent(inviteId)}/renew`, "POST"),
  reach: (orgId: string, rooms: readonly string[], signal?: AbortSignal) =>
    call<InviteReach>(
      `${org(orgId)}/invite-reach?rooms=${rooms.map(encodeURIComponent).join(",")}`,
      "GET",
      undefined,
      {},
      signal,
    ),
  /** The invite's page asks about it before there is an account: the secret rides in a header, never a path or a query. */
  inviteInfo: (secret: string, signal?: AbortSignal) =>
    call<InviteInfo>("/api/invites/info", "GET", undefined, { [INVITE_HEADER]: secret }, signal),
  acceptNew: (input: NewAccountInput & { remember?: boolean }) => call<Accepted>("/api/invites/accept", "POST", input),
  acceptSignIn: (input: { secret: string; email: string; password: string; remember?: boolean }) =>
    call<Accepted>("/api/invites/accept", "POST", input),
  acceptCurrent: (secret: string) => call<Accepted>("/api/invites/accept", "POST", { secret, current: true }),
};

/** The words for a refusal. `code` has one line in the catalog; anything else is the plain "something went wrong". */
export function peopleErrorText(error: unknown): string {
  const code = (error as Partial<PeopleApiError> | null)?.code;
  const wait = (error as Partial<PeopleApiError> | null)?.retryAfterMs ?? 0;
  if (code === "wait") return t("people.error.wait", { minutes: Math.max(1, Math.ceil((wait || 300_000) / 60_000)) });
  if (code && code !== "unknown" && KNOWN.has(code) === true)
    return t(`people.error.${code}` as "people.error.forbidden");
  if (code === "network") return t("people.error.network");
  return t("people.error.unknown");
}
