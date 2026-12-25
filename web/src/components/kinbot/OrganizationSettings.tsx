// Settings › Organization (#306, Pencil section 44, boards 06 and 07): the current organization's name (saved as it is
// typed, with "Saved"), logo and colour; its AI account, vault and connected apps; what is in it; and deleting it, which
// only an empty one allows (never the first), after typing its name.
import { useEffect, useMemo, useRef, useState } from "react";
import {
  BotIcon,
  CalendarClockIcon,
  CircleAlertIcon,
  HashIcon,
  KeyRoundIcon,
  LockIcon,
  PlugIcon,
  TrashIcon,
} from "../../icons";
import { dots, t } from "../../lib/i18n";
import {
  firstOrganization,
  keepOrganization,
  organizationsApi,
  uploadLogo,
  useCurrentOrganization,
  useOrganizations,
  type OrgColor,
  type Organization,
} from "../../lib/kinbot/organizations";
import { deleteOrganization, loadOrganizations, openSettings, useApp } from "../../store";
import { inPersonMode } from "../../lib/kinbot/people/mode";
import { Modal, Pill } from "../ui";
import { ModalFooter } from "./ModalFooter";
import { Chip, Loading, Saved, Section, Tile } from "./finish";
import { SettingBlock } from "./SettingRows";
import { LogoPicker, OrgColors, OrgMark, logoProblem, useOrgAccount } from "./Organizations";
import { OrgAccountDialog, OrgAppsDialog } from "./OrgConnectionsDialogs";
import { useConnectionsOf } from "../../lib/kinbot/orgConnections";

export function OrganizationSection() {
  const org = useCurrentOrganization();
  const known = useOrganizations((s) => s.list !== null);
  // Opened before the app read them (a deep link): read them now.
  useEffect(() => {
    if (!known) void loadOrganizations();
  }, [known]);
  // Keyed on the organization: switching starts from what the new one has, never a half-typed name of the last.
  return (
    <Loading loading={!org} skeleton={<span className="kin-skeleton shimmer org-skeleton-bar" />}>
      {() => org && <OrganizationPage key={org.id} />}
    </Loading>
  );
}

/** Its name (saved as it is typed), logo and colour: of the server's owner's page, and of whoever's role has Settings. */
export function OrgIdentity({ org }: { org: Organization }) {
  const [name, setName] = useState(org.name);
  const [nameError, setNameError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [logoError, setLogoError] = useState<string | null>(null);
  const [progress, setProgress] = useState<number | null>(null);
  const saveTimer = useRef<number | undefined>(undefined);
  /** The name typed and not sent yet, and the number of the last one sent: only its answer is shown. */
  const pending = useRef<string | null>(null);
  const sent = useRef(0);
  const mounted = useRef(true);

  /** Sends the name waiting to be sent, now. An answer to an earlier one that arrives late changes nothing. */
  const flushName = () => {
    window.clearTimeout(saveTimer.current);
    const clean = pending.current;
    pending.current = null;
    if (clean === null) return;
    const request = ++sent.current;
    organizationsApi
      .update(org.id, { name: clean })
      .then(({ organization }) => {
        if (request !== sent.current) return;
        keepOrganization(organization);
        if (!mounted.current) return;
        setSaved(true);
        window.setTimeout(() => mounted.current && setSaved(false), 2_000);
      })
      .catch((error: Error & { status?: number }) => {
        if (request !== sent.current || !mounted.current) return;
        setNameError(error.status === 409 && !inPersonMode() ? t("org.name.taken") : error.message);
      });
  };
  // Leaving the page (or another organization opening) sends what was typed, never drops it.
  const flushOnLeave = useRef(flushName);
  useEffect(() => {
    flushOnLeave.current = flushName;
  });
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      flushOnLeave.current();
    };
  }, []);

  // The name saves a moment after typing stops, or when the field is left; "Saved" shows, then leaves.
  const saveName = (value: string) => {
    window.clearTimeout(saveTimer.current);
    pending.current = null;
    const clean = value.replace(/\s+/g, " ").trim();
    if (!clean) return setNameError(t("org.name.empty"));
    if (clean === org.name) return;
    pending.current = clean;
    saveTimer.current = window.setTimeout(flushName, 600);
  };
  const recolour = (color: OrgColor) =>
    void organizationsApi
      .update(org.id, { color })
      .then(({ organization }) => keepOrganization(organization))
      .catch(() => {});
  const pickLogo = (file: File) => {
    const problem = logoProblem(file);
    setLogoError(problem);
    if (problem) return;
    setProgress(0);
    uploadLogo(org.id, file, setProgress)
      .then(keepOrganization)
      .catch(() => setLogoError(t("org.logo.failed")))
      .finally(() => setProgress(null));
  };
  const removeLogo = () =>
    void organizationsApi
      .removeLogo(org.id)
      .then(({ organization }) => keepOrganization(organization))
      .catch(() => setLogoError(t("org.logo.failed")));

  return (
    <SettingBlock id="organization.name" bare>
      <div className="org-identity" data-org-color={org.color}>
        <OrgMark org={org} size={72} className="org-identity-mark kin-swap" key={`${org.color}${org.logo}`} />
        <div className="org-identity-fields">
          <div className="org-identity-name">
            <input
              className="kf-input org-input"
              aria-label={t("org.name")}
              value={name}
              maxLength={60}
              aria-invalid={nameError ? true : undefined}
              onChange={(event) => {
                setName(event.currentTarget.value);
                setNameError(null);
                saveName(event.currentTarget.value);
              }}
              onBlur={flushName}
            />
            <span className="org-saved-slot" aria-live="polite">
              {saved && <Saved />}
            </span>
          </div>
          {nameError && (
            <p className="org-field-error" role="alert">
              <CircleAlertIcon size={13} aria-hidden="true" />
              {nameError}
            </p>
          )}
          <LogoPicker
            org={org}
            logo={org.logo}
            progress={progress}
            error={logoError}
            onPick={pickLogo}
            onRemove={removeLogo}
          />
          <p className="org-hint">{t("org.logo.hint")}</p>
          <OrgColors value={org.color} onChange={recolour} />
        </div>
      </div>
    </SettingBlock>
  );
}

