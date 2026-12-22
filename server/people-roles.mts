// The custom roles of an organization as they are kept (organizations stage 4): the rows of `kinbot_role` in `account.db`
// (people-schema.mts), and what a name and a colour may be. Who may read or change them is people-store.mts's to say; every
// function here runs inside its transactions.
import { randomUUID } from "node:crypto";
import type { AccountStore } from "./account-store.mts";
import { isAvatarColor } from "../shared/avatar-color.mts";
import { noPermissions, parsePermissions, ROLE_NAME_MAX, type Permissions } from "../shared/permissions.mts";
import { cleanName } from "./room-author.mts";

export type RoleRow = {
  id: string;
  orgId: string;
  name: string;
  color: string;
  permissions: Permissions;
  version: number;
  /** Who saved it last: a person's id, or `server-owner`. */
  updatedBy: string | null;
};

type Row = Record<string, string | number | null>;

/** A stored set that can't be read allows nothing. */
function readPermissions(json: unknown): Permissions {
  try {
    const value = JSON.parse(String(json)) as unknown;
    const parsed = parsePermissions(value);
    return parsed.ok ? parsed.permissions : noPermissions();
  } catch {
    return noPermissions();
  }
}

const toRole = (row: Row): RoleRow => ({
  id: String(row.id),
  orgId: String(row.org_id),
  name: String(row.name),
  color: String(row.color),
  permissions: readPermissions(row.permissions),
  version: Number(row.version),
  updatedBy: row.updated_by === null ? null : String(row.updated_by),
});

/** The built-in roles' names, in the languages the app speaks, and the server owner's: no custom role takes one. */
const RESERVED = new Set([
  "visitor",
  "member",
  "admin",
  "owner",
  "server owner",
  "visitante",
  "membro",
  "dono",
  "dono do servidor",
]);
/** Capitals don't make a name a different one. */
export const nameKey = (name: string) => name.normalize("NFKC").toLocaleLowerCase("en");

/** The name as kept, or why it can't be. */
export function roleName(value: unknown): { name: string } | { error: "role-name" | "role-taken" } {
  const typed = typeof value === "string" ? value.trim() : "";
  const name = cleanName(typed);
  if (!name || [...typed].length > ROLE_NAME_MAX) return { error: "role-name" };
  return RESERVED.has(nameKey(name)) ? { error: "role-taken" } : { name };
}

export const isRoleColor = (value: unknown): value is string => isAvatarColor(value);

export function createRoleRows({ run, get, all }: Pick<AccountStore["internals"], "run" | "get" | "all">) {
  const find = (orgId: string, id: string): RoleRow | null => {
    const row = get<Row>("SELECT * FROM kinbot_role WHERE id = ? AND org_id = ?", id, orgId);
    return row ? toRole(row) : null;
  };
  return {
    find,
    list: (orgId: string): RoleRow[] =>
      all<Row>("SELECT * FROM kinbot_role WHERE org_id = ? ORDER BY name_key", orgId).map(toRole),
    everywhere: (): RoleRow[] => all<Row>("SELECT * FROM kinbot_role").map(toRole),
    named: (orgId: string, name: string, except: string | null): boolean =>
      Boolean(
        get(
          "SELECT 1 FROM kinbot_role WHERE org_id = ? AND name_key = ? AND id IS NOT ?",
          orgId,
          nameKey(name),
          except,
        ),
      ),
    insert(
      orgId: string,
      role: { name: string; color: string; permissions: Permissions },
      by: string,
      at: number,
    ): RoleRow {
      const id = randomUUID();
      run(
        `INSERT INTO kinbot_role (id, org_id, name, name_key, color, permissions, version, updated_by, updated_at, created_at)
         VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?, ?)`,
        id,
        orgId,
        role.name,
        nameKey(role.name),
        role.color,
        JSON.stringify(role.permissions),
        by,
        at,
        at,
      );
      return find(orgId, id)!;
    },
    save(role: RoleRow, by: string | null, at: number): void {
      run(
        "UPDATE kinbot_role SET name = ?, name_key = ?, color = ?, permissions = ?, version = ?, updated_by = ?, updated_at = ? WHERE id = ?",
        role.name,
        nameKey(role.name),
        role.color,
        JSON.stringify(role.permissions),
        role.version,
        by,
        at,
        role.id,
      );
    },
    remove(id: string): void {
      run("DELETE FROM kinbot_role WHERE id = ?", id);
    },
    removeOrganization(orgId: string): void {
      run("DELETE FROM kinbot_role WHERE org_id = ?", orgId);
    },
  };
}
export type RoleRows = ReturnType<typeof createRoleRows>;
