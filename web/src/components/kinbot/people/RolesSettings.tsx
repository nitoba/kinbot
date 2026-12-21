// Settings › Roles (board "47 · Configurações · Cargos" and "47 · Cargos e registro · estados"): the organization's own roles
// and the four ready-made ones, each in plain words with how many have it; a new one starts from any of them; one in use is
// deleted by saying which role its people get. Only for who manages people: for anyone else the address is "Not found".
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { CrownIcon, PlusIcon, UsersIcon } from "../../../icons";
import { t } from "../../../lib/i18n";
import { useOrganizations } from "../../../lib/kinbot/organizations";
import { permissionsOf } from "../../../lib/kinbot/people/model";
import { peopleApi, PeopleApiError, peopleErrorText } from "../../../lib/kinbot/people/peopleApi";
import { useMembership, usePerson } from "../../../lib/kinbot/people/personStore";
import { draftFrom, draftOf, roleLabel, summaryOf, type Draft, type Names } from "../../../lib/kinbot/people/roles";
import { colorHex } from "../../../../../shared/avatar-color.mts";
import type { PersonView, RolesView, RoleView } from "../../../../../shared/people.mts";
import { toast } from "../../../store";
import { Modal, Pill } from "../../ui";
import { BoneRows, Empty, ErrorNote, Loading, Note, Row, Rows, Section } from "../finish";
import { ModalFooter } from "../ModalFooter";
import { Select } from "../Select";
import { Target } from "../SettingRows";
import { useRoomNames } from "./PeopleParts";
import { RoleEditor } from "./RoleEditor";

export function RolesSection() {
  const orgId = useOrganizations((state) => state.current);
  const asPerson = usePerson((state) => state.person !== null);
  const membership = useMembership();
  const may = asPerson ? !!membership && permissionsOf(membership).org.people : true;
  if (!orgId || !may) return <Empty title={t("people.notFound.title")}>{t("people.notFound.text")}</Empty>;
  return <Roles key={orgId} orgId={orgId} />;
}

/** A role's mark: its colour, and a crown for a ready-made one. */
function RoleTile({ role }: { role: RoleView }) {
  return (
    <span
      className="role-tile"
      data-built-in={role.builtIn ? "" : undefined}
      style={role.builtIn ? undefined : { background: colorHex(role.color) }}
      aria-hidden="true"
    >
      {role.builtIn ? <CrownIcon size={16} /> : <UsersIcon size={16} />}
    </span>
  );
}

type Editing = { role: RoleView | null; draft: Draft; key: number };

function Roles({ orgId }: { orgId: string }) {
  const roomNames = useRoomNames();
  const [view, setView] = useState<RolesView | null>(null);
  const [failed, setFailed] = useState(false);
  const [editing, setEditing] = useState<Editing | null>(null);
  const [starting, setStarting] = useState(false);
  const [deleting, setDeleting] = useState<RoleView | null>(null);
  const reading = useRef(0);
  const opened = useRef(0);

  /** Reads the roles; an answer from an older ask is dropped. */
  const read = useCallback(async () => {
    const mine = ++reading.current;
    try {
      const next = await peopleApi.roles(orgId);
      if (mine !== reading.current) return;
      setView(next);
      setFailed(false);
    } catch {
      if (mine === reading.current) setFailed(true);
    }
  }, [orgId]);
  useEffect(() => {
    // oxlint-disable-next-line react/set-state-in-effect -- it sets state only once the gateway has answered
    void read();
  }, [read]);

  const names = useMemo<Names>(
    () => ({
      rooms: { ...roomNames, ...Object.fromEntries((view?.rooms ?? []).map((room) => [room.id, room.name])) },
      bots: Object.fromEntries((view?.bots ?? []).map((bot) => [bot.slug, bot.name])),
    }),
    [roomNames, view],
  );

  const open = (role: RoleView | null, draft: Draft) => setEditing({ role, draft, key: ++opened.current });
  const startFrom = (from: RoleView | null) => {
    setStarting(false);
    const name = from && !from.builtIn ? t("roles.copyName", { name: from.name }) : "";
    open(null, draftFrom(from, view!.mine, name.slice(0, 40)));
  };
  const close = () => {
    setEditing(null);
    void read();
  };

  const custom = view?.roles.filter((role) => !role.builtIn) ?? [];
  const builtIn = view?.roles.filter((role) => role.builtIn) ?? [];
  const row = (role: RoleView) => (
    <Row
      key={role.id}
      lead={<RoleTile role={role} />}
      title={
        <>
          {roleLabel(role)}
          {role.builtIn && <span className="role-ready">{t("roles.ready")}</span>}
        </>
      }
      detail={summaryOf(role, names)}
      end={<span className="role-count">{t("roles.people", { count: role.people })}</span>}
      onClick={() => open(role, draftOf(role))}
    />
  );

  return (
    <Target id="roles.list" className="people-set">
      {editing && view ? (
        <RoleEditor
          key={editing.key}
          orgId={orgId}
          view={view}
          names={names}
          role={editing.role}
          initial={editing.draft}
          onBack={close}
          onSaved={close}
          onDelete={setDeleting}
          onCopy={startFrom}
        />
      ) : failed && !view ? (
        <ErrorNote title={t("roles.failed.title")} onRetry={() => void read()} retry={t("people.tryAgain")}>
          {t("people.failed.text")}
        </ErrorNote>
      ) : (
        <Loading
          loading={view === null}
          skeleton={<BoneRows rows={5} lead="face" end={70} />}
          label={t("roles.loading")}
        >
          <div className="role-new">
            <Pill onClick={() => setStarting(true)}>
              <PlusIcon size={15} aria-hidden="true" />
              {t("roles.new")}
            </Pill>
          </div>
          {custom.length > 0 ? (
            <Section title={t("roles.custom.title")}>
              <Rows>{custom.map(row)}</Rows>
            </Section>
          ) : (
            <Empty
              title={t("roles.empty.title")}
              action={<Pill onClick={() => setStarting(true)}>{t("roles.new")}</Pill>}
            >
              {t("roles.empty.text")}
            </Empty>
          )}
          <Section title={t("roles.builtIn.title")} hint={t("roles.builtIn.hint")}>
            <Rows>{builtIn.map(row)}</Rows>
          </Section>
          <Note tone="info" icon={null}>
            {t("roles.locked")}
          </Note>
        </Loading>
      )}

      {starting && view && (
        <Modal
          title={t("roles.start.title")}
          label={t("roles.start.title")}
          onClose={() => setStarting(false)}
          className="w-[440px] max-w-full"
        >
          <div className="people-sheet-body">
            <p className="people-text">{t("roles.start.text")}</p>
            <Rows>
              {[...custom, ...builtIn.filter((role) => role.builtIn !== "owner")].map((role) => (
                <Row
                  key={role.id}
                  lead={<RoleTile role={role} />}
                  title={roleLabel(role)}
                  detail={summaryOf(role, names)}
                  onClick={() => startFrom(role)}
                />
              ))}
              <Row title={t("roles.start.blank")} detail={t("roles.start.blankHint")} onClick={() => startFrom(null)} />
            </Rows>
          </div>
        </Modal>
      )}

      {deleting && view && (
        <DeleteRole
          orgId={orgId}
          role={deleting}
          roles={view.roles}
          onClose={() => setDeleting(null)}
          onDeleted={() => {
            setDeleting(null);
            toast(t("roles.deleted"));
            close();
          }}
        />
      )}
    </Target>
  );
}

