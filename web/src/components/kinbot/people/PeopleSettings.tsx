// Settings › People (board "45 · Configurações · Pessoas" and its states): who is in the organization in view and what each may do,
// the invites that still wait, and the three things an owner or admin does about a person (their role, removing them,
// a link for a new password). Only the Owner and the Admins have it: for anyone else the address is "Not found".
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { EllipsisIcon, KeyRoundIcon, SearchIcon, TrashIcon, UserPlusIcon, UsersIcon } from "../../../icons";
import { fmt, t } from "../../../lib/i18n";
import { Addresses } from "../Addresses";
import {
  lastOwner,
  mayManagePeople,
  mayRemove,
  orderPeople,
  permissionsOf,
  roleLock,
  rolesOffered,
  roomsSummary,
  searchPeople,
  type PersonView,
  type Role,
} from "../../../lib/kinbot/people/model";
import { PeopleApiError, peopleApi, peopleErrorText, type MadeInvite } from "../../../lib/kinbot/people/peopleApi";
import { useMembership, useMyRole, usePerson } from "../../../lib/kinbot/people/personStore";
import { roleLabel, type Names } from "../../../lib/kinbot/people/roles";
import { useOrganizations } from "../../../lib/kinbot/organizations";
import { agoText } from "../../../lib/kinbot/account/accountModel";
import type { InviteView, RolesView, RoleView } from "../../../../../shared/people.mts";
import { toast } from "../../../store";
import { Menu, Modal, Pill } from "../../ui";
import { ModalFooter } from "../ModalFooter";
import { Select } from "../Select";
import { CommandBox } from "../account/AccountFields";
import { BoneRows, Empty, ErrorNote, Loading, Note, SectionHead } from "../finish";
import { InviteSheet } from "./InviteSheet";
import { Target } from "../SettingRows";
import { OwnerMark, PersonBadge, RoleOption, roleName, useRoomNames } from "./PeopleParts";
import { PrivateRulesSection } from "./PrivateRules";

const FIRST = 6;

export function PeopleSection() {
  const orgId = useOrganizations((state) => state.current);
  const list = useOrganizations((state) => state.list);
  const asPerson = usePerson((state) => state.person !== null);
  const personRole = useMyRole();
  const membership = useMembership();
  const role: Role | null = asPerson ? personRole : "owner";
  const may = asPerson ? !!membership && permissionsOf(membership).org.people : mayManagePeople(role);
  if (!orgId || !may) return <NotAllowed />;
  const name = list?.find((org) => org.id === orgId)?.name ?? "";
  // The private chats' switches are the organization's settings, which a role that manages people may lack.
  // Somebody whose role has Settings finds them in Settings › Organization.
  const privateRules = !asPerson;
  return <People key={orgId} orgId={orgId} orgName={name} actor={role} privateRules={privateRules} />;
}

/** Not an admin: the page is not there for them, as it is not for an address nobody has. */
function NotAllowed() {
  return <Empty title={t("people.notFound.title")}>{t("people.notFound.text")}</Empty>;
}

type Busy = { id: string; what: "role" | "remove" | "reset" | "cancel" | "renew" } | null;

