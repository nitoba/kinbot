// (#306 stage 1.4) The Vault per organization. Every item is in one organization: its row in organizations.db, else the first
// (organizations-store.mts `vaultItemOrganization`), so every item from before organizations, and every item of an install with
// one organization, is in the first one with nothing written. A bot sees and uses only its organization's items, on top of its
// own list (vault-access.mts); one it saves goes in its organization. The owner's Settings › Vault shows one organization's.
//
// Nothing is checked with one organization: the install works as it did before organizations. With two or more, a bot without
// an organization sees nothing and can't save anything; while they can't be told apart (organizations-guard.mts: the store
// isn't open yet, or another machine's organizations), no bot sees or saves anything, and the owner's Vault tab waits.
// An item is placed before it is saved (`place`, inside the Vault's write), so no one sees it in the first organization first.
// Going back to a Kinbot without this file: the rows stay in organizations.db, unread, and each bot keeps only its own list.
import { storeView, type OrganizationsView } from "./organizations-guard.mts";
import type { VaultGrant } from "./vault-access.mts";

/** The parts of the organizations' store the Vault needs. */
export type VaultOrgStore = {
  count(): number;
  find(id: string): { id: string } | null;
  current(): { id: string } | null;
  botOrganization(slug: string): string | null;
  vaultItemOrganization(itemId: string): string | null;
  placeVaultItem(itemId: string, orgId: string): void;
  forgetVaultItem(itemId: string): void;
};

export class VaultOrganizationError extends Error {
  status = 403;
}
/** The organizations can't be told apart right now (organizations-guard.mts): try again in a minute. */
export class VaultOrganizationsClosed extends VaultOrganizationError {
  override status = 503;
  constructor() {
    super("The organizations can't be read right now, so the Vault is closed. Try again in a minute.");
  }
}

export function createVaultOrganizations({
  store,
  view = storeView(store),
  itemIds,
  log = () => {},
}: {
  /** The store, or null while it isn't open. */
  store: () => VaultOrgStore | null;
  /** Whether the organizations can be told apart now (organizations-guard.mts); without it, the store's count says. */
  view?: () => OrganizationsView<VaultOrgStore>;
  /** Every Vault item's id, for a bot whose list is "all". */
  itemIds: () => Promise<readonly string[]>;
  log?: (line: string) => void;
}) {
  /** The store when there is something to keep apart: two organizations or more. Throws while they can't be told apart. */
  const many = () => {
    const now = view();
    if (now.kind === "closed") throw new VaultOrganizationsClosed();
    return now.kind === "ready" ? now.store : null;
  };
  const closed = () => view().kind === "closed";

  return {
    /** What a bot's list comes to inside its organization. */
    async scopeGrant(slug: string, grant: VaultGrant): Promise<VaultGrant> {
      if (closed()) return [];
      const organizations = many();
      if (!organizations) return grant;
      const org = organizations.botOrganization(slug);
      if (!org) return [];
      const ids = grant === "all" ? await itemIds() : grant;
      return ids.filter((id) => organizations.vaultItemOrganization(id) === org);
    },
    /**
     * An item a bot saves goes in its organization, before it is saved (the Vault's `place`). Throws when it can't, so the
     * item isn't saved.
     */
    placeForBot(slug: string, itemId: string) {
      const organizations = many();
      if (!organizations) return;
      const org = organizations.botOrganization(slug);
      if (!org) throw new VaultOrganizationError("This bot isn't in an organization, so it can't save to the Vault.");
      organizations.placeVaultItem(itemId, org);
    },
    /** Whether a bot's organization holds the item, read when it updates one (a login saved again). */
    holds(slug: string, itemId: string): boolean {
      if (closed()) return false;
      const organizations = many();
      if (!organizations) return true;
      const org = organizations.botOrganization(slug);
      return org !== null && organizations.vaultItemOrganization(itemId) === org;
    },
    /**
     * The organization an owner's request is about: the one it names (`?org=`, the tab's), else the current one. Null:
     * nothing to keep apart, every item is shown.
     */
    ownerScope(requested: string | null | undefined): string | null {
      const organizations = many();
      if (!organizations) return null;
      if (requested && organizations.find(requested)) return requested;
      return organizations.current()?.id ?? null;
    },
    /** Whether an item is in the organization (`ownerScope`'s answer; null: every item is). */
    inScope(org: string | null): (itemId: string) => boolean {
      const organizations = org ? many() : null;
      if (!org || !organizations) return () => true;
      return (itemId) => organizations.vaultItemOrganization(itemId) === org;
    },
    /** An item the owner made in an organization goes there. Throws when it can't. */
    placeOwned(org: string | null, itemId: string) {
      const organizations = org ? many() : null;
      if (org && organizations) organizations.placeVaultItem(itemId, org);
    },
    /** A deleted item's row goes too; a row left behind only counts against its organization being deleted. */
    forget(itemId: string) {
      try {
        store()?.forgetVaultItem(itemId);
      } catch (error) {
        log(`[vault] Couldn't forget a deleted item's organization: ${(error as Error).message}`);
      }
    },
  };
}
export type VaultOrganizations = ReturnType<typeof createVaultOrganizations>;

/** A bot's Vault access, inside its organization: what it lists and uses, and where an item it saves goes. */
export function scopedVaultAccess(
  access: { itemsFor: (slug: string) => Promise<VaultGrant>; add: (slug: string, id: string) => Promise<void> },
  organizations: VaultOrganizations,
) {
  return {
    itemsFor: async (slug: string) => organizations.scopeGrant(slug, await access.itemsFor(slug)),
    add: access.add,
    place: organizations.placeForBot,
    holds: organizations.holds,
  };
}