/** "Delete the role Junior finance?": while people or invites have it, which role they get instead, all at once. */
function DeleteRole({
  orgId,
  role,
  roles,
  onClose,
  onDeleted,
}: {
  orgId: string;
  role: RoleView;
  roles: readonly RoleView[];
  onClose: () => void;
  onDeleted: () => void;
}) {
  const inUse = role.people > 0 || role.invites > 0;
  const choices = roles.filter(
    (one) => one.id !== role.id && one.assignable && (role.invites === 0 || one.builtIn !== "owner"),
  );
  const [to, setTo] = useState(() => choices.find((one) => one.builtIn === "member")?.id ?? choices[0]?.id ?? "");
  const [holders, setHolders] = useState<PersonView[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<PeopleApiError | null>(null);
  useEffect(() => {
    if (!role.people) return;
    let live = true;
    peopleApi.people(orgId).then(
      (people) => live && setHolders(people.filter((person) => person.roleId === role.id)),
      () => {},
    );
    return () => {
      live = false;
    };
  }, [orgId, role]);
  const target = roles.find((one) => one.id === to);
  const title = t("roles.delete.title", { name: role.name });
  const remove = async () => {
    setBusy(true);
    setError(null);
    try {
      await peopleApi.deleteRole(orgId, role.id, inUse ? to : undefined);
      onDeleted();
    } catch (cause) {
      setError(cause as PeopleApiError);
      setBusy(false);
    }
  };
  return (
    <Modal title={title} label={title} onClose={onClose} className="w-[480px] max-w-full">
      <div className="people-sheet-body">
        <p className="people-text">
          {!inUse
            ? t("roles.delete.nobody")
            : role.people > 0
              ? t("roles.delete.people", {
                  count: role.people,
                  names: holders.map((person) => person.name).join(", ") || "…",
                })
              : t("roles.delete.invitesOnly", { count: role.invites })}
        </p>
        {inUse && (
          <Select
            value={to}
            onChange={setTo}
            aria-label={t("roles.delete.to")}
            options={choices.map((one) => ({ value: one.id, label: roleLabel(one) }))}
          />
        )}
        {inUse && role.invites > 0 && target && (
          <p className="people-quiet">{t("roles.delete.invites", { role: roleLabel(target) })}</p>
        )}
        {error && <Note tone="danger" title={peopleErrorText(error)} />}
      </div>
      <ModalFooter>
        <Pill variant="soft" onClick={onClose} disabled={busy}>
          {t("words.cancel")}
        </Pill>
        <Pill variant="danger" loading={busy} disabled={inUse && !to} onClick={() => void remove()}>
          {role.people > 0 ? t("roles.delete.move", { count: role.people }) : t("roles.delete.confirm")}
        </Pill>
      </ModalFooter>
    </Modal>
  );
}
