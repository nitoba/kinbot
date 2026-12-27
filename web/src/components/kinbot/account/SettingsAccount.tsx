// Settings › Your account (board "39 · Sua conta"). The person's card (name, e-mail, colour), how well the account is protected,
// how they sign in (e-mail, password, two steps), where they are signed in (end one, or all the others) and Sign out. Before an
// account exists the page shows the name as it was kept before, an invitation to make the account, and the way out of the old
// password's session. The name and Sign out used to be in General; they are here now.
import { clsx } from "clsx";
import { useCallback, useEffect, useState } from "react";
import {
  ArrowRightIcon,
  CalendarDaysIcon,
  ChevronRightIcon,
  CrownIcon,
  KeyRoundIcon,
  LaptopIcon,
  LogOutIcon,
  MailIcon,
  MonitorIcon,
  PencilIcon,
  ShieldAlertIcon,
  ShieldCheckIcon,
  SmartphoneIcon,
  TriangleAlertIcon,
  UsersIcon,
  CheckIcon,
} from "../../../icons";
import type { AccountDetails, AccountDevice } from "../../../../../shared/account.mts";
import { getLocale, t } from "../../../lib/i18n";
import { Addresses } from "../Addresses";
import { botTokens } from "../../../lib/kinbot/botTokens";
import { accountApi } from "../../../lib/kinbot/account/accountApi";
import {
  agoText,
  connectedDevices,
  deviceName,
  errorText,
  nameOk,
  protectionOf,
} from "../../../lib/kinbot/account/accountModel";
import { loadDetails, refreshAccountState, setDetails, useAccount } from "../../../lib/kinbot/account/accountStore";
import { signOutOrSay } from "../../../lib/kinbot/account/sessionActions";
import type { Settings } from "../../../lib/types";
import { useApp } from "../../../store";
import { Bone, BoneFace, Loading } from "../finish";
import { Target } from "../SettingRows";
import { NameCard } from "../SettingsProfile";
import { Alert, ColorDots, GoButton } from "./AccountFields";
import {
  ChangeEmailDialog,
  ChangePasswordDialog,
  CreateAccessDialog,
  EndDeviceDialog,
  EndOthersDialog,
} from "./AccountDialogs";
import { ManageTwoSteps, NewBackupCodes, TurnOffTwoSteps, TurnOnTwoSteps } from "./TwoStepsDialogs";
import { AccessKeys } from "./AccessKeys";
import { Badge } from "./SignIn";
import { useMembership, usePerson } from "../../../lib/kinbot/people/personStore";
import { roleName } from "../people/PeopleParts";
import { OwnUsage } from "../people/TeamUsage";

type Dialog =
  | { kind: "password" }
  | { kind: "email" }
  | { kind: "two-on" }
  | { kind: "two-manage" }
  | { kind: "two-off" }
  | { kind: "two-codes" }
  | { kind: "end"; device: AccountDevice }
  | { kind: "others" }
  | { kind: "create" };

export function AccountSection({ narrow = false }: { settings?: Settings; narrow?: boolean }) {
  const status = useAccount((store) => store.state?.status ?? null);
  const failure = useAccount((store) => store.failure);
  useEffect(() => void refreshAccountState(), []);
  if (status === "ready") return <ReadyAccount narrow={narrow} />;
  if (status === "none") return <OpenAccount narrow={narrow} />;
  if (failure && !status)
    return (
      <Alert tone="bad" live="assertive">
        {t("account.settings.loadFailed")}
      </Alert>
    );
  return <AccountShapes />;
}

