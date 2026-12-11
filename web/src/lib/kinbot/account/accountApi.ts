// The owner's account, as the page asks for it (issue #240). The routes and their answers are in docs/internals.md, "The
// owner's account", and the types in shared/account.mts. A refusal is `{ error, code }`: it becomes an `AccountError` whose
// `code` is what the page has words for. A request that never got an answer is `network`, and one the gateway answered with
// something that isn't its own JSON (a proxy's page) is `unknown`: neither is ever shown as "wrong password".
import type { AccessKey, AccessKeyScope, FoundKey } from "../../../../../shared/access-keys.mts";
import type { AccountDetails, AccountErrorCode, AccountState, TwoStepsSetup } from "../../../../../shared/account.mts";

export type AccountFailure = AccountErrorCode | "network" | "unknown";

export class AccountError extends Error {
  readonly code: AccountFailure;
  readonly status: number;
  readonly retryAfterMs: number;
  /** With `keys-found`: the access keys to say yes to. */
  readonly keys: FoundKey[];
  constructor(code: AccountFailure, status: number, retryAfterMs = 0, message?: string, keys: FoundKey[] = []) {
    super(message ?? code);
    this.name = "AccountError";
    this.code = code;
    this.status = status;
    this.retryAfterMs = retryAfterMs;
    this.keys = keys;
  }
}

const KNOWN: ReadonlySet<string> = new Set<AccountErrorCode>([
  "wrong",
  "wait",
  "bad-link",
  "exists",
  "not-set-up",
  "no-account",
  "signed-out",
  "code-expired",
  "name",
  "email",
  "password",
  "color",
  "two-steps-on",
  "two-steps-off",
  "account-unreadable",
  "localhost-taken",
  "key-name",
  "key-taken",
  "key-room",
  "keys-found",
  "needs-account",
]);

async function call<T>(path: string, method = "GET", body?: unknown, signal?: AbortSignal): Promise<T> {
  let response: Response;
  try {
    response = await fetch(path, {
      method,
      credentials: "same-origin",
      cache: "no-store",
      signal,
      ...(body === undefined ? {} : { headers: { "content-type": "application/json" }, body: JSON.stringify(body) }),
    });
  } catch {
    throw new AccountError("network", 0);
  }
  const json: unknown = await response.json().catch(() => null);
  const record = json && typeof json === "object" ? (json as Record<string, unknown>) : null;
  if (response.ok) {
    if (!record) throw new AccountError("unknown", response.status);
    return record as T;
  }
  const code = typeof record?.code === "string" && KNOWN.has(record.code) ? (record.code as AccountErrorCode) : null;
  const wait = typeof record?.retryAfterMs === "number" ? record.retryAfterMs : 0;
  // A 503 with a status of its own is the gateway that can't read its account: its body has no `code` on older answers.
  if (!code && response.status === 503 && record?.status === "unreadable")
    throw new AccountError("account-unreadable", 503);
  throw new AccountError(
    code ?? "unknown",
    response.status,
    wait,
    typeof record?.error === "string" ? record.error : undefined,
    Array.isArray(record?.keys) ? (record.keys as FoundKey[]) : [],
  );
}

export type NewAccount = {
  name: string;
  email: string;
  color?: string | null;
  remember?: boolean;
  /** The first access's one-use link. An install from before accounts has none and says today's password instead. */
  token?: string;
  password?: string;
  appPassword?: string;
  /** The access keys the owner was shown and keeps, by id. */
  keys?: string[];
};

export const accountApi = {
  state: (signal?: AbortSignal) => call<AccountState>("/api/account", "GET", undefined, signal),
  link: (kind: "setup" | "password", token: string) =>
    call<{ valid: boolean }>("/api/account/link", "POST", { kind, token }),
  create: (account: NewAccount) => call<{ signedIn: true; needs: null }>("/api/account", "POST", account),
  signIn: (input: { password: string; email?: string; remember?: boolean }) =>
    call<{ signedIn: boolean; needs: "code" | null }>("/api/account/sign-in", "POST", input),
  code: (input: { code: string; backup?: boolean; trust?: boolean }) =>
    call<{ signedIn: true }>("/api/account/code", "POST", input),
  signOut: () => call<{ ok: true }>("/api/account/sign-out", "POST"),
  resetPassword: (token: string, password: string) =>
    call<{ ok: true }>("/api/account/password/reset", "POST", { token, password }),
  me: () => call<AccountDetails>("/api/account/me"),
  update: (patch: { name?: string; color?: string; email?: string; password?: string }) =>
    call<AccountDetails>("/api/account/me", "PATCH", patch),
  changePassword: (input: { password: string; next: string; signOutOthers?: boolean }) =>
    call<{ ok: true }>("/api/account/password", "PUT", input),
  signOutOthers: () => call<AccountDetails>("/api/account/sign-out-others", "POST"),
  endDevice: (id: string) =>
    call<AccountDetails | { ok: true }>(`/api/account/devices/${encodeURIComponent(id)}`, "DELETE"),
  keys: () => call<{ keys: AccessKey[] }>("/api/account/keys"),
  addKey: (input: { name: string; password?: string } & AccessKeyScope) =>
    call<{ key: string; keys: AccessKey[] }>("/api/account/keys", "POST", input),
  removeKey: (id: string) => call<{ keys: AccessKey[] }>(`/api/account/keys/${encodeURIComponent(id)}`, "DELETE"),
  twoStepsBegin: (password: string) => call<TwoStepsSetup>("/api/account/two-steps", "POST", { password }),
  twoStepsConfirm: (code: string) => call<{ ok: true }>("/api/account/two-steps/confirm", "POST", { code }),
  twoStepsCodes: (password: string) =>
    call<{ backupCodes: string[] }>("/api/account/two-steps/codes", "POST", { password }),
  twoStepsOff: (password: string) => call<{ ok: true }>("/api/account/two-steps", "DELETE", { password }),
};
