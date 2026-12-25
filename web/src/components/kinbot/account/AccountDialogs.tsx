// The small dialogs of Settings › Your account (board "39 · Sua conta"): change the password, change the e-mail, end a device,
// sign out of the others, and make the account on an install from before accounts. Each asks for what it needs, keeps what was
// typed when it fails, and says why in the page's words (one per refusal `code`).
import { reloadSignedIn } from "../../../lib/pageKey";
import { useEffect, useMemo, useState, type FormEvent, type ReactNode } from "react";
import { BotIcon, KeyRoundIcon, MailIcon, UserRoundIcon } from "../../../icons";
import { t } from "../../../lib/i18n";
import type { FoundKey } from "../../../../../shared/access-keys.mts";
import { AccountError, accountApi } from "../../../lib/kinbot/account/accountApi";
import {
  agoText,
  emailCheck,
  errorText,
  nameOk,
  passwordOk,
  repeatWrong,
  rulesOf,
  type BadgeColor,
} from "../../../lib/kinbot/account/accountModel";
import { loadDetails, refreshAccountState, setDetails, useAccount } from "../../../lib/kinbot/account/accountStore";
import { accessPose, pose, type AccessFocus } from "../../../lib/kinbot/account/accessPose";
import type { CrewPose } from "../../../lib/kinbot/crewReactions";
import { useCrew } from "../../../lib/kinbot/useCrew";
import { botTokens } from "../../../lib/kinbot/botTokens";
import { toast, useApp } from "../../../store";
import { Modal } from "../../ui";
import { Checkbox } from "../Checkbox";
import { OnboardingCrew } from "../OnboardingCrew";
import { BadgeStrip } from "./BadgeStrip";
import { KeepKeys } from "./KeepKeys";
import { AccountField, Alert, GoButton, PasswordField, RuleChips, StrengthMeter, WeakHint } from "./AccountFields";

/** The frame of an account dialog: a title, a line under it, the body and a row of buttons. */
export function AccountDialog({
  title,
  sub,
  eyebrow,
  stage,
  color,
  onClose,
  onDismiss,
  children,
  actions,
  onSubmit,
}: {
  title: string;
  sub?: string;
  /** A small line above the title ("TURN ON · 1 OF 3"). */
  eyebrow?: string | null;
  /** What stands over the title, on the dialog's own sky: Kinbot and the crew. It also makes the dialog wider. */
  stage?: ReactNode;
  /** The colour it wears, when it isn't the account's (one that is being made). */
  color?: string;
  onClose: () => void;
  /** The click outside and Esc, when they must not close it (the backup codes are shown once). */
  onDismiss?: () => void;
  children?: ReactNode;
  actions: ReactNode;
  onSubmit?: () => void;
}) {
  const own = useAccount((store) => store.details?.person.color ?? store.state?.known?.color ?? null);
  return (
    <Modal
      label={title}
      bare
      onClose={onClose}
      onDismiss={onDismiss}
      className={stage ? "w-[min(540px,calc(var(--screen-w)*0.94))]" : "w-[min(460px,calc(var(--screen-w)*0.94))]"}
    >
      <form
        className="acc-dialog"
        style={botTokens(color ?? own ?? "green")}
        onSubmit={(event: FormEvent) => {
          event.preventDefault();
          onSubmit?.();
        }}
        noValidate
      >
        {stage && <div className="acc-dialog-stage">{stage}</div>}
        {eyebrow && <p className="acc-dialog-eyebrow">{eyebrow}</p>}
        <h2 className="acc-dialog-title">{title}</h2>
        {sub && <p className="acc-dialog-sub">{sub}</p>}
        <div className="acc-dialog-body">{children}</div>
        <div className="acc-dialog-actions">{actions}</div>
      </form>
    </Modal>
  );
}

export const Cancel = ({ onClose, label = t("account.cancel") }: { onClose: () => void; label?: string }) => (
  <button type="button" className="acc-ghost" onClick={onClose}>
    {label}
  </button>
);

/** What a dialog does when a request is refused: the code's words in the banner, and the busy state ends. */
export function useAttempt() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [code, setCode] = useState<string | null>(null);
  const run = async (work: () => Promise<void>) => {
    setBusy(true);
    setError(null);
    setCode(null);
    try {
      await work();
    } catch (cause) {
      setError(errorText(cause));
      setCode(cause instanceof AccountError ? cause.code : "unknown");
    } finally {
      setBusy(false);
    }
  };
  return { busy, error, code, run, clear: () => setError(null) };
}

