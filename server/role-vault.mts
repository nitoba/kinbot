// The Vault, for whoever's role has it (docs/internals.md, "The pages a role opens"):
//   GET /api/organizations/<org>/vault            -> RoleVaultView
//   PUT /api/organizations/<org>/vault/<id>/bots  { bots } -> RoleVaultView: which bots in reach use a login
// The rest goes through the Vault's own routes (`/api/vault…`, routes/vault.mts), which ask here what a person may do of each item:
//   - they are told of the logins the bots in reach may use, and of those whose password they typed. A contact is the server owner's.
//   - a password is shown only to who typed it (`vault.mts` `typedBy`). It is never enough to be an admin.
//   - a login whose password they didn't type keeps its sites, and stays unreadable to the bots, unless they type a new password with
//     the change: a site of their own would have a bot type the old one there.
//   - they delete what they made, while the password is still the one they typed; an admin too. What they write over somebody else's
//     words is kept for the server's owner to bring back (`vault.mts` `earlier`).
//   - exporting, importing (it writes over passwords by name) and "stop asking before each use" are the server owner's.
//   - giving a bot a login takes having typed it; taking it away doesn't.
// Asked after the body is read, so a right taken away while the request was on its way stops it.
import type { IncomingMessage, ServerResponse } from "node:http";
import { gatePrincipalOf, MORE_ACCESS_REFUSED } from "./gate.mts";
import { can } from "./permission-check.mts";
import type { Reached, RoleReach } from "./role-reach.mts";
import { ROLE_VAULT, ROLE_VAULT_BOTS } from "./role-route-classes.mts";
import { roleBot } from "./role-routines.mts";
import type { RedactedItem } from "./vault.mts";
import { mayUse, type VaultGrant } from "./vault-access.mts";
import type { RoleLogin, RoleVaultView } from "../shared/role-vault.mts";

export class VaultRefusal extends Error {
  status: number;
  code: string;
  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}
const notFound = () => new VaultRefusal(404, "not-found", "not found");
const ownersAlone = () => new VaultRefusal(403, MORE_ACCESS_REFUSED.code, MORE_ACCESS_REFUSED.error);

export type RoleVaultDeps = {
  reach: RoleReach;
  /** Every item, with no password. */
  items: () => Promise<readonly RedactedItem[]>;
  /** The person who typed the password an item has now, or null. */
  typedBy: (id: string) => Promise<string | null>;
  /** The person who made an item, or null. */
  madeBy: (id: string) => Promise<string | null>;
  /** Whether words that aren't this person's are kept in it for the server's owner (`vault.mts` `earlier`). */
  holdsOthers: (id: string, personId: string) => Promise<boolean>;
  itemOrg: (id: string) => string | null;
  /** What a bot may use, inside its organization. */
  grant: (slug: string) => Promise<VaultGrant>;
  /** Changes one bot's list. */
  setGrant: (slug: string, id: string, on: boolean) => Promise<void>;
  /** A bot's list was changed, for the audit and the action log: how many items it may use now. */
  granted: (req: IncomingMessage, slug: string, grant: VaultGrant) => void;
  send: (res: ServerResponse, status: number, body: unknown, headers?: Record<string, string>) => void;
  readBody: (req: IncomingMessage, limit?: number) => Promise<any>;
  requireJson: (req: IncomingMessage) => void;
};

/** What one person may do of the Vault now. */
export type PersonVault = {
  personId: string;
  /** The items of a list they are told of. */
  only: <T extends { id: string }>(items: readonly T[]) => Promise<T[]>;
  /** Throws unless the item is there for them. */
  sees: (id: string) => Promise<void>;
  reveals: (id: string) => Promise<void>;
  /** Answers whether the change holds only while the password is still the one they typed (`vault.mts` `onlyTypedBy`). */
  changes: (id: string, patch: Record<string, unknown>) => Promise<boolean>;
  deletes: (id: string) => Promise<void>;
};

const sitesOf = (value: unknown) => (Array.isArray(value) ? value.map((site) => String(site).trim()) : []);

