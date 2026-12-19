// The screens at the door that are not the sign-in: a Kinbot nobody set up yet, a link that was used, a new password from the
// command's link, a gateway that can't read its account, and a gateway nobody can reach. They stand in the same night scene
// as the sign-in (so the door looks like one place) and say in plain words what to do.
import { useEffect, useState, type FormEvent, type ReactNode } from "react";
import { ArrowRightIcon, KeyRoundIcon } from "../../../icons";
import { t } from "../../../lib/i18n";
import { botTokens } from "../../../lib/kinbot/botTokens";
import { AccountError, accountApi } from "../../../lib/kinbot/account/accountApi";
import { gatewayLostSecrets } from "../../../lib/kinbot/account/gatewayState";
import { spendLink } from "../../../lib/kinbot/account/accountLink";
import { knownEmail } from "../../../lib/kinbot/account/accountStore";
import { rememberedChoice } from "../../../lib/kinbot/account/rememberChoice";
import { COMMANDS, errorText, passwordOk, repeatWrong, rulesOf } from "../../../lib/kinbot/account/accountModel";
import { KinbotMark } from "../KinbotMark";
import type { KinbotMood } from "../../../lib/kinbot/kinbotMood";
import {
  Alert,
  CommandBox,
  GoButton,
  PasswordField,
  RuleChips,
  StrengthMeter,
  TextButton,
  WeakHint,
} from "./AccountFields";
import { AccountStage, type StageBubble } from "./AccountStage";
import { DoorLanguage } from "./SignIn";

/** The night scene with one card on it: the frame every screen of the door but the sign-in uses. */
export function DoorFrame({
  children,
  mood = "idle",
  bubble = null,
  awake = 0,
  label,
  language = true,
}: {
  children: ReactNode;
  mood?: KinbotMood;
  bubble?: StageBubble | null;
  awake?: number;
  label?: string;
  /** Over the running app the language is the app's: there is no choice to offer. */
  language?: boolean;
}) {
  return (
    <div className="acc-door" style={botTokens("green")}>
      <AccountStage awake={awake} kinbot={mood} bubble={bubble}>
        {language && <DoorLanguage />}
        <div className="acc-card" role="region" aria-label={label}>
          {children}
        </div>
      </AccountStage>
    </div>
  );
}

function Head({ title, text, mood = "idle" }: { title: string; text?: string; mood?: KinbotMood }) {
  return (
    <div className="acc-me">
      <KinbotMark size={52} mood={mood} />
      <div>
        <h1 className="acc-card-title">{title}</h1>
        {text && <p className="acc-card-sub">{text}</p>}
      </div>
    </div>
  );
}

/** A Kinbot nobody set up yet, and no link: only whoever has the computer can get one. */
export function MissingLink() {
  return (
    <DoorFrame mood="sleeping" label={t("account.missing.title")}>
      <Head title={t("account.missing.title")} text={t("account.missing.text")} mood="sleeping" />
      <CommandBox command={COMMANDS.setupLink} />
    </DoorFrame>
  );
}

/** A link that was already used or that went stale. With an account made, "just sign in" is the way on. */
export function UsedLink({
  kind,
  signedUp,
  onSignIn,
  action,
}: {
  kind: "setup" | "password";
  signedUp: boolean;
  onSignIn: () => void;
  /** The button's words, when the way on is not the sign-in. */
  action?: string;
}) {
  return (
    <DoorFrame mood="surprised" label={t("account.used.title")} language={!action}>
      <Head
        title={signedUp ? t("account.used.title") : t("account.expired.title")}
        text={signedUp ? t("account.used.text") : t("account.expired.text")}
        mood="surprised"
      />
      {signedUp ? (
        <>
          {kind === "password" && <p className="acc-text">{t("people.passwordLink.expired")}</p>}
          {kind === "password" && <CommandBox command={COMMANDS.password} />}
          <GoButton type="button" onClick={onSignIn} arrow={<ArrowRightIcon size={16} aria-hidden="true" />}>
            {action ?? t("account.used.signIn")}
          </GoButton>
        </>
      ) : (
        <CommandBox command={COMMANDS.setupLink} />
      )}
    </DoorFrame>
  );
}