export function ChangePasswordDialog({ onClose }: { onClose: () => void }) {
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [repeat, setRepeat] = useState("");
  const [others, setOthers] = useState(true);
  const attempt = useAttempt();
  const valid = !!current && passwordOk(next) && rulesOf(next, repeat).same;
  const mismatch = repeatWrong(next, repeat);
  const submit = () =>
    valid &&
    void attempt.run(async () => {
      await accountApi.changePassword({ password: current, next, signOutOthers: others });
      toast(t("account.pass.done"));
      await loadDetails().catch(() => {});
      onClose();
    });
  return (
    <AccountDialog
      title={t("account.pass.title")}
      sub={t("account.pass.sub")}
      onClose={onClose}
      onSubmit={submit}
      actions={
        <>
          <Cancel onClose={onClose} />
          <GoButton busy={attempt.busy} disabled={!valid}>
            {t("account.pass.submit")}
          </GoButton>
        </>
      }
    >
      <PasswordField
        id="acc-pass-current"
        label={t("account.field.current")}
        icon={KeyRoundIcon}
        autoComplete="current-password"
        name="current-password"
        autoFocus
        value={current}
        onChange={(value) => {
          setCurrent(value);
          attempt.clear();
        }}
        state={attempt.code === "wrong" ? "bad" : null}
        note={attempt.code === "wrong" || attempt.code === "wait" ? attempt.error : null}
      />
      <PasswordField
        id="acc-pass-new"
        label={t("account.field.new")}
        icon={KeyRoundIcon}
        autoComplete="new-password"
        name="new-password"
        value={next}
        onChange={setNext}
        state={passwordOk(next) ? "good" : null}
      />
      <PasswordField
        id="acc-pass-repeat"
        label={t("account.field.repeatNew")}
        icon={KeyRoundIcon}
        autoComplete="new-password"
        name="repeat-password"
        value={repeat}
        onChange={setRepeat}
        state={rulesOf(next, repeat).same ? "good" : mismatch ? "warn" : null}
        note={mismatch ? t("account.mismatch") : null}
      />
      <StrengthMeter password={next} />
      <WeakHint password={next} />
      <RuleChips password={next} repeat={repeat} />
      <label className="acc-check">
        <Checkbox checked={others} onChange={(event) => setOthers(event.target.checked)} />
        <span>{t("account.pass.others")}</span>
      </label>
      {attempt.error && attempt.code !== "wrong" && attempt.code !== "wait" && (
        <Alert tone="bad" live="assertive">
          {attempt.error}
        </Alert>
      )}
    </AccountDialog>
  );
}

export function ChangeEmailDialog({ onClose }: { onClose: () => void }) {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const attempt = useAttempt();
  const mail = emailCheck(email);
  const valid = mail === "ok" && !!password;
  const submit = () =>
    valid &&
    void attempt.run(async () => {
      setDetails(await accountApi.update({ email: email.trim(), password }));
      void refreshAccountState();
      toast(t("account.mail.done"));
      onClose();
    });
  return (
    <AccountDialog
      title={t("account.mail.title")}
      sub={t("account.mail.sub")}
      onClose={onClose}
      onSubmit={submit}
      actions={
        <>
          <Cancel onClose={onClose} />
          <GoButton busy={attempt.busy} disabled={!valid}>
            {t("account.mail.submit")}
          </GoButton>
        </>
      }
    >
      <AccountField
        id="acc-mail-new"
        label={t("account.field.newEmail")}
        icon={MailIcon}
        type="email"
        inputMode="email"
        autoComplete="email"
        name="email"
        autoFocus
        value={email}
        onChange={(value) => {
          setEmail(value);
          attempt.clear();
        }}
        state={mail === "ok" ? "good" : attempt.code === "email" ? "bad" : null}
        note={attempt.code === "email" ? attempt.error : null}
      />
      <PasswordField
        id="acc-mail-password"
        label={t("account.field.yourPassword")}
        icon={KeyRoundIcon}
        autoComplete="current-password"
        name="password"
        value={password}
        onChange={(value) => {
          setPassword(value);
          attempt.clear();
        }}
        state={attempt.code === "wrong" ? "bad" : null}
        note={attempt.code === "wrong" || attempt.code === "wait" ? attempt.error : null}
      />
      <p className="acc-dialog-note">{t("account.mail.note")}</p>
      {attempt.error && attempt.code !== "wrong" && attempt.code !== "wait" && attempt.code !== "email" && (
        <Alert tone="bad" live="assertive">
          {attempt.error}
        </Alert>
      )}
    </AccountDialog>
  );
}

