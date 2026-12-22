// A role's editor (board "47 · Cargo · Editar", option B: switches by resource; "47 · Celular · Editar cargo"): its name and
// colour, a switch for each thing with where it applies, what nobody gets, and what whoever has it can do, in words. A save
// over someone else's says who saved first and what changed before it can go again.
import { useId, useState } from "react";
import { ChevronLeftIcon, LockIcon, TrashIcon } from "../../../icons";
import { t } from "../../../lib/i18n";
import { colorHex } from "../../../../../shared/avatar-color.mts";
import { isAll, type Permissions, type Scope } from "../../../../../shared/permissions.mts";
import type { RolesView, RoleView } from "../../../../../shared/people.mts";
import { PeopleApiError, peopleApi, peopleErrorText } from "../../../lib/kinbot/people/peopleApi";
import {
  COMING_SOON,
  draftOf,
  draftReady,
  followsParent,
  hasSwitch,
  mergeDraft,
  ORG_SWITCHES,
  permissionChanges,
  phrases,
  roleLabel,
  ROLE_COLORS,
  sameDraft,
  SCOPED,
  scopeAt,
  setOrg,
  setScope,
  setSwitch,
  type Draft,
  parentOf,
  type ChildKey,
  type Names,
  type ScopedKey,
} from "../../../lib/kinbot/people/roles";
import { toast } from "../../../store";
import { Pill, Switch } from "../../ui";
import { Note, Rows, Section } from "../finish";
import { ScopePicker } from "./ScopePicker";

const perm = (key: string) => t(`roles.perm.${key}` as "roles.perm.read");
const Soon = () => <span className="role-ready">{t("chan.chip.soon")}</span>;
const help = (key: string) => t(`roles.perm.${key}.help` as "roles.perm.read.help");