/** The page's own shapes while the account is read: the person, how well it is protected, how they sign in. */
function AccountShapes() {
  return (
    <Loading
      loading
      label={t("account.settings.devices.loading")}
      skeleton={
        <div className="acc-set">
          <div className="kf-card flex min-h-[136px] items-center gap-5 p-6">
            <BoneFace size={88} />
            <div className="flex flex-1 flex-col gap-3">
              <Bone width={150} height={20} radius={8} />
              <Bone width={210} height={11} radius={6} className="max-w-full" />
            </div>
          </div>
          <div className="kf-card flex min-h-[162px] items-center gap-6 p-6">
            <BoneFace size={108} />
            <div className="flex flex-1 flex-col gap-3">
              <Bone width={170} height={18} radius={8} />
              <Bone width={220} height={11} radius={6} className="max-w-full" />
              <Bone width={190} height={11} radius={6} className="max-w-full" />
            </div>
          </div>
        </div>
      }
    >
      {null}
    </Loading>
  );
}

// ---------- no account yet ----------

/** An install from before accounts: the name as it was kept, and the invitation. Nothing here locks anything. */
function OpenAccount({ narrow }: { narrow: boolean }) {
  const settings = useApp((s) => s.settings);
  const [dialog, setDialog] = useState(false);
  const passwordSession = useAccount((store) => store.state?.appPassword);
  const [signingOut, setSigningOut] = useState(false);
  return (
    <div className="acc-set" style={botTokens("green")}>
      <NameCard id="account.name" name={settings?.userName ?? ""} />
      <Target id="account.invite">
        <section className="acc-invite" data-testid="account-invite">
          <span className="acc-invite-icon" aria-hidden="true">
            <ShieldCheckIcon size={22} />
          </span>
          <div className="acc-invite-text">
            <h3>{t("account.invite.title")}</h3>
            <p>{t("account.invite.text")}</p>
          </div>
          <GoButton type="button" onClick={() => setDialog(true)}>
            {t("account.invite.create")}
          </GoButton>
        </section>
      </Target>
      <AccessKeys narrow={narrow} />
      {passwordSession && (
        <Target id="account.sign-out">
          <section className="acc-row-card">
            <span className="acc-tile" aria-hidden="true">
              <LogOutIcon size={18} />
            </span>
            <div className="acc-row-text">
              <b>{t("account.settings.out.title")}</b>
              <span>{t("account.settings.out.sub")}</span>
            </div>
            <button
              type="button"
              className="acc-danger"
              disabled={signingOut}
              onClick={() => {
                setSigningOut(true);
                void signOutOrSay().then((out) => out || setSigningOut(false));
              }}
            >
              {signingOut ? t("settings.general.signingOut") : t("settings.general.signOut")}
            </button>
          </section>
        </Target>
      )}
      {dialog && <CreateAccessDialog onClose={() => setDialog(false)} />}
    </div>
  );
}

// ---------- the account ----------

/** The details of the signed-in account, read when the page opens and again after each change it makes. */
function useDetails() {
  const details = useAccount((store) => store.details);
  const [failed, setFailed] = useState(false);
  const reload = useCallback(() => {
    setFailed(false);
    loadDetails().catch(() => setFailed(true));
  }, []);
  useEffect(() => {
    loadDetails().catch(() => setFailed(true));
  }, []);
  return { details, failed, reload };
}