function People({
  orgId,
  orgName,
  actor,
  privateRules,
}: {
  orgId: string;
  orgName: string;
  actor: Role | null;
  privateRules: boolean;
}) {
  const names = useRoomNames();
  const [people, setPeople] = useState<PersonView[] | null>(null);
  const [invites, setInvites] = useState<InviteView[] | null>(null);
  const [roles, setRoles] = useState<RolesView | null>(null);
  const [failed, setFailed] = useState(false);
  const [refreshing, setRefreshing] = useState(true);
  const [query, setQuery] = useState("");
  const [all, setAll] = useState(false);
  const [sheet, setSheet] = useState<false | { made?: MadeInvite & { names: string[] } }>(false);
  const [removing, setRemoving] = useState<PersonView | null>(null);
  const [reset, setReset] = useState<PersonView | null>(null);
  const [cancel, setCancel] = useState<InviteView | null>(null);
  const [busy, setBusy] = useState<Busy>(null);
  const [said, setSaid] = useState<string | null>(null);
  const [changed, setChanged] = useState<string | null>(null);
  const reading = useRef(0);

  /** Reads the people and the invites. `live` says whether the page that asked is still there: an answer from an older ask is dropped. */
  const fetchAll = useCallback(
    async (live: () => boolean) => {
      const mine = ++reading.current;
      try {
        // Without the roles (a gateway from before them) the menus offer the built-in ones.
        const [next, pending, found] = await Promise.all([
          peopleApi.people(orgId),
          peopleApi.invites(orgId),
          peopleApi.roles(orgId).catch(() => null),
        ]);
        if (mine !== reading.current || !live()) return;
        setPeople(next);
        setInvites(pending);
        setRoles(found && Array.isArray(found.roles) ? found : null);
        setFailed(false);
      } catch {
        if (mine === reading.current && live()) setFailed(true);
      } finally {
        if (mine === reading.current && live()) setRefreshing(false);
      }
    },
    [orgId],
  );
  useEffect(() => {
    let live = true;
    // oxlint-disable-next-line react/set-state-in-effect -- it sets state only once the gateway has answered
    void fetchAll(() => live);
    return () => {
      live = false;
    };
  }, [fetchAll]);
  /** Reads them again (after something changed, or "Try again"): "Updating…" shows beside the title meanwhile. */
  const read = useCallback(() => {
    setRefreshing(true);
    return fetchAll(() => true);
  }, [fetchAll]);
  useEffect(() => {
    if (!changed) return;
    const timer = window.setTimeout(() => setChanged(null), 5_000);
    return () => window.clearTimeout(timer);
  }, [changed]);

  const ordered = useMemo(() => orderPeople(people ?? []), [people]);
  const found = useMemo(() => searchPeople(ordered, query), [ordered, query]);
  const shown = query || all ? found : found.slice(0, FIRST);
  const alone = people !== null && people.length <= 1 && (invites?.length ?? 0) === 0;

  /** A refusal because someone else already did it reads as that, not as an error. */
  const refused = (error: unknown, already: string) => {
    if ((error as PeopleApiError).code === "not-found") {
      setSaid(already);
      void read();
    } else setSaid(peopleErrorText(error));
  };

  const roleById = useMemo(() => new Map((roles?.roles ?? []).map((role) => [role.id, role])), [roles]);
  const ruleNames = useMemo<Names>(
    () => ({
      rooms: { ...names, ...Object.fromEntries((roles?.rooms ?? []).map((room) => [room.id, room.name])) },
      bots: Object.fromEntries((roles?.bots ?? []).map((bot) => [bot.slug, bot.name])),
    }),
    [names, roles],
  );
  /** A role's name in a list: its own for a custom one. */
  const labelOfRole = (id: string | undefined, fallback: Role) => {
    const known = id ? roleById.get(id) : undefined;
    return known ? roleLabel(known) : roleName(fallback);
  };

  const change = async (person: PersonView, roleId: string) => {
    if (roleId === (person.roleId ?? person.role)) return;
    setBusy({ id: person.id, what: "role" });
    setSaid(null);
    try {
      const builtIn = ["visitor", "member", "admin", "owner"].includes(roleId);
      const next = await peopleApi.changePerson(orgId, person.id, builtIn ? { role: roleId as Role } : { roleId });
      setPeople((was) => was?.map((entry) => (entry.id === next.id ? next : entry)) ?? was);
      setChanged(t("people.changedNow", { name: person.name }));
    } catch (error) {
      refused(error, t("people.already.gone", { name: person.name }));
      void read();
    } finally {
      setBusy(null);
    }
  };

  const remove = async () => {
    if (!removing) return;
    const person = removing;
    setBusy({ id: person.id, what: "remove" });
    try {
      await peopleApi.removePerson(orgId, person.id);
      setPeople((was) => was?.filter((entry) => entry.id !== person.id) ?? was);
      toast(t("people.removed", { name: person.name }));
    } catch (error) {
      refused(error, t("people.already.removed", { name: person.name }));
    } finally {
      setBusy(null);
      setRemoving(null);
    }
  };

  const cancelInvite = async () => {
    if (!cancel) return;
    const invite = cancel;
    setBusy({ id: invite.id, what: "cancel" });
    try {
      await peopleApi.cancelInvite(orgId, invite.id);
      setInvites((was) => was?.filter((entry) => entry.id !== invite.id) ?? was);
    } catch (error) {
      refused(error, t("people.invite.already.gone"));
    } finally {
      setBusy(null);
      setCancel(null);
    }
  };

  const renew = async (invite: InviteView) => {
    setBusy({ id: invite.id, what: "renew" });
    setSaid(null);
    try {
      const made = await peopleApi.renewInvite(orgId, invite.id);
      const everyRoom = invite.everyRoom ?? invite.role === "admin";
      setSheet({ made: { ...made, names: everyRoom ? [] : invite.rooms.map((id) => names[id] ?? id) } });
      void read();
    } catch (error) {
      refused(error, t("people.invite.already.gone"));
    } finally {
      setBusy(null);
    }
  };

  return (
    <Target id="people.list" className="people-set">
      <div className="people-toolbar">
        <label className="people-search">
          <SearchIcon size={15} aria-hidden="true" />
          <input
            type="search"
            value={query}
            placeholder={t("people.search")}
            aria-label={t("people.search")}
            onChange={(event) => setQuery(event.target.value)}
          />
        </label>
        <Target id="people.invite">
          <Pill onClick={() => setSheet({})}>
            <UserPlusIcon size={15} aria-hidden="true" />
            {t("people.invite")}
          </Pill>
        </Target>
      </div>

      {said && (
        <Note tone="warn" role="status">
          {said}
        </Note>
      )}

      <section className="people-block" aria-label={t("people.inOrg.title", { count: people?.length ?? 0 })}>
        <SectionHead
          title={
            <>
              {t("people.inOrg.title", { count: people?.length ?? 0 })}
              {refreshing && people && (
                <span className="people-updating" role="status">
                  {t("people.updating")}
                </span>
              )}
            </>
          }
          hint={t("people.inOrg.hint")}
        />
        {failed && !people ? (
          <ErrorNote title={t("people.failed.title")} onRetry={() => void read()} retry={t("people.tryAgain")}>
            {t("people.failed.text")}
          </ErrorNote>
        ) : (
          <Loading
            loading={people === null}
            skeleton={<BoneRows rows={6} lead="face" end={90} />}
            label={t("people.loading")}
          >
            {alone ? (
              <Empty
                title={t("people.alone.title")}
                action={<Pill onClick={() => setSheet({})}>{t("people.invite")}</Pill>}
              >
                {t("people.alone.text")}
              </Empty>
            ) : found.length === 0 ? (
              <Empty
                mood="curious"
                title={t("people.noMatch", { query: query.trim() })}
                action={
                  <Pill variant="soft" onClick={() => setQuery("")}>
                    {t("people.clearSearch")}
                  </Pill>
                }
              />
            ) : (
              <>
                <ul className="people-list">
                  {shown.map((person) => (
                    <PersonRow
                      key={person.id}
                      person={person}
                      actor={actor}
                      people={people ?? []}
                      names={names}
                      roles={roles?.roles ?? null}
                      ruleNames={ruleNames}
                      busy={busy?.id === person.id ? busy.what : null}
                      onRole={(roleId) => void change(person, roleId)}
                      onRemove={() => setRemoving(person)}
                      onReset={() => setReset(person)}
                    />
                  ))}
                </ul>
                {!query && !all && found.length > FIRST && (
                  <button type="button" className="people-more" onClick={() => setAll(true)}>
                    {t("people.showAll", { count: found.length })}
                  </button>
                )}
              </>
            )}
          </Loading>
        )}
        {failed && people && (
          <ErrorNote title={t("people.failed.title")} onRetry={() => void read()} retry={t("people.tryAgain")}>
            {t("people.failed.text")}
          </ErrorNote>
        )}
        <p className="people-live" role="status">
          {changed}
        </p>
      </section>

      {invites && invites.length > 0 && (
        <section className="people-block" aria-label={t("people.pending.title", { count: invites.length })}>
          <SectionHead title={t("people.pending.title", { count: invites.length })} />
          <ul className="people-list" data-kind="invites">
            {invites.map((invite) => (
              <li key={invite.id} className="people-invite-row" data-state={invite.state}>
                <span className="people-invite-icon" aria-hidden="true">
                  <UsersIcon size={16} />
                </span>
                <span className="people-row-copy">
                  <b>
                    {labelOfRole(invite.roleId, invite.role)} ·{" "}
                    {(invite.everyRoom ?? invite.role === "admin")
                      ? t("people.allRooms")
                      : roomsSummary(invite.rooms, names, 99).names.join(", ") || t("people.noRoomsYet")}
                  </b>
                  <span>
                    {invite.state === "pending"
                      ? t("people.pending.valid", {
                          date: fmt.date(new Date(invite.expiresAt), "monthDay"),
                          left: invite.usesLeft,
                          uses: invite.uses,
                        })
                      : invite.state === "expired"
                        ? t("people.pending.expired", { date: fmt.date(new Date(invite.expiresAt), "monthDay") })
                        : invite.state === "used-up"
                          ? t("people.pending.usedUp")
                          : t("people.pending.cancelled")}
                    {" · "}
                    {t("people.pending.by", { name: invite.createdBy })}
                  </span>
                </span>
                {/* A link that gives more than the one looking may give is theirs to look at, not to renew or cancel. */}
                {invite.manageable !== false && (
                  <span className="people-row-actions">
                    <Pill
                      variant="soft"
                      loading={busy?.id === invite.id && busy.what === "renew"}
                      onClick={() => void renew(invite)}
                      title={invite.state === "pending" ? t("people.pending.newLink.hint") : undefined}
                    >
                      {invite.state === "pending" ? t("people.pending.newLink") : t("people.pending.renew")}
                    </Pill>
                    {invite.state === "pending" && (
                      <Pill variant="ghost" onClick={() => setCancel(invite)}>
                        {t("people.pending.cancel")}
                      </Pill>
                    )}
                  </span>
                )}
              </li>
            ))}
          </ul>
        </section>
      )}

      {sheet && (
        <InviteSheet
          orgId={orgId}
          orgName={orgName}
          actor={actor}
          roles={roles?.roles ?? null}
          ruleNames={ruleNames}
          {...(sheet.made ? { made: sheet.made } : {})}
          onClose={() => setSheet(false)}
          onChanged={() => void read()}
        />
      )}

      {removing && (
        <Modal
          title={t("people.remove.title", { name: removing.name })}
          onClose={() => setRemoving(null)}
          className="w-[440px] max-w-full"
          label={t("people.remove.title", { name: removing.name })}
        >
          <div className="people-sheet-body">
            <p className="people-text">{t("people.remove.text")}</p>
          </div>
          <ModalFooter>
            <Pill variant="soft" onClick={() => setRemoving(null)} disabled={busy?.what === "remove"}>
              {t("words.cancel")}
            </Pill>
            <Pill variant="danger" loading={busy?.what === "remove"} onClick={() => void remove()}>
              {t("people.remove.confirm")}
            </Pill>
          </ModalFooter>
        </Modal>
      )}

      {cancel && (
        <Modal
          title={t("people.invite.cancel.title")}
          onClose={() => setCancel(null)}
          className="w-[440px] max-w-full"
          label={t("people.invite.cancel.title")}
        >
          <div className="people-sheet-body">
            <p className="people-text">{t("people.invite.cancel.text")}</p>
          </div>
          <ModalFooter>
            <Pill variant="soft" onClick={() => setCancel(null)} disabled={busy?.what === "cancel"}>
              {t("people.invite.cancel.back")}
            </Pill>
            <Pill variant="danger" loading={busy?.what === "cancel"} onClick={() => void cancelInvite()}>
              {t("people.invite.cancel.confirm")}
            </Pill>
          </ModalFooter>
        </Modal>
      )}

      {reset && <PasswordLink orgId={orgId} person={reset} onClose={() => setReset(null)} />}
      {privateRules && <PrivateRulesSection orgId={orgId} />}
    </Target>
  );
}