export function RoleEditor({
  orgId,
  view,
  names,
  role,
  initial,
  onBack,
  onSaved,
  onDelete,
  onCopy,
}: {
  orgId: string;
  view: RolesView;
  names: Names;
  /** Null: a role being made. */
  role: RoleView | null;
  initial: Draft;
  onBack: () => void;
  onSaved: () => void;
  onDelete: (role: RoleView) => void;
  onCopy: (role: RoleView) => void;
}) {
  const [draft, setDraft] = useState(initial);
  /** The saved role the draft started from, or the one someone else saved meanwhile once its changes were looked at. */
  const [base, setBase] = useState(role);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<PeopleApiError | null>(null);
  /** Someone saved it first: who, what they saved, and (once looked at) what changed. */
  const [conflict, setConflict] = useState<{
    by: string;
    role: RoleView;
    diff: { gained: string[]; lost: string[] } | null;
  } | null>(null);
  const nameId = useId();
  const readOnly = role !== null && !role.editable;
  const mine = view.mine;
  const permissions = draft.permissions;
  const change = (next: Permissions) => setDraft((was) => ({ ...was, permissions: next }));
  const dirty = !base || !sameDraft(draft, draftOf(base));
  // Their changes are looked at before a save goes over them.
  const ready = draftReady(draft) && dirty && (!conflict || !!conflict.diff);
  const can = phrases(permissions, names);

  const save = async () => {
    setBusy(true);
    setError(null);
    const input = { name: draft.name.trim(), color: draft.color, permissions: draft.permissions };
    try {
      if (base) await peopleApi.updateRole(orgId, base.id, { ...input, version: base.version });
      else await peopleApi.createRole(orgId, input);
      toast(t("roles.saved"));
      onSaved();
    } catch (cause) {
      const failed = cause as PeopleApiError;
      const theirs = failed.code === "role-changed" ? (failed.detail.role as RoleView | undefined) : undefined;
      if (theirs) setConflict({ by: String(failed.detail.by ?? ""), role: theirs, diff: null });
      else setError(failed);
    } finally {
      setBusy(false);
    }
  };

  /** Shows what they changed, and puts my unsaved changes over what they saved. */
  const look = () => {
    if (!conflict || !base) return;
    setDraft(mergeDraft(draftOf(base), draft, draftOf(conflict.role)));
    setConflict({ ...conflict, diff: permissionChanges(base.permissions, conflict.role.permissions, names) });
    setBase(conflict.role);
  };
  const diff = conflict?.diff ?? null;

  return (
    <div className="role-editor people-set" data-role-editor="">
      <header className="role-editor-head">
        <div className="role-editor-title">
          <button type="button" className="role-crumb" onClick={onBack}>
            <ChevronLeftIcon size={15} aria-hidden="true" />
            {t("roles.back")}
          </button>
          {readOnly ? (
            <h2 className="role-title">{roleLabel(role)}</h2>
          ) : (
            <>
              <label className="sr-only" htmlFor={nameId}>
                {t("roles.name")}
              </label>
              <input
                id={nameId}
                className="role-title role-name-input"
                value={draft.name}
                maxLength={40}
                placeholder={t("roles.name.placeholder")}
                // oxlint-disable-next-line jsx-a11y/no-autofocus -- a new role starts at its name
                autoFocus={role === null}
                onChange={(event) => setDraft((was) => ({ ...was, name: event.target.value }))}
              />
            </>
          )}
        </div>
        {!readOnly && (
          <Pill loading={busy} disabled={!ready} onClick={() => void save()}>
            {busy ? t("roles.saving") : t("roles.save")}
          </Pill>
        )}
      </header>

      {!readOnly && (
        <div className="role-colors" role="radiogroup" aria-label={t("roles.color")}>
          {ROLE_COLORS.map((color) => (
            <button
              key={color}
              type="button"
              role="radio"
              aria-checked={draft.color === color}
              aria-label={t("roles.color.named", { name: t(`avatarColor.${color === "amber" ? "yellow" : color}`) })}
              className="role-color"
              style={{ background: colorHex(color) }}
              onClick={() => setDraft((was) => ({ ...was, color }))}
            />
          ))}
        </div>
      )}

      {readOnly && (
        <Note
          tone="info"
          action={
            <Pill variant="soft" onClick={() => onCopy(role)}>
              {t("roles.copy")}
            </Pill>
          }
        >
          {role.builtIn ? t("roles.builtIn.hint") : t("roles.readOnly")}
          {role.partial && ` ${t("roles.partial")}`}
        </Note>
      )}

      {conflict && (
        <Note
          tone="warn"
          role="alert"
          title={conflict.by ? t("roles.conflict.title", { name: conflict.by }) : t("roles.conflict.titleUnknown")}
          action={
            diff ? (
              <Pill
                variant="soft"
                onClick={() => {
                  setDraft(draftOf(conflict.role));
                  setConflict(null);
                }}
              >
                {t("roles.conflict.theirs")}
              </Pill>
            ) : (
              <Pill variant="soft" onClick={look}>
                {t("roles.conflict.see")}
              </Pill>
            )
          }
        >
          {diff ? (
            <span className="role-diff">
              {diff.gained.length > 0 && <span>{t("roles.conflict.added", { what: diff.gained.join(" · ") })}</span>}
              {diff.lost.length > 0 && <span>{t("roles.conflict.removed", { what: diff.lost.join(" · ") })}</span>}
              {diff.gained.length === 0 && diff.lost.length === 0 && <span>{t("roles.conflict.same")}</span>}
            </span>
          ) : (
            t("roles.conflict.text")
          )}
        </Note>
      )}
      {error && (
        <Note
          tone="danger"
          title={t("roles.save.failed")}
          action={
            <Pill variant="soft" onClick={() => void save()}>
              {t("people.tryAgain")}
            </Pill>
          }
        >
          {error.code === "network" || error.code === "unknown" ? t("roles.save.failedText") : peopleErrorText(error)}
        </Note>
      )}

      {(["rooms", "bots"] as const).map((group) => (
        <Section key={group} title={t(`roles.group.${group}` as "roles.group.rooms")}>
          <Rows className="role-rows">
            {SCOPED.filter((each) => each.group === group).map(({ key }) => (
              <ScopedRow
                key={key}
                permKey={key}
                kind={group}
                permissions={permissions}
                mine={mine}
                items={group === "rooms" ? view.rooms : view.bots.map((bot) => ({ id: bot.slug, name: bot.name }))}
                readOnly={readOnly}
                builtIn={role?.builtIn ?? null}
                onChange={change}
              />
            ))}
          </Rows>
        </Section>
      ))}

      <p className="people-quiet">{t("memory.shown.any")}</p>

      <Section title={t("roles.group.org")}>
        <Rows className="role-rows">
          {ORG_SWITCHES.filter((key) => key !== "manageAdmins" || mine.org.manageAdmins || permissions.org[key]).map(
            (key) => (
              <div key={key} className="role-row">
                <span className="role-row-copy">
                  <b>
                    {perm(key)}
                    {!readOnly && COMING_SOON.has(key) && <Soon />}
                  </b>
                  <span>{hasSwitch(mine, key) || readOnly ? help(key) : t("roles.perm.notYours")}</span>
                </span>
                <span className="role-row-end">
                  <Switch
                    checked={permissions.org[key]}
                    label={perm(key)}
                    disabled={readOnly || !hasSwitch(mine, key) || (COMING_SOON.has(key) && !permissions.org[key])}
                    onChange={(on) => change(setOrg(permissions, key, on))}
                  />
                </span>
                {!readOnly && permissions.org[key] && (key === "vault" || key === "people") && (
                  <Note tone="warn" className="role-row-warn" title={t(`roles.warn.${key}.title`)}>
                    {t(`roles.warn.${key}.text`)}
                  </Note>
                )}
              </div>
            ),
          )}
        </Rows>
      </Section>

      <Rows className="role-rows">
        <div className="role-row" data-never="">
          <span className="role-row-copy">
            <b>{t("roles.never.title")}</b>
            <span>{t("roles.never.hint")}</span>
          </span>
          <span className="role-row-end">
            <LockIcon size={14} aria-hidden="true" />
            <Switch checked={false} label={t("roles.never.title")} disabled onChange={() => {}} />
          </span>
        </div>
      </Rows>

      <div className="role-preview" role="status">
        <b>{t("roles.preview")}</b>
        <span>{can.length ? can.join(" · ") : t("roles.preview.nothing")}</span>
      </div>

      {!readOnly && !draftReady(draft) && <p className="people-quiet">{t("roles.incomplete")}</p>}

      {role && !readOnly && (
        <div>
          <Pill variant="ghost" onClick={() => onDelete(role)}>
            <TrashIcon size={15} aria-hidden="true" />
            {t("roles.delete")}
          </Pill>
        </div>
      )}
    </div>
  );
}

