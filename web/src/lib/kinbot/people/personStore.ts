// Who the page is, when it runs as a person (organizations stage 2): the session's `person` with the organizations they are in,
// and the word they were given when their access was taken away. The glue that reads the session again is in
// store/personSlice.ts; this is only the state and what is decided from it.
import { create } from "zustand";
import { useAccount } from "../account/accountStore.ts";
import { useOrganizations } from "../organizations.ts";
import {
  type PersonSection,
  type PersonSession,
  type Role,
  type SessionMembership,
  permissionsOf,
  personSettingsSections,
  roleIn,
} from "./model.ts";

/** Why the app shows a screen of "your access ended" in place of what the person was doing. */
export type AccessNotice =
  /** Taken out of an organization while the session goes on (`stays`: another one they still have). */
  | { kind: "org"; orgName: string; stays: { orgId: string; name: string } | null }
  /** The session itself ended: it was their last organization. */
  | { kind: "ended"; orgName: string }
  /** An account with no organization (their access was taken away, then they signed in again): nothing is theirs to open. */
  | { kind: "none" }
  /** One room taken away while they looked at it (`next`: another room they still have, in the same organization). */
  | { kind: "room"; roomName: string; next: { id: string; name: string } | null };

type PersonState = {
  /** Null for the server's owner (and before the session answered). */
  person: (PersonSession & { memberships: SessionMembership[] }) | null;
  access: AccessNotice | null;
};

export const usePerson = create<PersonState>(() => ({ person: null, access: null }));

export const personState = () => usePerson.getState();

/** The organization this tab is in: the one the switcher chose, or the first they have. */
export function currentMembership(state = usePerson.getState(), orgState = useOrganizations.getState()) {
  const memberships = state.person?.memberships ?? [];
  return memberships.find((membership) => membership.orgId === orgState.current) ?? memberships[0] ?? null;
}

/** The role in the organization in view; null for the server's owner (who is everything) and before the session. */
export function useMyRole(): Role | null {
  const person = usePerson((state) => state.person);
  const current = useOrganizations((state) => state.current);
  return person ? roleIn(person.memberships, current ?? person.memberships[0]?.orgId) : null;
}

export function useMembership(): SessionMembership | null {
  const person = usePerson((state) => state.person);
  const current = useOrganizations((state) => state.current);
  return person ? (person.memberships.find((entry) => entry.orgId === current) ?? person.memberships[0] ?? null) : null;
}

/** Whether the one looking has a section of Settings: the server's owner every one, a person what their role opens. */
export function useMayOpenSection(section: PersonSection): boolean {
  const person = usePerson((state) => state.person);
  const membership = useMembership();
  return !person || (membership !== null && personSettingsSections(permissionsOf(membership)).includes(section));
}

/** The one looking: a person's id, or the account's (the owner's), for "You" on a message. */
export function useMe(): string | null {
  const person = usePerson((state) => state.person?.id ?? null);
  const account = useAccount((state) => state.state?.person?.id ?? state.details?.person.id ?? null);
  return person ?? account;
}

export function resetPersonForTest() {
  usePerson.setState({ person: null, access: null });
}
