// The Vault as the app sees it. Passwords never come with the list; the item dialog
// asks for one only when the user reveals or copies it.
// (#306) The list, what is made or imported and the export are one organization's: this tab's, unless another is named.
import { inPersonMode } from "./kinbot/people/mode";
import { createRoleLogin, loadRoleVault, roleVaultItem, savedRoleLogin, setLoginBots } from "./kinbot/people/roleVault";
import { manyOrganizations, useOrganizations } from "./kinbot/organizations";

/** `?org=<id>` for an organization (this tab's by default), or nothing while there is only one. */
function orgQuery(org: string | null = useOrganizations.getState().current, joiner = "?") {
  return org && manyOrganizations() ? `${joiner}org=${encodeURIComponent(org)}` : "";
}

export type VaultLogin = {
  id: string;
  type: "login";
  title: string;
  website?: string;
  websites?: string[];
  username?: string;
  hints?: string;
  domain: string;
  hasPassword: boolean;
  /** An API token or key the Bots may read; other passwords are only filled into pages. */
  botCanRead?: boolean;
  /** (custom roles) For somebody whose role has the Vault: they typed this password; they may delete it; the bots in reach that use it. */
  mine?: boolean;
  mayDelete?: boolean;
  bots?: string[];
  others?: boolean;
  /** (custom roles) For the server's owner: somebody else wrote over this login, and what was there is kept. */
  earlier?: { at: string; by: string };
  createdAt: string;
  updatedAt: string;
};

export type ContactKind = "home" | "work" | "other";

export type VaultContact = {
  id: string;
  type: "contact";
  title: string;
  label?: string;
  name?: string;
  email?: string;
  emails?: string[];
  phone?: string;
  phones?: string[];
  street?: string;
  apt?: string;
  city?: string;
  state?: string;
  zip?: string;
  country?: string;
  kind?: ContactKind;
  hints?: string;
  createdAt: string;
  updatedAt: string;
};

export type VaultItem = VaultLogin | VaultContact;

export type LoginInput = {
  title?: string;
  website?: string;
  websites?: string[];
  username?: string;
  password?: string;
  hints?: string;
  botCanRead?: boolean;
};
export type ContactInput = Partial<Omit<VaultContact, "id" | "type" | "createdAt" | "updatedAt">>;
export type ImportItem = ({ type: "login" } & LoginInput) | ({ type: "contact" } & ContactInput);

async function req<T>(path: string, init: RequestInit = {}): Promise<T> {
  const res = await fetch(path, {
    ...init,
    headers: init.body ? { "content-type": "application/json" } : undefined,
    cache: "no-store",
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body.error ?? `HTTP ${res.status}`);
  return body as T;
}

const ownersCreate = (item: ImportItem) =>
  req<VaultItem>(`/api/vault${orgQuery()}`, { method: "POST", body: JSON.stringify(item) });

export const vaultApi = {
  list: (org?: string | null) =>
    inPersonMode() ? loadRoleVault() : req<{ items: VaultItem[] }>(`/api/vault${orgQuery(org)}`).then((r) => r.items),
  reveal: (id: string) =>
    inPersonMode()
      ? roleVaultItem<VaultLogin & { password?: string }>(id, { query: "?reveal=1" })
      : req<VaultLogin & { password?: string }>(`/api/vault/${id}?reveal=1`),
  /** `bots`: for somebody whose role has the Vault, the bots in reach that use the new login. */
  create: async (item: ImportItem, bots: readonly string[] = []): Promise<VaultItem> => {
    if (!inPersonMode()) return ownersCreate(item);
    const { id } = await createRoleLogin(item);
    if (bots.length) await setLoginBots(id, bots);
    return savedRoleLogin(id);
  },
  update: async (id: string, patch: LoginInput | ContactInput): Promise<VaultItem> => {
    if (!inPersonMode()) return req<VaultItem>(`/api/vault/${id}`, { method: "PUT", body: JSON.stringify(patch) });
    await roleVaultItem(id, { method: "PUT", body: patch });
    return savedRoleLogin(id);
  },
  remove: (id: string) =>
    inPersonMode()
      ? roleVaultItem<{ ok: true }>(id, { method: "DELETE" })
      : req<{ ok: true }>(`/api/vault/${id}`, { method: "DELETE" }),
  /** Brings back what somebody else wrote over, or lets it go. */
  settleEarlier: (id: string, back: boolean) =>
    req<VaultItem>(`/api/vault/${id}/earlier`, { method: "POST", body: JSON.stringify({ back }) }),
  import: (items: ImportItem[]) =>
    req<{ added: number; updated: number; skipped: number }>(`/api/vault/import${orgQuery()}`, {
      method: "POST",
      body: JSON.stringify({ items }),
    }),
};

/** Saves the CSV. Asked for with fetch, which sends the page's key: no address opens every password by itself (#245). */
export async function exportCsv(type: "login" | "contact"): Promise<void> {
  const res = await fetch(
    `/api/vault/export.csv${type === "contact" ? `?type=contact${orgQuery(undefined, "&")}` : orgQuery()}`,
    { cache: "no-store" },
  );
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const url = URL.createObjectURL(await res.blob());
  const link = document.createElement("a");
  link.href = url;
  link.download = type === "contact" ? "bot-vault-contacts.csv" : "bot-vault-logins.csv";
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

/** Same rule as the gateway: the website's hostname without a leading "www.". */
export function siteDomain(website: string | undefined | null): string {
  const s = String(website ?? "").trim();
  if (!s) return "";
  try {
    const u = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(s) ? s : `https://${s}`);
    if (u.protocol !== "https:" && u.protocol !== "http:") return "";
    return u.hostname
      .toLowerCase()
      .replace(/\.$/, "")
      .replace(/^www\./, "");
  } catch {
    return "";
  }
}

export function siteUrl(website: string | undefined | null): string | null {
  const s = String(website ?? "").trim();
  if (!siteDomain(s)) return null;
  return /^https?:\/\//i.test(s) ? s : `https://${s}`;
}

export function contactSummary(c: ContactInput): string {
  const place = [c.city, c.state].filter(Boolean).join(", ");
  return [c.name, ...(c.emails ?? [c.email]), ...(c.phones ?? [c.phone]), place].filter(Boolean).join(" · ");
}

export function addressLines(c: ContactInput): string[] {
  return [
    [c.street, c.apt].filter(Boolean).join(", "),
    [c.city, [c.state, c.zip].filter(Boolean).join(" ")].filter(Boolean).join(", "),
    c.country ?? "",
  ].filter((l) => l.trim());
}