/** Ends one device. The one in use ends too, and the page goes to the door. */
export function EndDeviceDialog({
  device,
  onClose,
}: {
  device: { id: string; name: string; lastSeenAt: string; current: boolean };
  onClose: () => void;
}) {
  const attempt = useAttempt();
  const confirm = () =>
    void attempt.run(async () => {
      const reply = await accountApi.endDevice(device.id);
      if ("person" in reply) setDetails(reply);
      else window.location.reload(); // this very device: signed out, back to the door
      onClose();
    });
  return (
    <AccountDialog
      title={t("account.end.title", { device: device.name })}
      sub={t("account.end.text", { ago: agoText(device.lastSeenAt) })}
      onClose={onClose}
      onSubmit={confirm}
      actions={
        <>
          <Cancel onClose={onClose} />
          <GoButton busy={attempt.busy} tone="danger">
            {t("account.end.confirm")}
          </GoButton>
        </>
      }
    >
      {attempt.error && (
        <Alert tone="bad" live="assertive">
          {attempt.error}
        </Alert>
      )}
    </AccountDialog>
  );
}

export function EndOthersDialog({ onClose }: { onClose: () => void }) {
  const attempt = useAttempt();
  const confirm = () =>
    void attempt.run(async () => {
      setDetails(await accountApi.signOutOthers());
      onClose();
    });
  return (
    <AccountDialog
      title={t("account.end.others.title")}
      sub={t("account.end.others.text")}
      onClose={onClose}
      onSubmit={confirm}
      actions={
        <>
          <Cancel onClose={onClose} />
          <GoButton busy={attempt.busy} tone="danger">
            {t("account.end.others.confirm")}
          </GoButton>
        </>
      }
    >
      {attempt.error && (
        <Alert tone="bad" live="assertive">
          {attempt.error}
        </Alert>
      )}
    </AccountDialog>
  );
}

/**
 * Makes the account on an install from before accounts (the invitation, and the way to opening Kinbot to the internet).
 * Whoever has today's app password confirms it; that password can stay as the account's, or be replaced by a new one.
 * Nothing locks until it is made, and once it is, the page goes to the door.
 */
