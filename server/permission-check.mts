// Whether a membership holds a permission. Until the custom roles land, the built-in roles answer: only an admin or an owner reads
// the action log. The custom roles (shared/permissions.mts) replace this file.
import type { Membership } from "./principal.mts";

export function can(membership: Pick<Membership, "role">, perm: "org.log"): boolean {
  return perm === "org.log" && (membership.role === "admin" || membership.role === "owner");
}
