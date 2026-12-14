// The Vault as the app sees it. Passwords never come with the list; the item dialog
// asks for one only when the user reveals or copies it.
// (#306) The list, what is made or imported and the export are one organization's: this tab's, unless another is named.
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

export const vaultApi = {
  list: (org?: string | null) => req<{ items: VaultItem[] }>(`/api/vault${orgQuery(org)}`).then((r) => r.items),
  reveal: (id: string) => req<VaultLogin & { password?: string }>(`/api/vault/${id}?reveal=1`),
  create: (item: ImportItem) =>
    req<VaultItem>(`/api/vault${orgQuery()}`, { method: "POST", body: JSON.stringify(item) }),
  update: (id: string, patch: LoginInput | ContactInput) =>
    req<VaultItem>(`/api/vault/${id}`, { method: "PUT", body: JSON.stringify(patch) }),
  remove: (id: string) => req<{ ok: true }>(`/api/vault/${id}`, { method: "DELETE" }),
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