function ReadyAccount({ narrow }: { narrow: boolean }) {
  const { details, failed, reload } = useDetails();
  const [dialog, setDialog] = useState<Dialog | null>(null);
  const close = () => setDialog(null);
  if (!details)
    return failed ? (
      <div className="acc-set">
        <Alert tone="bad" live="assertive">
          {t("account.settings.loadFailed")}{" "}
          <button type="button" className="acc-link" onClick={reload}>
            {t("account.retry")}
          </button>
        </Alert>
      </div>
    ) : (
      <AccountShapes />
    );
  return (
    <div className="acc-set" data-narrow={narrow || undefined} style={botTokens(details.person.color ?? "green")}>
      <Hero details={details} />
      <Protection
        details={details}
        narrow={narrow}
        onTwoSteps={() => setDialog({ kind: "two-on" })}
        onManage={() => setDialog({ kind: "two-manage" })}
      />
      <SignInRows
        details={details}
        narrow={narrow}
        onEmail={() => setDialog({ kind: "email" })}
        onPassword={() => setDialog({ kind: "password" })}
        onTwoSteps={() => setDialog({ kind: "two-on" })}
        onManage={() => setDialog({ kind: "two-manage" })}
        onNewCodes={() => setDialog({ kind: "two-codes" })}
      />
      <Devices
        details={details}
        narrow={narrow}
        onEnd={(device) => setDialog({ kind: "end", device })}
        onOthers={() => setDialog({ kind: "others" })}
      />
      {/* (stage 3) What someone invited used this month and the limit they have: theirs alone. The server's owner has no organization limit. */}
      {details.person.role !== "owner" && <OwnUsage />}
      {/* The access keys are the install owner's: someone invited has none to make. */}
      {details.person.role === "owner" && <AccessKeys password narrow={narrow} />}
      <SignOutCard />
      {dialog?.kind === "password" && <ChangePasswordDialog onClose={close} />}
      {dialog?.kind === "email" && <ChangeEmailDialog onClose={close} />}
      {dialog?.kind === "two-on" && <TurnOnTwoSteps onClose={close} />}
      {dialog?.kind === "two-manage" && (
        <ManageTwoSteps
          onClose={close}
          onNewCodes={() => setDialog({ kind: "two-codes" })}
          onTurnOff={() => setDialog({ kind: "two-off" })}
        />
      )}
      {dialog?.kind === "two-off" && <TurnOffTwoSteps onClose={close} />}
      {dialog?.kind === "two-codes" && <NewBackupCodes onClose={close} />}
      {dialog?.kind === "end" && (
        <EndDeviceDialog
          device={{
            id: dialog.device.id,
            name: deviceName(dialog.device),
            lastSeenAt: dialog.device.lastSeenAt,
            current: dialog.device.current,
          }}
          onClose={close}
        />
      )}
      {dialog?.kind === "others" && <EndOthersDialog onClose={close} />}
      {dialog?.kind === "create" && <CreateAccessDialog onClose={close} />}
    </div>
  );
}

function monthYear(iso: string) {
  return new Intl.DateTimeFormat(getLocale(), { month: "long", year: "numeric" }).format(new Date(iso));
}

