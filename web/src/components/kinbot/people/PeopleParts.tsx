// The small pieces the people's screens share: a person's badge, the mark of the server's owner, a role's name, and the names
// of the rooms (the people's list says which rooms a person was given, by id).
import { clsx } from "clsx";
import { useMemo } from "react";
import { CrownIcon } from "../../../icons";
import { t } from "../../../lib/i18n";
import { roleLabel, summaryOf, type Names } from "../../../lib/kinbot/people/roles";
import { colorHex } from "../../../../../shared/avatar-color.mts";
import type { RoleView } from "../../../../../shared/people.mts";
import type { Role } from "../../../lib/kinbot/people/model";
import { useApp } from "../../../store";
import { Badge } from "../account/SignIn";

export { Badge as PersonBadge };

/** The server's owner, wherever they are named: the crown and the words, so nobody takes the name of the owner. */
export function OwnerMark({ className }: { className?: string }) {
  return (
    <span className={clsx("people-owner-mark", className)} title={t("people.serverOwner.hint")}>
      <CrownIcon size={11} aria-hidden="true" />
      {t("people.serverOwner")}
    </span>
  );
}

export const roleName = (role: Role) => t(`people.role.${role}` as "people.role.member");

/** Room names by id, of every room this device lists (the ones of the organization in view and the others). */
export function useRoomNames(): Record<string, string> {
  const rooms = useApp((state) => state.allRooms);
  return useMemo(() => Object.fromEntries(Object.values(rooms).map((room) => [room.id, room.name])), [rooms]);
}

/** A role in a menu: its colour, its name and what it lets them do. */
export function RoleOption({ role, names }: { role: RoleView; names: Names }) {
  return (
    <span className="role-option">
      <span
        className="role-dot"
        style={role.builtIn ? undefined : { background: colorHex(role.color) }}
        aria-hidden="true"
      />
      <span>
        <b>{roleLabel(role)}</b>
        <span>{summaryOf(role, names)}</span>
      </span>
    </span>
  );
}