function OrganizationPage() {
  const org = useCurrentOrganization()!;
  const list = useOrganizations((s) => s.list) ?? [];
  const first = firstOrganization(list);
  const bots = useApp((s) => s.bots);
  const rooms = useApp((s) => s.rooms);
  const tasks = useApp((s) => s.tasks);
  const vault = useApp((s) => s.vault);
  const account = useOrgAccount();
  const connections = useConnectionsOf(org.id);
  /** The first organization keeps everything no other one took: it chooses nothing here. */
  const chooses = !org.personal && !!connections && !connections.first;
  const [choosing, setChoosing] = useState<"account" | "apps" | null>(null);
  const [confirming, setConfirming] = useState(false);

  const counts = useMemo(() => {
    const projects = new Set(Object.values(bots).map((bot) => bot.projectId));
    return {
      bots: Object.keys(bots).length,
      rooms: Object.keys(rooms).length,
      routines: tasks.filter((task) => !task.environmentId && projects.has(task.projectId)).length,
    };
  }, [bots, rooms, tasks]);

  const empty = counts.bots === 0 && counts.rooms === 0;
  const deletable = !org.personal && empty;
  return (
    <>
      <OrgIdentity org={org} />

      <SettingBlock id="organization.account" bare>
        <Section title={t("org.data.title")} hint={t("org.data.lead")}>
          <div className="org-rows">
            <div className="org-row">
              <span className="org-row-main">
                <Tile size={36}>
                  <KeyRoundIcon size={17} />
                </Tile>
                <span className="org-row-copy">
                  <strong>{t("org.ai.title")}</strong>
                  <span>
                    {account.state === "none"
                      ? t("org.ai.noneBody")
                      : account.state === "same"
                        ? t("org.ai.sameBody")
                        : dots(account.names)}
                  </span>
                </span>
              </span>
              <span className="org-row-end">
                <Chip tone={account.state === "connected" ? "ok" : "warn"} dot>
                  {account.state === "connected"
                    ? t("org.ai.connected")
                    : account.state === "same"
                      ? t("org.ai.same", { first: first?.name ?? "" })
                      : t("org.ai.notConnected")}
                </Chip>
                <Pill variant="soft" onClick={() => (chooses ? setChoosing("account") : openSettings("models"))}>
                  {account.state === "none" ? t("org.ai.connect") : t("org.ai.change")}
                </Pill>
              </span>
            </div>
            <div className="org-row">
              <span className="org-row-main">
                <Tile size={36}>
                  <LockIcon size={17} />
                </Tile>
                <span className="org-row-copy">
                  <strong>{t("words.vault")}</strong>
                  <span>{t("org.vault.body", { count: vault?.length ?? 0 })}</span>
                </span>
              </span>
              <span className="org-row-end">
                <Pill variant="soft" onClick={() => openSettings("vault")}>
                  {t("org.vault.open")}
                </Pill>
              </span>
            </div>
            <div className="org-row">
              <span className="org-row-main">
                <Tile size={36}>
                  <PlugIcon size={17} />
                </Tile>
                <span className="org-row-copy">
                  <strong>{t("org.apps.title")}</strong>
                  {connections && (
                    <span>
                      {connections.mcp.kind === "shared" && connections.executor.kind === "shared"
                        ? t("org.apps.shared", { first: first?.name ?? "" })
                        : dots([
                            connections.executor.configured ? t("org.apps.executorOn") : t("org.apps.executorOff"),
                            t("org.apps.servers", { count: connections.mcp.ids.length }),
                          ])}
                    </span>
                  )}
                </span>
              </span>
              <span className="org-row-end">
                {chooses && (
                  <Pill variant="ghost" onClick={() => setChoosing("apps")}>
                    {t("org.apps.choose")}
                  </Pill>
                )}
                <Pill variant="soft" onClick={() => openSettings("connectors")}>
                  {t("org.apps.manage")}
                </Pill>
              </span>
            </div>
          </div>
        </Section>
      </SettingBlock>

      <Section title={t("org.has.title")}>
        <div className="org-counts">
          {(
            [
              [BotIcon, counts.bots, t("org.has.bots", { count: counts.bots })],
              [HashIcon, counts.rooms, t("org.has.rooms", { count: counts.rooms })],
              [CalendarClockIcon, counts.routines, t("org.has.routines", { count: counts.routines })],
            ] as const
          ).map(([Icon, count, label]) => (
            <div key={label} className="org-count">
              <Tile size={36}>
                <Icon size={17} />
              </Tile>
              <span>
                <strong key={count} className="kin-count">
                  {count}
                </strong>
                <span>{label}</span>
              </span>
            </div>
          ))}
        </div>
      </Section>

      <SettingBlock id="organization.delete" bare>
        <Section title={t("org.delete.title")}>
          <div className="org-rows">
            <div className="org-row">
              <span className="org-row-main">
                <Tile size={36}>
                  <TrashIcon size={17} />
                </Tile>
                <span className="org-row-copy">
                  <strong>{t("org.delete.row")}</strong>
                  <span>
                    {org.personal
                      ? t("org.delete.first", { first: org.name })
                      : empty
                        ? t("org.delete.empty")
                        : t("org.delete.blocked", { bots: counts.bots, rooms: counts.rooms })}
                  </span>
                </span>
              </span>
              <span className="org-row-end">
                <Pill variant="danger" disabled={!deletable} onClick={() => setConfirming(true)}>
                  {t("org.delete.title")}
                </Pill>
              </span>
            </div>
          </div>
        </Section>
      </SettingBlock>
      {confirming && <ConfirmDelete id={org.id} name={org.name} onClose={() => setConfirming(false)} />}
      {choosing === "account" && <OrgAccountDialog onClose={() => setChoosing(null)} />}
      {choosing === "apps" && <OrgAppsDialog onClose={() => setChoosing(null)} />}
    </>
  );
}