function ScopedRow({
  permKey,
  kind,
  permissions,
  mine,
  items,
  readOnly,
  builtIn,
  onChange,
}: {
  permKey: ScopedKey;
  kind: "rooms" | "bots";
  permissions: Permissions;
  mine: Permissions;
  items: readonly { id: string; name: string }[];
  readOnly: boolean;
  builtIn: RoleView["builtIn"];
  onChange: (next: Permissions) => void;
}) {
  // A visitor's and a member's rooms are each person's, and a member talks alone with the bots of theirs.
  const given =
    builtIn === "visitor" || builtIn === "member"
      ? kind === "rooms"
        ? t("roles.scope.given")
        : t("roles.scope.givenBots")
      : undefined;
  const scope = scopeAt(permissions, permKey);
  const reach = scopeAt(mine, permKey);
  const parent = parentOf(permKey);
  const follows = parent ? (permKey as ChildKey) : null;
  // Talking and approving only where it reads; deleting only the bots it manages.
  const within: Scope | null = parent ? scopeAt(permissions, parent) : null;
  const offered = items.filter(
    (item) =>
      (reach === null || "all" in reach || reach.only.includes(item.id)) &&
      (!within || "all" in within || within.only.includes(item.id)),
  );
  const same = follows !== null && followsParent(permissions, follows);
  return (
    <div className="role-row">
      <span className="role-row-copy">
        <b>
          {perm(permKey)}
          {!readOnly && COMING_SOON.has(permKey) && <Soon />}
        </b>
        <span>{reach === null && !readOnly ? t("roles.perm.notYours") : help(permKey)}</span>
      </span>
      <span className="role-row-end">
        {scope && (
          <ScopePicker
            kind={kind}
            label={perm(permKey)}
            value={scope}
            items={readOnly ? items : offered}
            mayAll={reach !== null && isAll(reach) && (!follows || isAll(within))}
            disabled={readOnly}
            {...(given ? { fixed: given } : {})}
            {...(follows
              ? {
                  same: {
                    on: same,
                    choose: () => onChange(setScope(permissions, permKey, within)),
                    ...(parent === "manage" ? { label: t("roles.scope.sameManage") } : {}),
                  },
                }
              : {})}
            onChange={(next) => onChange(setScope(permissions, permKey, next))}
          />
        )}
        <Switch
          checked={scope !== null}
          label={perm(permKey)}
          disabled={readOnly || ((reach === null || COMING_SOON.has(permKey)) && scope === null)}
          onChange={(on) => onChange(setSwitch(permissions, permKey, on, mine))}
        />
      </span>
    </div>
  );
}
