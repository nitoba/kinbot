// The one question the server asks of a membership (organizations stage 4): may its role do this? A built-in role answers with
// its fixed permissions (the rooms given to the person for a visitor or member), a custom role with its own
// (shared/permissions.mts).
import { allows, effectivePermissions, type Held, type Perm } from "../shared/permissions.mts";

/**
 * Whether the membership's role has `perm`: at all, or (a room's or bot's, with `resource`) for that one. No membership, no
 * permission.
 */
export function can(membership: Held | null | undefined, perm: Perm, resource?: string): boolean {
  return Boolean(membership) && allows(effectivePermissions(membership!), perm, resource);
}
