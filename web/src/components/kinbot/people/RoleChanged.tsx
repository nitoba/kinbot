// "Your role changed" (board "47 · Cargos e registro · estados", "Para quem recebe o cargo"): what the person may do now that
// they couldn't, and what they can't any more, said once per device. A room given to or taken from a ready-made visitor or
// member is not a change of role. What was last seen is kept on this device, so a change made while the app was closed is told
// when it opens.
import { useEffect, useMemo, useState } from "react";
import { t } from "../../../lib/i18n";
import { permissionsOf, type SessionMembership } from "../../../lib/kinbot/people/model";
import { useMembership, usePerson } from "../../../lib/kinbot/people/personStore";
import { permissionChanges, type Names } from "../../../lib/kinbot/people/roles";
import type { Permissions } from "../../../../../shared/permissions.mts";
import { usePrivate } from "../../../lib/kinbot/people/privateChats";
import { Pill } from "../../ui";
import { useRoomNames, roleName } from "./PeopleParts";

const KEY = "kinbot.role-seen";
type Seen = { roleId: string; permissions: Permissions; names: Names };

const read = (): Record<string, Seen> => {
  try {
    return JSON.parse(localStorage.getItem(KEY) ?? "{}") as Record<string, Seen>;
  } catch {
    return {};
  }
};
const write = (key: string, seen: Seen) => {
  try {
    localStorage.setItem(KEY, JSON.stringify({ ...read(), [key]: seen }));
  } catch {
    /* only means it is said again */
  }
};

/** The role a membership is: a ready-made one by its name, a custom one also by what it allows. */
const sameRole = (seen: Seen, membership: SessionMembership) =>
  seen.roleId === (membership.roleId ?? membership.role) &&
  (membership.roleName === undefined || JSON.stringify(seen.permissions) === JSON.stringify(permissionsOf(membership)));

export function RoleChanged() {
  const person = usePerson((state) => state.person);
  const membership = useMembership();
  const roomNames = useRoomNames();
  const home = usePrivate((state) => state.home);
  const [dismissed, setDismissed] = useState(0);
  const key = person && membership ? `${person.id}:${membership.orgId}` : null;
  const names = useMemo<Names>(
    () => ({
      rooms: roomNames,
      bots: Object.fromEntries(
        (home?.organizations ?? []).flatMap((org) => org.bots.map((bot) => [bot.slug, bot.name] as const)),
      ),
    }),
    [roomNames, home],
  );
  const now = useMemo(
    () =>
      membership
        ? { roleId: membership.roleId ?? membership.role, permissions: permissionsOf(membership), names }
        : null,
    [membership, names],
  );
  // oxlint-disable-next-line react/exhaustive-effect-dependencies, react-hooks/exhaustive-deps -- read again after "Got it"
  const seen = useMemo(() => (key ? (read()[key] ?? null) : null), [key, membership, dismissed]);
  const changed = !!seen && !!membership && !sameRole(seen, membership);
  // Nothing seen yet, or nothing new: what is here now is what was seen, with the names known by then.
  useEffect(() => {
    if (key && now && !changed) write(key, now);
  }, [key, now, changed]);
  if (!changed || !key || !now || !membership || !seen) return null;
  const all: Names = {
    rooms: { ...seen.names.rooms, ...names.rooms },
    bots: { ...seen.names.bots, ...names.bots },
  };
  const { gained, lost } = permissionChanges(seen.permissions, now.permissions, all);
  const role = membership.roleName ?? roleName(membership.role);
  return (
    <div className="role-changed pop-in" role="status" data-testid="role-changed" data-kin-trusted="">
      <b>{t("roles.changed.title", { role })}</b>
      <span className="people-quiet">{t("roles.changed.in", { org: membership.name })}</span>
      {gained.length > 0 && (
        <p>
          {t("roles.changed.gained")} {gained.join(" · ")}.
        </p>
      )}
      {lost.length > 0 && (
        <p>
          {t("roles.changed.lost")} {lost.join(" · ")}.
        </p>
      )}
      <span>
        <Pill
          variant="soft"
          onClick={() => {
            write(key, now);
            setDismissed((count) => count + 1);
          }}
        >
          {t("roles.changed.ok")}
        </Pill>
      </span>
    </div>
  );
}
