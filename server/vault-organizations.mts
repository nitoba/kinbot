// (#306 stage 1.4) The Vault per organization. Every item is in one organization: its row in organizations.db, else the first
// (organizations-store.mts `vaultItemOrganization`), so every item from before organizations, and every item of an install with
// one organization, is in the first one with nothing written. A bot sees and uses only its organization's items, on top of its
// own list (vault-access.mts); one it saves goes in its organization. The owner's Settings › Vault shows one organization's.
//
// Nothing is checked with one organization, or while the organizations can't be read (organizations-live.mts): the install
// works as it did before organizations. With two or more, a bot without an organization sees nothing and can't save anything.
// Going back to a Kinbot without this file: the rows stay in organizations.db, unread, and each bot keeps only its own list.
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

export function createVaultOrganizations({
  store,
  itemIds,
  log = () => {},
}: {
  /** The store, or null while it isn't open. */
  store: () => VaultOrgStore | null;
  /** Every Vault item's id, for a bot whose list is "all". */
  itemIds: () => Promise<readonly string[]>;
  log?: (line: string) => void;
}) {
  /** The store when there is something to keep apart: two organizations or more. */
  const many = () => {
    const opened = store();
    return opened && opened.count() > 1 ? opened : null;
  };

  return {
    /** What a bot's list comes to inside its organization. */
    async scopeGrant(slug: string, grant: VaultGrant): Promise<VaultGrant> {
      const organizations = many();
      if (!organizations) return grant;
      const org = organizations.botOrganization(slug);
      if (!org) return [];
      const ids = grant === "all" ? await itemIds() : grant;
      return ids.filter((id) => organizations.vaultItemOrganization(id) === org);
    },
    /** An item a bot just saved goes in its organization. Throws when it can't, so the item isn't kept (`keepFor`). */
    placeForBot(slug: string, itemId: string) {
      const organizations = many();
      if (!organizations) return;
      const org = organizations.botOrganization(slug);
      if (!org) throw new VaultOrganizationError("This bot isn't in an organization, so it can't save to the Vault.");
      organizations.placeVaultItem(itemId, org);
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
      const organizations = org ? store() : null;
      if (!org || !organizations) return () => true;
      return (itemId) => organizations.vaultItemOrganization(itemId) === org;
    },
    /** An item the owner made in an organization goes there. Throws when it can't. */
    placeOwned(org: string | null, itemId: string) {
      const organizations = org ? store() : null;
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
    add: async (slug: string, id: string) => {
      organizations.placeForBot(slug, id);
      await access.add(slug, id);
    },
  };
}