/** The person's card: name, e-mail, "Owner since", colour. "Edit" turns the name into a field. */
function Hero({ details }: { details: AccountDetails }) {
  const { person } = details;
  const membership = useMembership(); // someone invited: their role in the organization in view, where the owner has the crown
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(person.name);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);

  useEffect(() => {
    if (!saved) return;
    const timer = window.setTimeout(() => setSaved(false), 2200);
    return () => window.clearTimeout(timer);
  }, [saved]);

  const patch = async (change: { name?: string; color?: string }) => {
    setBusy(true);
    setError(null);
    try {
      const next = await accountApi.update(change);
      setDetails(next);
      if (change.name !== undefined)
        useApp.setState((state) =>
          state.settings ? { settings: { ...state.settings, userName: next.person.name } } : state,
        );
      setSaved(true);
      return true;
    } catch (cause) {
      setError(errorText(cause));
      return false;
    } finally {
      setBusy(false);
    }
  };
  const commit = async () => {
    const name = draft.trim();
    if (!nameOk(name)) return;
    if (name === person.name || (await patch({ name }))) setEditing(false);
  };
  return (
    <Target id="account.name">
      <section className="acc-hero" aria-label={t("account.settings.profile")}>
        <div className="acc-hero-main">
          <Badge name={person.name} color={person.color} size={88} />
          {person.role === "owner" && (
            <span className="acc-hero-crown" aria-hidden="true">
              <CrownIcon size={15} />
            </span>
          )}
          <div className="acc-hero-text">
            {editing ? (
              <input
                className="acc-hero-input"
                aria-label={t("account.settings.name")}
                value={draft}
                maxLength={60}
                autoFocus
                autoComplete="name"
                onChange={(event) => setDraft(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === "Enter") void commit();
                  if (event.key === "Escape") {
                    event.stopPropagation();
                    setDraft(person.name);
                    setEditing(false);
                  }
                }}
              />
            ) : (
              <h2 className="acc-hero-name">{person.name || t("settings.profile.noName")}</h2>
            )}
            <p className="acc-hero-mail">
              <Addresses text={person.email} />
            </p>
            <div className="acc-hero-chips">
              {person.role === "owner" ? (
                <span>
                  <CrownIcon size={12} aria-hidden="true" />
                  {t("account.settings.owner")}
                </span>
              ) : (
                membership && (
                  <span>
                    <UsersIcon size={12} aria-hidden="true" />
                    {roleName(membership.role)} · {membership.name}
                  </span>
                )
              )}
              <span>
                <CalendarDaysIcon size={12} aria-hidden="true" />
                {t("account.settings.since", { date: monthYear(details.createdAt) })}
              </span>
            </div>
          </div>
        </div>
        <div className="acc-hero-side">
          {editing ? (
            <div className="acc-hero-edit">
              <button
                type="button"
                className="acc-ghost"
                onClick={() => {
                  setDraft(person.name);
                  setEditing(false);
                  setError(null);
                }}
              >
                {t("account.cancel")}
              </button>
              <GoButton type="button" busy={busy} disabled={!nameOk(draft)} onClick={() => void commit()}>
                {t("account.settings.save")}
              </GoButton>
            </div>
          ) : (
            <button
              type="button"
              className="acc-ghost"
              onClick={() => {
                setDraft(person.name);
                setEditing(true);
              }}
            >
              <PencilIcon size={14} aria-hidden="true" />
              {t("account.settings.edit")}
            </button>
          )}
          <ColorDots value={(person.color ?? "green") as never} onChange={(color) => void patch({ color })} />
        </div>
        <div className="acc-hero-status" role="status">
          {error ? (
            <span data-tone="bad">{error}</span>
          ) : saved ? (
            <span data-tone="good">{t("account.settings.saved")}</span>
          ) : null}
        </div>
      </section>
    </Target>
  );
}

/** The ring and the two protections it counts. */
function Protection({
  details,
  narrow,
  onTwoSteps,
  onManage,
}: {
  details: AccountDetails;
  narrow: boolean;
  onTwoSteps: () => void;
  onManage: () => void;
}) {
  const protection = protectionOf(details);
  const items: [boolean, string][] = [
    [protection.devices, t("account.protect.devices")],
    [protection.twoSteps, t("account.protect.two")],
  ];
  const radius = 52;
  const length = 2 * Math.PI * radius;
  const title = t(`account.protect.${protection.level}`);
  const tone = protection.twoSteps ? "good" : protection.devices ? "warn" : "bad";
  // On a phone the two steps are a row of the list below; here the card is the desktop's.
  if (narrow) return null;
  const card = (
    <section className="acc-protect" aria-label={title} data-tone={tone} data-testid="account-protection">
      <div className="acc-ring" role="img" aria-label={t("account.protect.aria", { count: protection.count })}>
        <svg viewBox="0 0 120 120" width="116" height="116" aria-hidden="true">
          <circle cx="60" cy="60" r={radius} className="acc-ring-track" />
          <circle
            cx="60"
            cy="60"
            r={radius}
            className="acc-ring-fill"
            strokeDasharray={length}
            strokeDashoffset={length * (1 - protection.count / 2)}
            transform="rotate(-90 60 60)"
          />
        </svg>
        <span className="acc-ring-icon">
          {protection.twoSteps ? <ShieldCheckIcon size={30} /> : <ShieldAlertIcon size={30} />}
        </span>
      </div>
      <div className="acc-protect-main">
        <h3>{title}</h3>
        <ul>
          {items.map(([met, text]) => (
            <li key={text} data-on={met || undefined}>
              <span aria-hidden="true">{met && <CheckIcon size={12} />}</span>
              {text}
              <span className="sr-only">{met ? t("account.rule.met") : t("account.rule.todo")}</span>
            </li>
          ))}
        </ul>
      </div>
      <div className="acc-protect-act">
        {details.twoSteps.on ? (
          <button type="button" className="acc-ghost" onClick={onManage}>
            {t("account.settings.two.manage")}
          </button>
        ) : (
          <>
            <GoButton type="button" onClick={onTwoSteps} arrow={<ArrowRightIcon size={16} aria-hidden="true" />}>
              {t("account.protect.turnOn")}
            </GoButton>
            <span>{t("account.protect.minute")}</span>
          </>
        )}
      </div>
    </section>
  );
  // Until the two steps are on this card is where they are turned on, so the search leads here; then they have a row below.
  return details.twoSteps.on ? card : <Target id="account.two-steps">{card}</Target>;
}