/** "Choose a new password": the page the `kinbot password` link opens. */
export function NewPassword({
  token,
  onSaved,
  onBadLink,
  onCancel,
}: {
  token: string;
  /** The password is saved. `entered` is true when signing in with it worked at once. */
  onSaved: (entered: boolean) => void;
  onBadLink: () => void;
  /** Over the running app: the way back to it, with nothing changed. */
  onCancel?: () => void;
}) {
  const [password, setPassword] = useState("");
  const [repeat, setRepeat] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [peek, setPeek] = useState(false);
  const [focus, setFocus] = useState(false);
  // Over the app Kinbot still says whose it is; the reset forgets this device, and then the e-mail is asked too.
  const [email] = useState(knownEmail);
  const valid = passwordOk(password) && rulesOf(password, repeat).same;
  const mismatch = repeatWrong(password, repeat);

  const submit = async (event?: FormEvent) => {
    event?.preventDefault();
    if (!valid || busy) return;
    setBusy(true);
    setError(null);
    try {
      await accountApi.resetPassword(token, password);
      spendLink();
      // Every device was signed out: this one signs in with the new password, if it is one the account knows.
      const reply = await accountApi
        .signIn({ password, remember: rememberedChoice(), ...(email ? { email } : {}) })
        .catch(() => null);
      onSaved(reply?.signedIn === true);
    } catch (cause) {
      setBusy(false);
      if (cause instanceof AccountError && cause.code === "bad-link") return onBadLink();
      setError(errorText(cause));
    }
  };

  return (
    <DoorFrame
      mood={peek ? "wink" : focus ? "sleeping" : "idle"}
      bubble={
        focus ? { title: t("account.signin.bubble.typing.title"), sub: t("account.signin.bubble.typing.sub") } : null
      }
      awake={Math.min(5, Math.ceil(password.length / 3))}
      label={t("account.newpass.title")}
      language={!onCancel}
    >
      <Head title={t("account.newpass.title")} text={t("account.newpass.sub")} />
      <div className="acc-er" data-open={error ? "" : undefined}>
        <div>
          {error && (
            <Alert tone="bad" live="assertive">
              {error}
            </Alert>
          )}
        </div>
      </div>
      <form className="acc-stack" onSubmit={submit} noValidate>
        <PasswordField
          id="acc-reset-password"
          label={t("account.field.new")}
          icon={KeyRoundIcon}
          autoComplete="new-password"
          name="new-password"
          autoFocus
          value={password}
          onChange={setPassword}
          state={passwordOk(password) ? "good" : null}
          onFocus={() => setFocus(true)}
          onBlur={() => setFocus(false)}
          onPeek={setPeek}
        />
        <PasswordField
          id="acc-reset-repeat"
          label={t("account.field.repeatNew")}
          icon={KeyRoundIcon}
          autoComplete="new-password"
          name="repeat-password"
          value={repeat}
          onChange={setRepeat}
          state={rulesOf(password, repeat).same ? "good" : mismatch ? "warn" : null}
          note={mismatch ? t("account.mismatch") : null}
          onFocus={() => setFocus(true)}
          onBlur={() => setFocus(false)}
          onPeek={setPeek}
        />
        <StrengthMeter password={password} />
        <WeakHint password={password} />
        <RuleChips password={password} repeat={repeat} />
        <GoButton busy={busy} disabled={!valid} arrow={<ArrowRightIcon size={16} aria-hidden="true" />}>
          {busy ? t("account.newpass.busy") : t("account.newpass.submit")}
        </GoButton>
        {onCancel && (
          <div className="acc-row-end">
            <TextButton onClick={onCancel}>{t("account.cancel")}</TextButton>
          </div>
        )}
      </form>
    </DoorFrame>
  );
}

/** The gateway has an account it can't read (made by a newer Kinbot, or broken). Nothing opens, and it says why. */
export function UnreadableAccount({ onRetry }: { onRetry?: () => void }) {
  // (#170) The same door, closed because the file with Kinbot's password and keys is gone.
  const [secrets, setSecrets] = useState(false);
  useEffect(() => {
    let here = true;
    void gatewayLostSecrets().then((lost) => here && setSecrets(lost));
    return () => {
      here = false;
    };
  }, []);
  const title = secrets ? t("account.secrets.title") : t("account.unreadable.title");
  return (
    <DoorFrame mood="oops" label={title}>
      <Head title={title} mood="oops" />
      <div className="acc-stack">
        <p className="acc-text">{secrets ? t("account.secrets.text") : t("account.unreadable.text")}</p>
        <p className="acc-text" data-quiet="">
          {secrets ? t("account.secrets.how") : t("account.unreadable.how")}
        </p>
        <GoButton type="button" onClick={onRetry ?? (() => window.location.reload())}>
          {t("account.unreadable.retry")}
        </GoButton>
        <div className="acc-row-end">
          <TextButton onClick={() => window.location.reload()}>{t("account.unreadable.reload")}</TextButton>
        </div>
      </div>
    </DoorFrame>
  );
}

/** The door could not be reached at all: not a sign-in problem, and it tries again by itself. */
export function NoConnection({ onRetry }: { onRetry: () => void }) {
  useEffect(() => {
    const again = () => onRetry();
    const timer = window.setInterval(again, 4000);
    window.addEventListener("online", again);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener("online", again);
    };
  }, [onRetry]);
  return (
    <DoorFrame mood="surprised" label={t("account.offline.title")}>
      <Head title={t("account.offline.title")} text={t("account.offline.text")} mood="surprised" />
      <Alert tone="offline">{t("account.signin.offline")}</Alert>
    </DoorFrame>
  );
}

/** What the gateway is doing while the door decides which screen to show. */
export function Checking() {
  return (
    <div className="acc-door" style={botTokens("green")} role="status" aria-live="polite">
      <span className="sr-only">{t("account.link.checking")}</span>
      <AccountStage awake={0} kinbot="idle" bubble={null}>
        {null}
      </AccountStage>
    </div>
  );
}
