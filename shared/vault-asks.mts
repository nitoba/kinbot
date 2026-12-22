// A Vault login that asks before each use (DESIGN.md, 2026-12-21 "Acesso fino"): what the page is told (server/vault-asks.mts).
export type VaultAskView = {
  ask: boolean;
  /** The last time a bot used it with a person's approval. */
  last?: { at: string; by: string; bot: string };
};
export type VaultAsksAnswer = {
  /** The settings can't be read: every login asks until the owner resets them. */
  unreadable: boolean;
  /** With `unreadable`: they were there and are gone. */
  missing?: boolean;
  /** By item id; an item not here doesn't ask. */
  items: Record<string, VaultAskView>;
};