/** One row of a card: a tile, two lines and what is on the right (a button, a chevron). */
function Row({
  icon,
  title,
  sub,
  tone,
  end,
  onClick,
  id,
}: {
  icon: React.ReactNode;
  title: string;
  sub: React.ReactNode;
  tone?: "on" | "warn";
  end?: React.ReactNode;
  onClick?: () => void;
  id: string;
}) {
  const body = (
    <>
      <span className="acc-tile" data-tone={tone} aria-hidden="true">
        {icon}
      </span>
      <span className="acc-row-text">
        <b>{title}</b>
        <span>{sub}</span>
      </span>
      {end}
    </>
  );
  return onClick ? (
    <Target id={id} className="acc-row-target">
      <button type="button" className="acc-row" onClick={onClick}>
        {body}
      </button>
    </Target>
  ) : (
    <Target id={id} className="acc-row-target">
      <div className="acc-row">{body}</div>
    </Target>
  );
}

const PillLabel = ({ children }: { children: React.ReactNode }) => <span className="acc-pillbtn">{children}</span>;

function SignInRows({
  details,
  narrow,
  onEmail,
  onPassword,
  onTwoSteps,
  onManage,
  onNewCodes,
}: {
  details: AccountDetails;
  narrow: boolean;
  onEmail: () => void;
  onPassword: () => void;
  onTwoSteps: () => void;
  onManage: () => void;
  onNewCodes: () => void;
}) {
  const two = details.twoSteps;
  const low = two.on && two.backupCodesLeft <= 2;
  const chevron = <ChevronRightIcon size={17} className="acc-chev" aria-hidden="true" />;
  return (
    <section className="acc-block" aria-labelledby="acc-signin-head">
      <h3 id="acc-signin-head" className="acc-block-title">
        {t("account.settings.signinHead")}
      </h3>
      <div className="acc-panel">
        <Row
          id="account.email"
          icon={<MailIcon size={18} />}
          title={t("account.settings.email")}
          sub={<Addresses text={details.person.email} />}
          onClick={onEmail}
          end={narrow ? chevron : <PillLabel>{t("account.settings.emailChange")}</PillLabel>}
        />
        <Row
          id="account.password"
          icon={<KeyRoundIcon size={18} />}
          title={t("account.settings.password")}
          sub={t("account.settings.passwordAge", { ago: agoText(details.passwordChangedAt) })}
          onClick={onPassword}
          end={narrow ? chevron : <PillLabel>{t("account.settings.passwordChange")}</PillLabel>}
        />
        {(narrow || two.on) && (
          <Row
            id="account.two-steps"
            icon={low ? <TriangleAlertIcon size={18} /> : <ShieldCheckIcon size={18} />}
            tone={low ? "warn" : two.on ? "on" : undefined}
            title={narrow ? t("account.settings.two.short") : t("account.settings.two")}
            sub={
              two.on
                ? low
                  ? t("account.settings.two.low", { count: two.backupCodesLeft })
                  : t("account.settings.two.on", { count: two.backupCodesLeft })
                : t("account.settings.two.off")
            }
            onClick={two.on ? (low ? onNewCodes : onManage) : onTwoSteps}
            end={
              <span className="acc-pillbtn" data-primary={two.on ? undefined : ""}>
                {two.on
                  ? low
                    ? t("account.settings.two.newCodes")
                    : t("account.settings.two.manage")
                  : t("account.settings.two.turnOn")}
              </span>
            }
          />
        )}
      </div>
    </section>
  );
}

