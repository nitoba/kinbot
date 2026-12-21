import type { IncomingMessage } from "node:http";
import type { Vault, VaultInput } from "../vault.mts";
import type { VaultOrganizations } from "../vault-organizations.mts";
import { createRouter, type SendFn } from "./router.mts";

/** (#306) Without organizations every item is in scope and nothing is placed. */
const NO_ORGANIZATIONS: Pick<VaultOrganizations, "ownerScope" | "inScope" | "placeOwned" | "forget"> = {
  ownerScope: () => null,
  inScope: () => () => true,
  placeOwned: () => {},
  forget: () => {},
};

/** What the action log is told of the Vault: an item's id, a name shown in the list, a count. Never a value of an item. */
export type VaultNote = (
  kind: "vault.added" | "vault.changed" | "vault.removed" | "vault.imported" | "vault.exported",
  about: { req: IncomingMessage; org: string | null; itemId?: string; name?: string; count?: number },
) => void;

/** The name an item goes by in the Vault's list: its title, else its site. Never its user name or a value. */
export const itemName = (item: unknown): string => {
  const { title, domain } = (item ?? {}) as { title?: unknown; domain?: unknown };
  return typeof title === "string" && title ? title : typeof domain === "string" ? domain : "";
};

export function createVaultRoutes({
  vault,
  send,
  readBody,
  requireJson,
  organizations = NO_ORGANIZATIONS,
  note = () => {},
}: {
  note?: VaultNote;
  vault: Vault;
  send: SendFn;
  readBody: (req: IncomingMessage, limit?: number) => Promise<VaultInput>;
  requireJson: (req: IncomingMessage) => void;
  /** (#306) The list, the export and what is made or imported are one organization's: `?org=` (the tab's), else the current. */
  organizations?: Pick<VaultOrganizations, "ownerScope" | "inScope" | "placeOwned" | "forget">;
}) {
  const router = createRouter();
  const itemPath = /^\/api\/vault\/([\w-]+)$/;
  const scopeOf = (url: URL) => organizations.ownerScope(url.searchParams.get("org"));
  /** Puts what is being made in the organization before it is saved: it is never seen where another's bots reach it. */
  const placeIn = (org: string | null) => (ids: readonly string[]) => {
    for (const id of ids) organizations.placeOwned(org, id);
  };
  router.get("/api/vault", async ({ res, url }) => {
    const inScope = organizations.inScope(scopeOf(url));
    const items = (await vault.list()).filter((item) => inScope(item.id));
    return send(res, 200, { items }, { "cache-control": "no-store" });
  });
  router.post("/api/vault", async ({ req, res, url }) => {
    requireJson(req);
    const org = scopeOf(url);
    const item = await vault.create(await readBody(req), { place: placeIn(org) });
    note("vault.added", { req, org, itemId: item.id, name: itemName(item) });
    return send(res, 200, item);
  });
  router.post("/api/vault/import", async ({ req, res, url }) => {
    requireJson(req);
    const org = scopeOf(url);
    const body = await readBody(req, 8 << 20);
    const { addedIds: _added, ...result } = await vault.importItems(body.items, {
      mayMatch: organizations.inScope(org),
      place: placeIn(org),
    });
    console.log(`vault: imported ${result.added} added, ${result.updated} updated, ${result.skipped} skipped`);
    if (result.added + result.updated > 0) note("vault.imported", { req, org, count: result.added + result.updated });
    return send(res, 200, result);
  });
  router.get("/api/vault/export.csv", async ({ req, res, url }) => {
    note("vault.exported", { req, org: scopeOf(url) });
    const type = url.searchParams.get("type") === "contact" ? "contact" : "login";
    console.log(`vault: exported ${type}s as CSV`);
    const name = type === "contact" ? "bot-vault-contacts.csv" : "bot-vault-logins.csv";
    return send(res, 200, await vault.exportCsv(type, { only: organizations.inScope(scopeOf(url)) }), {
      "content-type": "text/csv; charset=utf-8",
      "content-disposition": `attachment; filename="${name}"`,
      "cache-control": "no-store",
    });
  });
  router.get(itemPath, async ({ res, url, match }) => {
    const reveal = url.searchParams.get("reveal") === "1";
    const item = await vault.get(match![1], { reveal });
    if (!item) return send(res, 404, { error: "not found" });
    if (reveal) console.log(`vault: revealed item ${match![1]} in the app`);
    return send(res, 200, item, { "cache-control": "no-store" });
  });
  router.put(itemPath, async ({ req, res, match }) => {
    requireJson(req);
    const item = await vault.update(match![1], await readBody(req));
    note("vault.changed", { req, org: null, itemId: match![1], name: itemName(item) });
    return send(res, 200, item);
  });
  router.delete(itemPath, async ({ req, res, match }) => {
    const name = itemName(await vault.get(match![1]).catch(() => null)); // read while it is still there
    const result = await vault.remove(match![1]);
    note("vault.removed", { req, org: null, itemId: match![1], name }); // its organization is known until `forget`
    organizations.forget(match![1]);
    return send(res, 200, result);
  });
  router.any(/^\/api\/vault(?:\/|$)/, ({ res }) => send(res, 404, { error: "not found" }));
  return { handle: router.handle };
}
