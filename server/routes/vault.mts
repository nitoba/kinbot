import type { IncomingMessage } from "node:http";
import type { Vault, VaultInput } from "../vault.mts";
import type { PersonVault } from "../role-vault.mts";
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
  about: {
    req: IncomingMessage;
    org: string | null;
    itemId?: string;
    name?: string;
    contact?: boolean;
    count?: number;
  },
) => void;

/** A contact: its title is someone's name, which the log never keeps. */
export const isContact = (item: unknown): boolean => (item as { type?: unknown } | null)?.type === "contact";

/** The name an item goes by in the Vault's list: its title, else its site. Never its user name or a value, and none for a contact. */
export const itemName = (item: unknown): string => {
  if (isContact(item)) return "";
  const { title, domain } = (item ?? {}) as { title?: unknown; domain?: unknown };
  return typeof title === "string" && title ? title : typeof domain === "string" ? domain : "";
};
/** What the log is told an item is: its name, or that it is a contact. */
const label = (item: unknown) => ({ name: itemName(item), contact: isContact(item) });

export function createVaultRoutes({
  vault,
  send,
  readBody,
  requireJson,
  organizations = NO_ORGANIZATIONS,
  note = () => {},
  people = () => null,
  nameOf = () => "",
  ownersAlone = () => new Error("Only the server's owner does that."),
}: {
  note?: VaultNote;
  /** (custom roles) What the person asking may do of each item (role-vault.mts); null for the server's owner. */
  people?: (req: IncomingMessage) => PersonVault | null;
  /** A person's name, by their id. */
  nameOf?: (personId: string) => string;
  /** The refusal of what no person does. */
  ownersAlone?: () => Error;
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
  const withEarlier = <T extends { id: string }>(item: T, earlier: Awaited<ReturnType<Vault["earlier"]>>) => {
    const was = earlier.get(item.id);
    return was ? { ...item, earlier: { at: was.at, by: nameOf(was.by) } } : item;
  };
  router.get("/api/vault", async ({ req, res, url }) => {
    const inScope = organizations.inScope(scopeOf(url));
    const all = (await vault.list()).filter((item) => inScope(item.id));
    const person = people(req);
    if (person) return send(res, 200, { items: await person.only(all) }, { "cache-control": "no-store" });
    // What somebody else wrote over, for the server's owner to bring back.
    const earlier = await vault.earlier();
    const items = all.map((item) => withEarlier(item, earlier));
    return send(res, 200, { items }, { "cache-control": "no-store" });
  });
  router.post("/api/vault", async ({ req, res, url }) => {
    requireJson(req);
    const org = scopeOf(url);
    const body = await readBody(req);
    const person = people(req);
    // A contact is somebody's address and phone, for every bot: the server owner's to keep.
    if (person && body?.type !== "login") throw ownersAlone();
    const item = await vault.create(body, { place: placeIn(org), ...(person ? { by: person.personId } : {}) });
    note("vault.added", { req, org, itemId: item.id, ...label(item) });
    return send(res, 200, item);
  });
  router.post("/api/vault/import", async ({ req, res, url }) => {
    if (people(req)) throw ownersAlone();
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
    if (people(req)) throw ownersAlone();
    // The organization asked for (or the one in view), read once: what is exported and where the entry goes are the same.
    const org = scopeOf(url);
    const type = url.searchParams.get("type") === "contact" ? "contact" : "login";
    const name = type === "contact" ? "bot-vault-contacts.csv" : "bot-vault-logins.csv";
    const csv = await vault.exportCsv(type, { only: organizations.inScope(org) });
    console.log(`vault: exported ${type}s as CSV`);
    note("vault.exported", { req, org }); // only once there is a file to hand over
    return send(res, 200, csv, {
      "content-type": "text/csv; charset=utf-8",
      "content-disposition": `attachment; filename="${name}"`,
      "cache-control": "no-store",
    });
  });
  router.get(itemPath, async ({ req, res, url, match }) => {
    const reveal = url.searchParams.get("reveal") === "1";
    await people(req)?.[reveal ? "reveals" : "sees"](match![1]);
    const item = await vault.get(match![1], { reveal });
    if (!item) return send(res, 404, { error: "not found" });
    if (reveal) console.log(`vault: revealed item ${match![1]} in the app`);
    return send(res, 200, item, { "cache-control": "no-store" });
  });
  router.put(itemPath, async ({ req, res, match }) => {
    requireJson(req);
    const body = await readBody(req);
    const person = people(req);
    const onlyMine = await person?.changes(match![1], body ?? {});
    const item = await vault.update(
      match![1],
      body,
      person ? { by: person.personId, onlyTypedBy: onlyMine ? person.personId : null } : {},
    );
    note("vault.changed", { req, org: null, itemId: match![1], ...label(item) });
    return send(res, 200, person ? item : withEarlier(item, await vault.earlier()));
  });
  router.post(/^\/api\/vault\/([\w-]+)\/earlier$/, async ({ req, res, match }) => {
    if (people(req)) throw ownersAlone();
    requireJson(req);
    const { back } = (await readBody(req)) ?? {};
    if (typeof back !== "boolean") return send(res, 400, { error: "Send back: true or false." });
    const item = await vault.settleEarlier(match![1], back);
    if (back) note("vault.changed", { req, org: null, itemId: match![1], ...label(item) });
    return send(res, 200, item);
  });
  router.delete(itemPath, async ({ req, res, match }) => {
    await people(req)?.deletes(match![1]);
    const gone = label(await vault.get(match![1]).catch(() => null)); // read while it is still there
    const result = await vault.remove(match![1]);
    note("vault.removed", { req, org: null, itemId: match![1], ...gone }); // its organization is known until `forget`
    organizations.forget(match![1]);
    return send(res, 200, result);
  });
  router.any(/^\/api\/vault(?:\/|$)/, ({ res }) => send(res, 404, { error: "not found" }));
  return { handle: router.handle };
}