function PersonRow({
  person,
  actor,
  people,
  names,
  roles,
  ruleNames,
  busy,
  onRole,
  onRemove,
  onReset,
}: {
  person: PersonView;
  actor: Role | null;
  people: readonly PersonView[];
  names: Record<string, string>;
  /** The organization's roles with what the one looking may give; null when the gateway has none to say. */
  roles: readonly RoleView[] | null;
  ruleNames: Names;
  busy: NonNullable<Busy>["what"] | null;
  onRole: (roleId: string) => void;
  onRemove: () => void;
  onReset: () => void;
}) {
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  const roleId = person.roleId ?? person.role;
  const own = roles?.find((role) => role.id === roleId);
  // With the roles known, what the one looking may give says it all; an admin's or owner's place is locked as before.
  const lock = !roles
    ? roleLock(actor, person)
    : person.you
      ? "you"
      : person.serverOwner
        ? "server-owner"
        : (own && !own.assignable) || person.manageable === false
          ? person.role === "admin" || person.role === "owner"
            ? "admin"
            : "above"
          : null;
  const offered = !roles
    ? rolesOffered(actor, person).map((role) => ({ value: role as string, label: roleName(role) }))
    : lock
      ? []
      : roles
          .filter((role) => role.assignable)
          .map((role) => ({
            value: role.id,
            label: <RoleOption role={role} names={ruleNames} />,
            text: roleLabel(role),
            ...(roles.some((each) => !each.builtIn)
              ? { group: t(role.builtIn ? "roles.builtIn.title" : "roles.custom.title") }
              : {}),
          }));
  const last = lastOwner(people, person);
  const everyRoom = person.everyRoom ?? (person.role === "admin" || person.role === "owner");
  const label = own ? roleLabel(own) : roleName(person.role);
  const rooms = roomsSummary(person.rooms, names);
  const why = lock ? t(`people.lock.${lock}` as "people.lock.you") : last ? t("people.lock.lastOwner") : null;
  const canReset = !person.you && !person.serverOwner && lock !== "admin" && lock !== "above";
  const items = [
    ...(canReset ? [{ label: t("people.menu.reset"), icon: <KeyRoundIcon size={15} />, onSelect: onReset }] : []),
    ...((roles ? !lock : mayRemove(actor, person)) && !last
      ? [{ label: t("people.menu.remove"), icon: <TrashIcon size={15} />, danger: true, onSelect: onRemove }]
      : []),
  ];
  return (
    <li className="people-row" data-you={person.you || undefined} data-busy={busy ? "" : undefined}>
      <PersonBadge name={person.name} color={person.color} size={40} />
      <span className="people-row-copy">
        <b>
          <span className="people-name">{person.name}</span>
          {person.you && <span className="people-you">{t("words.you")}</span>}
          {person.serverOwner && <OwnerMark />}
        </b>
        <span title={person.email}>
          <Addresses text={person.email} />
        </span>
      </span>
      <span className="people-row-rooms">
        <span>
          {everyRoom
            ? t("people.allRooms")
            : rooms.total === 0
              ? t("people.noRoomsYet")
              : `${rooms.names.join(", ")}${rooms.more ? ` +${rooms.more}` : ""}`}
        </span>
        <span className="people-quiet">
          {person.joinedAt ? t("people.joined", { ago: agoText(person.joinedAt) }) : t("people.neverEntered")}
        </span>
      </span>
      <span className="people-row-role" title={why ?? undefined}>
        {offered.length > 0 && !last ? (
          <Select
            value={roleId}
            onChange={onRole}
            aria-label={t("people.role.of", { name: person.name })}
            disabled={busy === "role"}
            popupClassName="role-pick"
            options={offered}
          />
        ) : (
          <span className="people-role-fixed" aria-label={`${t("people.role.of", { name: person.name })}: ${label}`}>
            {label}
          </span>
        )}
      </span>
      <span className="people-row-more">
        {items.length > 0 && (
          <button
            type="button"
            className="people-more-btn"
            aria-label={t("words.optionsFor", { name: person.name })}
            aria-haspopup="menu"
            onClick={(event) => {
              const box = event.currentTarget.getBoundingClientRect();
              setMenu({ x: box.right - 200, y: box.bottom + 4 });
            }}
          >
            <EllipsisIcon size={17} aria-hidden="true" />
          </button>
        )}
        {menu && <Menu {...menu} items={items} onClose={() => setMenu(null)} />}
      </span>
      {last && (
        <p className="people-row-note" role="note">
          {t("people.lastOwner.text")}
        </p>
      )}
    </li>
  );
}

