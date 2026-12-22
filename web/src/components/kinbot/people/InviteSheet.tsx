// The sheet that makes an invite link (board "45 · Convidar pessoa" and the "Convite · …" frames of "45 · Pessoas e convite · estados"):
// the role, the rooms (with what the bots of each reach, and the ones that can't be shared yet and why), how long and for
// how many, the warning about a personal AI subscription, and then the link, shown once with its Copy button.
import { useEffect, useMemo, useState } from "react";
import { HashIcon } from "../../../icons";
import { fmt, t } from "../../../lib/i18n";
import {
  DEFAULT_USES,
  DEFAULT_VALIDITY,
  USES,
  VALIDITIES,
  blockerKey,
  invitableRoles,
  roomIsBlocked,
  splitReach,
  type InviteRole,
  type Role,
} from "../../../lib/kinbot/people/model";
import { PeopleApiError, peopleApi, peopleErrorText, type MadeInvite } from "../../../lib/kinbot/people/peopleApi";
import { DAY_MS, HOUR_MS, type InviteReach, type InviteView, type ReachRoom } from "../../../../../shared/people.mts";
import { roomOrganization, useOrganizations } from "../../../lib/kinbot/organizations";
import { openDialog, openSettings, useApp } from "../../../store";
import { Modal, Pill } from "../../ui";
import { ModalFooter } from "../ModalFooter";
import { Checkbox } from "../Checkbox";
import { Select } from "../Select";
import { Segmented } from "../Segmented";
import { CommandBox } from "../account/AccountFields";
import { Note } from "../finish";
import { Skeleton } from "../Shimmer";
import { reachWords } from "./InvitePage";
import { RoleOption, roleName } from "./PeopleParts";
import { phrases, roleLabel, type Names } from "../../../lib/kinbot/people/roles";
import type { RoleView } from "../../../../../shared/people.mts";
import { usePerson } from "../../../lib/kinbot/people/personStore";

const validityLabel = (ms: number) =>
  ms < DAY_MS
    ? t("people.validity.hours", { count: Math.round(ms / HOUR_MS) })
    : t("people.validity.days", { count: Math.round(ms / DAY_MS) });

/** "Member · Financeiro, Fechamento mensal · valid until 25 Dec · 3 uses" */
export function inviteSummary(
  invite: Pick<InviteView, "role" | "expiresAt" | "uses" | "everyRoom">,
  rooms: readonly string[],
  label?: string,
) {
  return [
    label ?? roleName(invite.role),
    (invite.everyRoom ?? invite.role === "admin") ? t("people.allRooms") : rooms.join(", "),
    t("people.invite.sheet.validUntil", { date: fmt.date(new Date(invite.expiresAt), "monthDay") }),
    t("people.invite.sheet.uses", { count: invite.uses }),
  ].join(" · ");
}