export function createRoleVault(deps: RoleVaultDeps) {
  type Facts = { reach: Reached; grants: Map<string, VaultGrant> };
  async function facts(personId: string, orgId: string): Promise<Facts> {
    // Every bot's list first: what the person holds is read last (role-reach.mts).
    const first = await deps.reach(personId, orgId);
    const grants = new Map<string, VaultGrant>();
    for (const bot of first?.orgBots ?? []) grants.set(bot.slug, await deps.grant(bot.slug));
    const reach = await deps.reach(personId, orgId);
    if (!reach || !can(reach.held, "org.vault")) throw notFound();
    return { reach, grants };
  }
  const usesIt = ({ grants }: Facts, slug: string, id: string) => {
    const grant = grants.get(slug);
    return grant !== undefined && mayUse(grant, id);
  };
  async function shownIn(now: Facts, orgId: string, item: RedactedItem, personId: string): Promise<boolean> {
    if (item.type !== "login" || deps.itemOrg(item.id) !== orgId) return false;
    if (!now.reach.held.custom || now.reach.bots.some((bot) => usesIt(now, bot.slug, item.id))) return true;
    return (await deps.typedBy(item.id)) === personId;
  }

  /** What they made, unless it would take words of somebody else's with it. */
  const mayDelete = async (id: string, personId: string) =>
    (await deps.madeBy(id)) === personId && !(await deps.holdsOthers(id, personId));

  async function view(personId: string, orgId: string): Promise<RoleVaultView> {
    const items = await deps.items();
    const now = await facts(personId, orgId);
    const inOrg = items.filter((item) => deps.itemOrg(item.id) === orgId);
    const shown: RoleLogin[] = [];
    for (const item of inOrg) {
      if (!(await shownIn(now, orgId, item, personId))) continue;
      const mine = (await deps.typedBy(item.id)) === personId;
      const using = now.reach.orgBots.filter((bot) => usesIt(now, bot.slug, item.id));
      const reached = using.filter((bot) => now.reach.bots.includes(bot));
      shown.push({
        id: item.id,
        type: "login",
        title: item.title ?? "",
        website: item.website ?? "",
        websites: item.websites ?? [],
        username: item.username ?? "",
        hints: item.hints ?? "",
        domain: item.domain ?? "",
        hasPassword: item.hasPassword === true,
        botCanRead: item.botCanRead === true,
        createdAt: item.createdAt ?? "",
        updatedAt: item.updatedAt ?? "",
        mine,
        mayDelete: mine && (await mayDelete(item.id, personId)),
        bots: reached.map(({ slug }) => slug),
        others: using.length > reached.length,
      });
    }
    return { items: shown, bots: now.reach.bots.map(roleBot), hidden: inOrg.length - shown.length };
  }

  /** Whose request it is for the Vault's routes: null for the server's owner, else what this person may do. */
  function forRequest(req: IncomingMessage, orgOf: (id: string) => string | null = deps.itemOrg): PersonVault | null {
    const principal = gatePrincipalOf(req);
    if (principal?.kind !== "person") return null;
    const { personId } = principal;
    const itemOf = async (id: string) => {
      const item = (await deps.items()).find((one) => one.id === id);
      const org = item && orgOf(id);
      if (!item || !org) throw notFound();
      const now = await facts(personId, org);
      if (!(await shownIn(now, org, item, personId))) throw notFound();
      return { item, now, mine: (await deps.typedBy(id)) === personId };
    };
    return {
      personId,
      async only(items) {
        const all = await deps.items();
        const known = new Map<string, Facts>();
        const out: (typeof items)[number][] = [];
        for (const one of items) {
          const item = all.find(({ id }) => id === one.id);
          const org = item && orgOf(one.id);
          if (!item || !org) continue;
          const now = known.get(org) ?? (await facts(personId, org).catch(() => null));
          if (!now) continue;
          known.set(org, now);
          if (await shownIn(now, org, item, personId)) out.push(one);
        }
        return out;
      },
      async sees(id) {
        await itemOf(id);
      },
      async reveals(id) {
        if (!(await itemOf(id)).mine)
          throw new VaultRefusal(
            403,
            "not-typed",
            "Only who typed this password sees it. Type a new one to change it.",
          );
      },
      async changes(id, patch) {
        const { item, mine } = await itemOf(id);
        if (typeof patch.password === "string" && patch.password) return false;
        if (mine) return true;
        // Taken away with no new one: whoever typed it would lose it to somebody who can't put it back.
        if ("password" in patch) throw new VaultRefusal(400, "empty-password", "Type the new password.");
        const now = [item.website ?? "", ...sitesOf(item.websites)];
        const asked = [...("website" in patch ? [String(patch.website ?? "").trim()] : []), ...sitesOf(patch.websites)];
        if (asked.some((site) => site && !now.includes(site)))
          throw new VaultRefusal(
            403,
            "site-needs-password",
            "To use this login on another site, type its password again.",
          );
        if (patch.botCanRead === true && item.botCanRead !== true)
          throw new VaultRefusal(403, "read-needs-password", "To let the bots read it, type the password again.");
        return false;
      },
      async deletes(id) {
        const { mine } = await itemOf(id);
        if (!mine || !(await mayDelete(id, personId)))
          throw new VaultRefusal(403, "delete-not-yours", "Only who made this login or the server's owner deletes it.");
      },
    };
  }

  async function setBots(req: IncomingMessage, personId: string, orgId: string, id: string) {
    deps.requireJson(req);
    const body = (await deps.readBody(req, 16 << 10)) ?? {};
    const wanted: unknown = body.bots;
    if (!Array.isArray(wanted) || wanted.length > 500 || !wanted.every((slug) => typeof slug === "string"))
      throw new VaultRefusal(400, "bad-bots", "Send the bots that use it.");
    const item = (await deps.items()).find((one) => one.id === id);
    const mine = (await deps.typedBy(id)) === personId;
    const now = await facts(personId, orgId);
    if (!item || !(await shownIn(now, orgId, item, personId))) throw notFound();
    const reached = now.reach.bots.map(({ slug }) => slug);
    if (wanted.some((slug) => !reached.includes(slug))) throw notFound();
    const added = wanted.filter((slug: string) => !usesIt(now, slug, id)) as string[];
    if (added.length && !mine)
      throw new VaultRefusal(403, "give-not-yours", "Only who typed this login gives it to another bot.");
    const removed = reached.filter((slug) => usesIt(now, slug, id) && !wanted.includes(slug));
    for (const [slugs, on] of [
      [added, true],
      [removed, false],
    ] as const)
      for (const slug of slugs) {
        await deps.setGrant(slug, id, on);
        deps.granted(req, slug, await deps.grant(slug));
      }
  }

  return {
    forRequest,
    ownersAlone,
    async handle(req: IncomingMessage, res: ServerResponse, url: URL): Promise<boolean> {
      const list = ROLE_VAULT.exec(url.pathname);
      const bots = list ? null : ROLE_VAULT_BOTS.exec(url.pathname);
      if (!list && !bots) return false;
      const reply = (status: number, body: unknown) => (
        deps.send(res, status, body, { "cache-control": "no-store" }),
        true
      );
      const principal = gatePrincipalOf(req);
      if (principal?.kind !== "person") return reply(404, { error: "not found" });
      const orgId = (list ?? bots)![1]!;
      try {
        if (bots && req.method !== "PUT") return reply(405, { error: "Use PUT" });
        if (list && req.method !== "GET") return reply(405, { error: "Use GET" });
        if (bots) await setBots(req, principal.personId, orgId, bots[2]!);
        return reply(200, await view(principal.personId, orgId));
      } catch (error) {
        if (error instanceof VaultRefusal) return reply(error.status, { error: error.message, code: error.code });
        throw error;
      }
    },
  };
}
export type RoleVault = ReturnType<typeof createRoleVault>;