/** "Delete the organization X?": the button answers only once the name is typed as it is. */
function ConfirmDelete({ id, name, onClose }: { id: string; name: string; onClose: () => void }) {
  const [typed, setTyped] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const field = useRef<HTMLInputElement>(null);
  const matches = typed.trim() === name;
  return (
    <Modal
      onClose={onClose}
      bare
      label={t("org.delete.confirmTitle", { name })}
      className="w-[min(calc(var(--screen-w)*0.94),470px)]"
      initialFocus={field}
    >
      <form
        className="org-form"
        onSubmit={(event) => {
          event.preventDefault();
          if (!matches) return;
          setBusy(true);
          deleteOrganization(id)
            .then(onClose)
            .catch((failure: Error) => setError(t("org.delete.failed", { error: failure.message })))
            .finally(() => setBusy(false));
        }}
      >
        <h2 className="org-confirm-title">{t("org.delete.confirmTitle", { name })}</h2>
        <p className="org-hint">{t("org.delete.confirmBody")}</p>
        <input
          ref={field}
          className="kf-input org-input"
          value={typed}
          placeholder={t("org.delete.confirmPlaceholder", { name })}
          aria-label={t("org.delete.confirmPlaceholder", { name })}
          onChange={(event) => setTyped(event.currentTarget.value)}
        />
        {error && (
          <p className="org-field-error" role="alert">
            <CircleAlertIcon size={13} aria-hidden="true" />
            {error}
          </p>
        )}
        <ModalFooter>
          <Pill variant="ghost" onClick={onClose} disabled={busy}>
            {t("words.cancel")}
          </Pill>
          <Pill type="submit" variant="danger" disabled={!matches} loading={busy}>
            {t("org.delete.title")}
          </Pill>
        </ModalFooter>
      </form>
    </Modal>
  );
}
