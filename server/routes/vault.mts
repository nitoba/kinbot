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

export function createVaultRoutes({
  vault,
  send,
  readBody,
  requireJson,
  organizations = NO_ORGANIZATIONS,
}: {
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
  /** Puts what was just made in the organization, or takes it out again: it is never left where another's bots see it. */
  const place = async (org: string | null, ids: readonly string[]) => {
    try {
      for (const id of ids) organizations.placeOwned(org, id);
    } catch (error) {
      for (const id of ids) await vault.remove(id).catch(() => {});
      throw error;
    }
  };
  router.get("/api/vault", async ({ res, url }) => {
    const inScope = organizations.inScope(scopeOf(url));
    const items = (await vault.list()).filter((item) => inScope(item.id));
    return send(res, 200, { items }, { "cache-control": "no-store" });
  });
  router.post("/api/vault", async ({ req, res, url }) => {
    requireJson(req);
    const org = scopeOf(url);
    const item = await vault.create(await readBody(req));
    await place(org, [item.id]);
    return send(res, 200, item);
  });
  router.post("/api/vault/import", async ({ req, res, url }) => {
    requireJson(req);
    const org = scopeOf(url);
    const body = await readBody(req, 8 << 20);
    const { addedIds, ...result } = await vault.importItems(body.items, { mayMatch: organizations.inScope(org) });
    await place(org, addedIds);
    console.log(`vault: imported ${result.added} added, ${result.updated} updated, ${result.skipped} skipped`);
    return send(res, 200, result);
  });
  router.get("/api/vault/export.csv", async ({ res, url }) => {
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
    return send(res, 200, await vault.update(match![1], await readBody(req)));
  });
  router.delete(itemPath, async ({ res, match }) => {
    const result = await vault.remove(match![1]);
    organizations.forget(match![1]);
    return send(res, 200, result);
  });
  router.any(/^\/api\/vault(?:\/|$)/, ({ res }) => send(res, 404, { error: "not found" }));
  return { handle: router.handle };
}