export function CreateAccessDialog({ onClose, reason }: { onClose: () => void; reason?: "remote" }) {
  const [name, setName] = useState(() => useApp.getState().settings?.userName ?? "");
  const [email, setEmail] = useState("");
  const [appPassword, setAppPassword] = useState("");
  const [own, setOwn] = useState(false);
  const [password, setPassword] = useState("");
  const [repeat, setRepeat] = useState("");
  const [needsToday, setNeedsToday] = useState<boolean | null>(null);
  // Before opening Kinbot to the internet the dialog first says why (board "Antes de abrir para a internet"), and only then asks.
  const [intro, setIntro] = useState(reason === "remote");
  const [color, setColor] = useState<BadgeColor>("green");
  const [found, setFound] = useState<FoundKey[] | null>(null);
  const [focus, setFocus] = useState<AccessFocus>(null);
  const [peek, setPeek] = useState(false);
  const attempt = useAttempt();
  const rest = useMemo<CrewPose>(() => {
    if (intro) return pose("curious", t("account.invite.remote.bubble.title"), t("account.invite.remote.bubble.sub"));
    return (
      accessPose(focus, { peeking: peek, name: name.trim() }) ??
      pose("happy", t("account.invite.bubble.title"), t("account.invite.bubble.sub"))
    );
  }, [intro, focus, peek, name]);
  const { view, send } = useCrew(rest);
  useEffect(() => send({ type: "arrive" }), [send]);
  const at = (field: AccessFocus) => ({
    onFocus: () => {
      setFocus(field);
      setPeek(false);
    },
    onBlur: () => setFocus(null),
  });
  const stage = <OnboardingCrew view={view} lamp="ok" narrow />;

  // Does today's password exist? The gateway says.
  useEffect(() => {
    let live = true;
    void refreshAccountState().then((account) => live && setNeedsToday(account?.appPassword ?? false));
    return () => {
      live = false;
    };
  }, []);
  const confirms = needsToday === true;
  // With no password today there is none to keep: the new one is required.
  const choosing = own || needsToday === false;
  const valid =
    nameOk(name) &&
    emailCheck(email) === "ok" &&
    (!confirms || !!appPassword) &&
    (!choosing || (passwordOk(password) && rulesOf(password, repeat).same));
  const submit = (keys?: string[]) =>
    valid &&
    void attempt.run(async () => {
      const made = accountApi.create({
        name: name.trim(),
        email: email.trim(),
        color,
        remember: true,
        ...(confirms ? { appPassword } : {}),
        ...(choosing ? { password } : {}),
        ...(keys ? { keys } : {}),
      });
      try {
        await made;
      } catch (cause) {
        if (cause instanceof AccountError && cause.code === "keys-found") return setFound(cause.keys);
        setFound(null);
        throw cause;
      }
      reloadSignedIn();
    });
  if (found)
    return (
      <KeepKeys
        keys={found}
        busy={attempt.busy}
        onKeep={() => submit(found.map((key) => key.id))}
        onClose={() => setFound(null)}
      />
    );
  if (intro)
    return (
      <AccountDialog
        title={t("account.invite.remote.title")}
        sub={t("account.invite.remote.text")}
        stage={stage}
        color={color}
        onClose={onClose}
        onSubmit={() => setIntro(false)}
        actions={
          <>
            <Cancel onClose={onClose} />
            <GoButton>{t("account.invite.create")}</GoButton>
          </>
        }
      >
        <ul className="acc-points">
          <li>
            <span className="acc-tile" data-tone="on" aria-hidden="true">
              <KeyRoundIcon size={18} />
            </span>
            {t("account.invite.remote.only")}
          </li>
          <li>
            <span className="acc-tile" data-tone="on" aria-hidden="true">
              <BotIcon size={18} />
            </span>
            {t("account.invite.remote.bots")}
          </li>
        </ul>
      </AccountDialog>
    );
  return (
    <AccountDialog
      title={t("account.invite.dialog.title")}
      sub={t("account.invite.dialog.text")}
      stage={stage}
      color={color}
      onClose={onClose}
      onSubmit={() => submit()}
      actions={
        <>
          <Cancel onClose={onClose} />
          <GoButton busy={attempt.busy || needsToday === null} disabled={!valid}>
            {t("account.invite.submit")}
          </GoButton>
        </>
      }
    >
      <BadgeStrip name={name} color={color} onColor={setColor} />
      <AccountField
        id="acc-create-name"
        {...at("name")}
        label={t("account.field.name")}
        icon={UserRoundIcon}
        autoComplete="name"
        name="name"
        autoFocus
        value={name}
        onChange={setName}
        state={nameOk(name) ? "good" : null}
        note={attempt.code === "name" ? attempt.error : null}
      />
      <AccountField
        id="acc-create-email"
        {...at("email")}
        label={t("account.field.email")}
        icon={MailIcon}
        type="email"
        inputMode="email"
        autoComplete="username"
        name="email"
        value={email}
        onChange={setEmail}
        state={emailCheck(email) === "ok" ? "good" : attempt.code === "email" ? "bad" : null}
        note={attempt.code === "email" ? attempt.error : null}
      />
      {confirms && (
        <>
          <p className="acc-dialog-note">{t("account.invite.confirm")}</p>
          <PasswordField
            id="acc-create-today"
            {...at("password")}
            onPeek={setPeek}
            label={t("account.field.appPassword")}
            icon={KeyRoundIcon}
            autoComplete="current-password"
            name="current-password"
            value={appPassword}
            onChange={setAppPassword}
            state={attempt.code === "wrong" ? "bad" : null}
            note={attempt.code === "wrong" || attempt.code === "wait" ? attempt.error : null}
          />
          <label className="acc-check">
            <Checkbox checked={!own} onChange={(event) => setOwn(!event.target.checked)} />
            <span>{t("account.invite.keep")}</span>
          </label>
        </>
      )}
      {choosing && (
        <>
          <div className="acc-two">
            <PasswordField
              id="acc-create-password"
              {...at("password")}
              onPeek={setPeek}
              label={t("account.field.password")}
              icon={KeyRoundIcon}
              autoComplete="new-password"
              name="new-password"
              value={password}
              onChange={setPassword}
              state={passwordOk(password) ? "good" : null}
            />
            <PasswordField
              id="acc-create-repeat"
              {...at("repeat")}
              onPeek={setPeek}
              label={t("account.field.repeat")}
              icon={KeyRoundIcon}
              autoComplete="new-password"
              name="repeat-password"
              value={repeat}
              onChange={setRepeat}
              state={rulesOf(password, repeat).same ? "good" : repeatWrong(password, repeat) ? "warn" : null}
              note={repeatWrong(password, repeat) ? t("account.mismatch") : null}
            />
          </div>
          <StrengthMeter password={password} />
          <WeakHint password={password} />
          <RuleChips password={password} repeat={repeat} />
        </>
      )}
      {attempt.error && !["wrong", "wait", "email", "name"].includes(attempt.code ?? "") && (
        <Alert tone="bad" live="assertive">
          {attempt.error}
        </Alert>
      )}
    </AccountDialog>
  );
}
