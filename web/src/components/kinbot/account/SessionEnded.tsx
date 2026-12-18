// The session ended while the app was open (board "39 · Sessão expirou"): the sign-in comes over the app and asks only for the
// password. The app stays mounted under it, so a message half written is still there when the person comes back, and so is the
// page they were on. With two steps on, the code follows in the same card (or a backup code, or the way out of having neither). "Sign out" is there for anyone who didn't mean to stay.
import { useEffect, useState, type FormEvent } from "react";
import { createPortal } from "react-dom";
import { KeyRoundIcon, MailIcon } from "../../../icons";
import { t } from "../../../lib/i18n";
import { botTokens } from "../../../lib/kinbot/botTokens";
import { AccountError, accountApi } from "../../../lib/kinbot/account/accountApi";
import {
  backupOf,
  COMMANDS,
  emailCheck,
  errorText,
  startsOver,
  waitText,
} from "../../../lib/kinbot/account/accountModel";
import { knownEmail, refreshAccountState, useAccount } from "../../../lib/kinbot/account/accountStore";
import { rememberedChoice } from "../../../lib/kinbot/account/rememberChoice";
import { resumeSession, signOutOrSay } from "../../../lib/kinbot/account/sessionActions";
import { KinbotMark } from "../KinbotMark";
import { AccountField, Alert, CodeBoxes, CommandBox, GoButton, PasswordField, TextButton } from "./AccountFields";
import { useAlone } from "./useAlone";
import { useCountdown } from "./useAccountMotion";

export function SessionEnded() {
  const ended = useAccount((store) => store.ended);
  return ended ? <Overlay /> : null;
}