export function InviteSheet({
  orgId,
  orgName,
  actor,
  roles,
  ruleNames,
  onClose,
  onChanged,
  made: shown,
}: {
  orgId: string;
  orgName: string;
  actor: Role | null;
  /** The organization's roles; null when the gateway has none to say. */
  roles: readonly RoleView[] | null;
  ruleNames: Names;
  onClose: () => void;
  /** The list behind the sheet is read again: a link was made or cancelled. */
  onChanged: () => void;
  /** Opens straight on a link that was just made (a renewed one). */
  made?: MadeInvite & { names: string[] };
}) {
  const allRooms = useApp((state) => state.allRooms);
  const placement = useOrganizations((state) => state.placement);
  const asPerson = usePerson((state) => state.person !== null);
  const rooms = useMemo(
    () =>
      Object.values(allRooms)
        .filter((room) => roomOrganization(room, { list: null, current: orgId, placement }) === orgId)
        .toSorted((a, b) => a.name.localeCompare(b.name)),
    [allRooms, orgId, placement],
  );
  // A link never makes an owner, nor anyone who may change admins.
  const custom = (roles ?? []).filter(
    (one) => !one.builtIn && one.assignable && !one.permissions.org.manageAdmins && !one.permissions.org.deleteOrg,
  );
  const offered = roles
    ? invitableRoles("owner").filter((id) => roles.some((one) => one.id === id && one.assignable))
    : invitableRoles(actor);
  const [roleId, setRole] = useState<string>(
    offered.includes("member") ? "member" : (offered[0] ?? custom[0]?.id ?? "member"),
  );
  const customRole = custom.find((one) => one.id === roleId) ?? null;
  const role: InviteRole = customRole ? "visitor" : (roleId as InviteRole);
  const [picked, setPicked] = useState<string[]>([]);
  const [validity, setValidity] = useState<number>(DEFAULT_VALIDITY);
  const [uses, setUses] = useState<number>(DEFAULT_USES);
  const [reach, setReach] = useState<InviteReach | null>(null);
  const [reachFailed, setReachFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<PeopleApiError | null>(null);
  const [result, setResult] = useState<(MadeInvite & { names: string[] }) | null>(shown ?? null);
  const [cancelling, setCancelling] = useState(false);
  const [cancelBusy, setCancelBusy] = useState(false);

  const [attempt, setAttempt] = useState(0);
  const roomIds = useMemo(() => rooms.map((room) => room.id), [rooms]);
  useEffect(() => {
    if (!roomIds.length) return;
    let live = true;
    peopleApi.reach(orgId, roomIds).then(
      (found) => live && setReach(found),
      () => live && setReachFailed(true),
    );
    return () => {
      live = false;
    };
    // oxlint-disable-next-line react/exhaustive-effect-dependencies, react-hooks/exhaustive-deps -- asked again when `attempt` says so
  }, [orgId, roomIds, attempt]);
  /** What the bots reach, asked again after it failed. */
  const read = () => {
    setReachFailed(false);
    setAttempt((n) => n + 1);
  };

  const byRoom = useMemo(
    () => new Map<string, ReachRoom>((reach?.rooms ?? []).map((room) => [room.id, room])),
    [reach],
  );
  const admin = !customRole && role === "admin";
  // A custom role names its own rooms.
  const reads = customRole?.permissions.rooms.read ?? null;
  const chosen = customRole
    ? rooms.filter((room) => reads !== null && ("all" in reads || reads.only.includes(room.id))).map((room) => room.id)
    : admin
      ? rooms.map((room) => room.id)
      : picked;
  const canMake = !busy && (customRole !== null || (rooms.length > 0 && (admin || picked.length > 0)));
  const label = customRole ? roleLabel(customRole) : undefined;

  // What the person who opens the link may ask the bots, for the rooms chosen.
  const asks = chosen.flatMap((id) => (byRoom.get(id) ? splitReach(byRoom.get(id)!).shareable : []));
  const seen = new Set<string>();
  const askRows = asks.filter((bot) => !seen.has(bot.slug) && !!seen.add(bot.slug));

  const make = async () => {
    setBusy(true);
    setError(null);
    try {
      const made = await peopleApi.createInvite(orgId, {
        ...(customRole ? { roleId: customRole.id } : { role }),
        rooms: customRole || admin ? [] : picked,
        validityMs: validity,
        uses,
      });
      setResult({
        ...made,
        names: admin ? [] : (customRole ? chosen : picked).map((id) => allRooms[id]?.name ?? id),
      });
      onChanged();
    } catch (cause) {
      setError(cause as PeopleApiError);
    } finally {
      setBusy(false);
    }
  };

  const cancel = async () => {
    if (!result) return;
    setCancelBusy(true);
    try {
      await peopleApi.cancelInvite(orgId, result.invite.id);
      onChanged();
      onClose();
    } catch (cause) {
      setError(cause as PeopleApiError);
      setCancelling(false);
      setCancelBusy(false);
    }
  };

  if (result && cancelling)
    return (
      <Modal
        title={t("people.invite.cancel.title")}
        onClose={() => setCancelling(false)}
        className="w-[440px] max-w-full"
        label={t("people.invite.cancel.title")}
      >
        <div className="people-sheet-body">
          <p className="people-text">{t("people.invite.cancel.text")}</p>
        </div>
        <ModalFooter>
          <Pill variant="soft" onClick={() => setCancelling(false)} disabled={cancelBusy}>
            {t("people.invite.cancel.back")}
          </Pill>
          <Pill variant="danger" loading={cancelBusy} onClick={() => void cancel()}>
            {t("people.invite.cancel.confirm")}
          </Pill>
        </ModalFooter>
      </Modal>
    );

  if (result)
    return (
      <Modal
        title={t("people.invite.ready.title")}
        onClose={onClose}
        className="w-[520px] max-w-full"
        label={t("people.invite.ready.title")}
      >
        <div className="people-sheet-body" data-testid="invite-ready">
          <CommandBox command={result.link} label={t("people.invite.ready.link")} />
          <p className="people-quiet" data-testid="invite-summary">
            {inviteSummary(
              result.invite,
              result.names,
              roles?.find((one) => one.id === result.invite.roleId && !one.builtIn)?.name,
            )}
          </p>
          <p className="people-quiet">{t("people.invite.ready.once")}</p>
          {error && <Note tone="danger" title={peopleErrorText(error)} />}
        </div>
        <ModalFooter>
          <Pill variant="ghost" onClick={() => setCancelling(true)}>
            {t("people.invite.ready.cancel")}
          </Pill>
          <Pill onClick={onClose}>{t("people.done")}</Pill>
        </ModalFooter>
      </Modal>
    );

  return (
    <Modal
      title={t("people.invite.sheet.title", { org: orgName })}
      onClose={onClose}
      className="w-[560px] max-w-full"
      label={t("people.invite.sheet.title", { org: orgName })}
    >
      <div className="people-sheet-body">
        <p className="people-text">{t("people.invite.sheet.lead")}</p>

        <section className="people-field" aria-label={t("people.invite.sheet.role")}>
          <h3 className="people-label">{t("people.invite.sheet.role")}</h3>
          {custom.length > 0 ? (
            <Select
              value={roleId}
              onChange={setRole}
              aria-label={t("people.invite.sheet.role")}
              popupClassName="role-pick"
              options={[...custom, ...offered.flatMap((id) => roles!.filter((one) => one.id === id))].map((one) => ({
                value: one.id,
                label: <RoleOption role={one} names={ruleNames} />,
                text: roleLabel(one),
                group: t(one.builtIn ? "roles.builtIn.title" : "roles.custom.title"),
              }))}
            />
          ) : (
            <Segmented
              label={t("people.invite.sheet.role")}
              items={offered.map((id) => ({ id: id as string, label: roleName(id) }))}
              value={roleId}
              onChange={setRole}
            />
          )}
          <p className="people-quiet">
            {customRole
              ? t("roles.invite.custom", {
                  role: label!,
                  what: phrases(customRole.permissions, ruleNames).join(" · ") || t("roles.preview.nothing"),
                })
              : t(`people.invite.sheet.role.${role}` as "people.invite.sheet.role.member")}
          </p>
          {admin && (
            <Note tone="warn" title={t("people.invite.sheet.admin.title")}>
              {t("people.invite.sheet.admin.text", { org: orgName })}
            </Note>
          )}
        </section>

        {customRole ? null : rooms.length === 0 ? (
          <section className="people-empty" role="status">
            <b>{t("people.invite.sheet.noRooms.title")}</b>
            <span>{t("people.invite.sheet.noRooms.text")}</span>
            {!asPerson && (
              <Pill
                variant="soft"
                onClick={() => {
                  onClose();
                  openDialog({ kind: "room" });
                }}
              >
                {t("people.invite.sheet.noRooms.create")}
              </Pill>
            )}
          </section>
        ) : (
          <section className="people-field" aria-label={t("people.invite.sheet.rooms")}>
            <h3 className="people-label">{t("people.invite.sheet.rooms")}</h3>
            {admin && <p className="people-quiet">{t("people.invite.sheet.adminRooms")}</p>}
            <ul className="people-rooms" data-disabled={admin || undefined}>
              {rooms.map((room) => {
                const found = byRoom.get(room.id);
                const parts = found ? splitReach(found) : null;
                const blocked = found ? roomIsBlocked(found) : false;
                const checked = admin || picked.includes(room.id);
                return (
                  <li key={room.id} data-blocked={blocked || undefined}>
                    <label>
                      <Checkbox
                        checked={checked}
                        disabled={admin || blocked}
                        onChange={(event) =>
                          setPicked((was) =>
                            event.target.checked ? [...was, room.id] : was.filter((id) => id !== room.id),
                          )
                        }
                      />
                      <span className="people-room-copy">
                        <b>
                          <HashIcon size={13} aria-hidden="true" />
                          {room.name}
                        </b>
                        <span>
                          {!found
                            ? reachFailed
                              ? ""
                              : room.members.map((member) => member.name).join(", ")
                            : parts!.shareable.map((bot) => bot.name).join(", ") || t("people.invite.sheet.noBots")}
                        </span>
                        {parts?.blocked.map((bot) => (
                          <span key={bot.slug} className="people-room-block">
                            {t(`people.blocker.${blockerKey(bot.blockers)}` as "people.blocker.codex", {
                              name: bot.name,
                            })}
                          </span>
                        ))}
                      </span>
                    </label>
                  </li>
                );
              })}
            </ul>
            {reachFailed && (
              <p className="people-quiet" role="status">
                {t("people.invite.sheet.reachFailed")}{" "}
                <button type="button" className="acc-link" onClick={read}>
                  {t("people.tryAgain")}
                </button>
              </p>
            )}
          </section>
        )}

        {rooms.length > 0 && (!customRole || chosen.length > 0) && (
          <section className="people-field" aria-label={t("people.invite.sheet.asks")}>
            <h3 className="people-label">{t("people.invite.sheet.asks")}</h3>
            {!reach && !reachFailed ? (
              <Skeleton width="100%" height={44} radius={10} />
            ) : askRows.length === 0 ? (
              <p className="people-quiet">{t("people.invite.sheet.asksNone")}</p>
            ) : (
              <ul className="people-asks">
                {askRows.map((bot) => (
                  <li key={bot.slug}>
                    <b>{bot.name}</b>: {reachWords(bot, role === "visitor")}
                  </li>
                ))}
              </ul>
            )}
          </section>
        )}

        <div className="people-pair">
          <label className="people-field">
            <span className="people-label">{t("people.invite.sheet.validity")}</span>
            <Select
              value={String(validity)}
              onChange={(value) => setValidity(Number(value))}
              aria-label={t("people.invite.sheet.validity")}
              options={VALIDITIES.map((ms) => ({ value: String(ms), label: validityLabel(ms) }))}
            />
          </label>
          <label className="people-field">
            <span className="people-label">{t("people.invite.sheet.usesLabel")}</span>
            <Select
              value={String(uses)}
              onChange={(value) => setUses(Number(value))}
              aria-label={t("people.invite.sheet.usesLabel")}
              options={USES.map((count) => ({ value: String(count), label: t("people.invite.sheet.uses", { count }) }))}
            />
          </label>
        </div>

        <p className="people-quiet">{t("memory.shown.any")}</p>

        {reach?.subscriptionWarning && (
          <Note
            tone="warn"
            title={t("people.invite.sheet.subscription.title", { org: orgName })}
            action={
              !asPerson && (
                <Pill
                  variant="soft"
                  onClick={() => {
                    onClose();
                    openSettings("organization");
                  }}
                >
                  {t("people.invite.sheet.subscription.change")}
                </Pill>
              )
            }
          >
            {t("people.invite.sheet.subscription.text")}
          </Note>
        )}

        {error && (
          <Note
            tone="danger"
            title={
              error.code === "network" || error.code === "unknown" ? t("people.invite.sheet.failed.title") : undefined
            }
          >
            {error.code === "network" || error.code === "unknown"
              ? t("people.invite.sheet.failed.text")
              : peopleErrorText(error)}
          </Note>
        )}
      </div>
      <ModalFooter>
        <Pill variant="soft" onClick={onClose} disabled={busy}>
          {t("words.cancel")}
        </Pill>
        <Pill loading={busy} disabled={!canMake} onClick={() => void make()}>
          {error ? t("people.tryAgain") : t("people.invite.sheet.make")}
        </Pill>
      </ModalFooter>
    </Modal>
  );
}