/** "A new password for Ana": the link an admin gives, shown once, good for a day and one use. */
function PasswordLink({ orgId, person, onClose }: { orgId: string; person: PersonView; onClose: () => void }) {
  const [state, setState] = useState<{ link: string; expiresAt: string } | { error: PeopleApiError } | null>(null);
  const started = useRef(false);
  const make = useCallback(() => {
    setState(null);
    peopleApi.passwordLink(orgId, person.id).then(setState, (error: PeopleApiError) => setState({ error }));
  }, [orgId, person.id]);
  useEffect(() => {
    if (started.current) return;
    started.current = true;
    make();
  }, [make]);
  return (
    <Modal
      title={t("people.reset.title", { name: person.name })}
      onClose={onClose}
      className="w-[480px] max-w-full"
      label={t("people.reset.title", { name: person.name })}
    >
      <div className="people-sheet-body">
        {state === null ? (
          <p className="people-quiet" role="status">
            {t("people.reset.making")}
          </p>
        ) : "error" in state ? (
          <ErrorNote title={t("people.reset.failed")} onRetry={make} retry={t("people.tryAgain")}>
            {peopleErrorText(state.error)}
          </ErrorNote>
        ) : (
          <>
            <p className="people-text">{t("people.reset.text", { name: person.name })}</p>
            <CommandBox command={state.link} label={t("people.reset.link")} />
            <p className="people-quiet">
              {t("people.reset.until", { date: fmt.date(new Date(state.expiresAt), "dateTime") })}
            </p>
          </>
        )}
      </div>
      <ModalFooter>
        <Pill onClick={onClose}>{t("people.done")}</Pill>
      </ModalFooter>
    </Modal>
  );
}