const DeviceIcon = ({ device }: { device: AccountDevice }) =>
  device.phone ? (
    <SmartphoneIcon size={18} />
  ) : /mac|windows|linux/i.test(device.os ?? "") ? (
    <MonitorIcon size={18} />
  ) : (
    <LaptopIcon size={18} />
  );

function Devices({
  details,
  narrow,
  onEnd,
  onOthers,
}: {
  details: AccountDetails;
  narrow: boolean;
  onEnd: (device: AccountDevice) => void;
  onOthers: () => void;
}) {
  const devices = connectedDevices(details);
  const others = devices.filter((device) => !device.current).length;
  return (
    <Target id="account.devices" className="acc-block">
      <div className="acc-block-head">
        <div>
          <h3 className="acc-block-title">{t("account.settings.devices")}</h3>
          <p className="acc-block-sub">{t("account.settings.devices.sub")}</p>
        </div>
        {others > 0 && !narrow && (
          <button type="button" className="acc-ghost" onClick={onOthers}>
            {t("account.settings.devices.others")}
          </button>
        )}
      </div>
      <ul className={clsx("acc-devices", narrow && "acc-panel")} aria-label={t("account.settings.devices")}>
        {devices.map((device) => (
          <li key={device.id} className="acc-device" data-current={device.current || undefined}>
            <span className="acc-tile" data-tone={device.current ? "on" : undefined} aria-hidden="true">
              <DeviceIcon device={device} />
            </span>
            <div className="acc-device-text">
              <b>{deviceName(device)}</b>
              {device.current ? (
                <span className="acc-here">
                  <i aria-hidden="true" />
                  {t("account.settings.devices.this")}
                </span>
              ) : (
                <span>{t("account.settings.devices.seen", { ago: agoText(device.lastSeenAt) })}</span>
              )}
            </div>
            {!device.current && (
              <button
                type="button"
                className="acc-ghost acc-end"
                aria-label={`${t("account.settings.devices.end")}: ${deviceName(device)}`}
                onClick={() => onEnd(device)}
              >
                {narrow ? <ChevronRightIcon size={17} aria-hidden="true" /> : t("account.settings.devices.end")}
              </button>
            )}
          </li>
        ))}
        {devices.length <= 1 && <li className="acc-devices-empty">{t("account.settings.devices.empty")}</li>}
      </ul>
      {others > 0 && narrow && (
        <button type="button" className="acc-ghost acc-wide" onClick={onOthers}>
          {t("account.settings.devices.others")}
        </button>
      )}
    </Target>
  );
}

function SignOutCard() {
  const [busy, setBusy] = useState(false);
  const person = usePerson((state) => state.person !== null); // "Your bots keep working" is the owner's: someone invited has none
  return (
    <Target id="account.sign-out">
      <section className="acc-row-card">
        <span className="acc-tile" aria-hidden="true">
          <LogOutIcon size={18} />
        </span>
        <div className="acc-row-text">
          <b>{t("account.settings.out.title")}</b>
          <span>{person ? t("people.signOut.sub") : t("account.settings.out.sub")}</span>
        </div>
        <button
          type="button"
          className="acc-danger"
          disabled={busy}
          onClick={() => {
            setBusy(true);
            void signOutOrSay().then((out) => out || setBusy(false));
          }}
        >
          {busy ? t("settings.general.signingOut") : t("settings.general.signOut")}
        </button>
      </section>
    </Target>
  );
}