function Overlay() {
  useAlone();
  const needs = useAccount((store) => store.state?.needs ?? null);
  const color = useAccount((store) => store.state?.known?.color ?? store.details?.person.color ?? null);
  const email = knownEmail();
  const [typedEmail, setTypedEmail] = useState(email ?? "");
  const [password, setPassword] = useState("");
  const [step, setStep] = useState<"password" | "code" | "backup" | "lost" | null>(null);
  // The gateway may already be waiting for the code (the password was right on another page of this tab).
  const phase = step ?? (needs === "code" ? "code" : "password");
  const [code, setCode] = useState("");
  const [backup, setBackup] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [wrongCode, setWrongCode] = useState(false);
  const [until, setUntil] = useState(0);
  const now = useCountdown(until);
  const waiting = until > now;
  // Another device's cookie is not this one's: a device that isn't known also gives its e-mail.
  const askEmail = needs === "sign-in";

  // What the gateway knows about this device decides the fields.
  useEffect(() => void refreshAccountState(), []);

  /** To another step of the card, with nothing left of the one before: a code is only good where it was typed. */
  const go = (next: "password" | "code" | "backup" | "lost") => {
    setStep(next);
    setCode("");
    setBackup("");
    setWrongCode(false);
    setError(null);
  };

  const fail = (cause: unknown) => {
    if (cause instanceof AccountError && cause.code === "wait") {
      setUntil(Date.now() + (cause.retryAfterMs || 60_000));
      return setError(null);
    }
    if (startsOver(cause)) {
      go("password");
    }
    setError(
      cause instanceof AccountError && cause.code === "wrong"
        ? phase === "code"
          ? t("account.code.wrong")
          : phase === "backup"
            ? t("account.code.wrongBackup")
            : t("account.signin.wrong")
        : errorText(cause),
    );
  };

  const submit = async (event?: FormEvent) => {
    event?.preventDefault();
    if (busy || waiting || !password || (askEmail && emailCheck(typedEmail) !== "ok")) return;
    setBusy(true);
    setError(null);
    try {
      const reply = await accountApi.signIn({
        password,
        remember: rememberedChoice(),
        ...(typedEmail.trim() ? { email: typedEmail.trim() } : {}),
      });
      if (reply.signedIn) return void (await resumeSession());
      go("code");
    } catch (cause) {
      fail(cause);
    } finally {
      setBusy(false);
    }
  };

  const sendCode = async (typed: string, asBackup = false) => {
    if (busy || waiting) return;
    setBusy(true);
    setError(null);
    setWrongCode(false);
    try {
      await accountApi.code(asBackup ? { code: backupOf(typed), backup: true } : { code: typed });
      await resumeSession();
    } catch (cause) {
      fail(cause);
      if (cause instanceof AccountError && cause.code === "wrong" && !asBackup) {
        setWrongCode(true);
        window.setTimeout(() => setCode(""), 450);
      }
    } finally {
      setBusy(false);
    }
  };

  const banner = waiting ? (
    <Alert tone="wait">{t("account.signin.wait", { time: waitText(until - now) })}</Alert>
  ) : error ? (
    <Alert tone="bad" live="assertive">
      {error}
    </Alert>
  ) : null;

  return createPortal(
    <div className="acc-ended" data-alone="" style={botTokens(color ?? "green")} data-kin-trusted="">
      <div
        className="acc-ended-card"
        role="alertdialog"
        aria-modal="true"
        aria-labelledby="acc-ended-title"
        aria-describedby="acc-ended-text"
      >
        <div className="acc-me">
          <KinbotMark size={52} mood="happy" />
          <div>
            <h2 id="acc-ended-title" className="acc-card-title">
              {phase === "code"
                ? t("account.code.title")
                : phase === "backup"
                  ? t("account.code.backup.title")
                  : phase === "lost"
                    ? t("account.lost.title")
                    : t("account.ended.title")}
            </h2>
            <p id="acc-ended-text" className="acc-card-sub">
              {phase === "code"
                ? t("account.code.sub")
                : phase === "backup"
                  ? t("account.code.backup.sub")
                  : phase === "lost"
                    ? t("account.lost.text")
                    : t("account.ended.text")}
            </p>
          </div>
        </div>
        <div className="acc-er" data-open={banner ? "" : undefined}>
          <div>{banner}</div>
        </div>
        {phase === "password" ? (
          <form className="acc-stack" onSubmit={submit} noValidate>
            {askEmail && (
              <AccountField
                id="acc-ended-email"
                label={t("account.field.email")}
                icon={MailIcon}
                type="email"
                inputMode="email"
                autoComplete="username"
                name="email"
                value={typedEmail}
                onChange={setTypedEmail}
                state={emailCheck(typedEmail) === "ok" ? "good" : null}
              />
            )}
            <PasswordField
              id="acc-ended-password"
              label={email ? t("account.ended.field", { email }) : t("account.ended.fieldNoEmail")}
              icon={KeyRoundIcon}
              autoComplete="current-password"
              name="password"
              autoFocus
              value={password}
              onChange={(value) => {
                setPassword(value);
                setError(null);
              }}
            />
            <div className="acc-buttons">
              <TextButton onClick={() => void signOutOrSay()}>{t("account.ended.out")}</TextButton>
              <GoButton busy={busy} disabled={!password || waiting || (askEmail && emailCheck(typedEmail) !== "ok")}>
                {t("account.ended.continue")}
              </GoButton>
            </div>
          </form>
        ) : phase === "code" ? (
          <form
            className="acc-stack"
            noValidate
            onSubmit={(event) => {
              event.preventDefault();
              if (code.length === 6) void sendCode(code);
            }}
          >
            <CodeBoxes
              value={code}
              onChange={(value) => {
                setCode(value);
                setWrongCode(false);
                setError(null);
              }}
              onComplete={(value) => void sendCode(value)}
              state={wrongCode ? "bad" : null}
              disabled={busy || waiting}
              label={t("account.field.codeLabel")}
            />
            <div className="acc-links">
              <TextButton onClick={() => go("password")}>{t("account.back")}</TextButton>
              <TextButton onClick={() => go("backup")}>{t("account.code.backup")}</TextButton>
            </div>
            <div className="acc-buttons">
              <TextButton onClick={() => void signOutOrSay()}>{t("account.ended.out")}</TextButton>
              {/* The boxes send themselves; this sends them again when the connection failed. */}
              <GoButton busy={busy} disabled={code.length !== 6 || waiting || wrongCode}>
                {t("account.ended.continue")}
              </GoButton>
            </div>
          </form>
        ) : phase === "backup" ? (
          <form
            className="acc-stack"
            noValidate
            onSubmit={(event) => {
              event.preventDefault();
              if (backup.trim()) void sendCode(backup, true);
            }}
          >
            <AccountField
              id="acc-ended-backup"
              label={t("account.field.code")}
              icon={KeyRoundIcon}
              autoComplete="off"
              autoFocus
              value={backup}
              onChange={(value) => {
                setBackup(value);
                setError(null);
              }}
            />
            <div className="acc-links">
              <TextButton onClick={() => go("code")}>{t("account.back")}</TextButton>
              <TextButton onClick={() => go("lost")}>{t("account.code.lost")}</TextButton>
            </div>
            <div className="acc-buttons">
              <TextButton onClick={() => void signOutOrSay()}>{t("account.ended.out")}</TextButton>
              <GoButton busy={busy} disabled={!backup.trim() || waiting}>
                {t("account.ended.continue")}
              </GoButton>
            </div>
          </form>
        ) : (
          <div className="acc-stack">
            <CommandBox command={COMMANDS.resetTwoSteps} />
            <div className="acc-row-end">
              <TextButton onClick={() => go("password")}>{t("account.back")}</TextButton>
            </div>
          </div>
        )}
      </div>
    </div>,
    document.body,
  );
}
