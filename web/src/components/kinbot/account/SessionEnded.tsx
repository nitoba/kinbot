// The session ended while the app was open (board "39 · Sessão expirou"): the sign-in comes over the app and asks only for the
// password. The app stays mounted under it, so a message half written is still there when the person comes back, and so is the
// page they were on. With two steps on, the code follows in the same card. "Sign out" is there for anyone who didn't mean to stay.
import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { createPortal } from "react-dom";
import { KeyRoundIcon, MailIcon } from "../../../icons";
import { t } from "../../../lib/i18n";
import { botTokens } from "../../../lib/kinbot/botTokens";
import { AccountError, accountApi } from "../../../lib/kinbot/account/accountApi";
import { emailCheck, errorText, startsOver, waitText } from "../../../lib/kinbot/account/accountModel";
import { clearEnded, knownEmail, refreshAccountState, useAccount } from "../../../lib/kinbot/account/accountStore";
import { reconnectApp, signOutOrSay } from "../../../lib/kinbot/account/sessionActions";
import { KinbotMark } from "../KinbotMark";
import { AccountField, Alert, CodeBoxes, GoButton, PasswordField, TextButton } from "./AccountFields";
import { useCountdown } from "./useAccountMotion";

export function SessionEnded() {
  const ended = useAccount((store) => store.ended);
  return ended ? <Overlay /> : null;
}

function Overlay() {
  const root = useRef<HTMLDivElement>(null);
  const needs = useAccount((store) => store.state?.needs ?? null);
  const color = useAccount((store) => store.state?.known?.color ?? store.details?.person.color ?? null);
  const email = knownEmail();
  const [typedEmail, setTypedEmail] = useState(email ?? "");
  const [password, setPassword] = useState("");
  const [step, setStep] = useState<"password" | "code" | null>(null);
  // The gateway may already be waiting for the code (the password was right on another page of this tab).
  const phase = step ?? (needs === "code" ? "code" : "password");
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [wrongCode, setWrongCode] = useState(false);
  const [until, setUntil] = useState(0);
  const now = useCountdown(until);
  const waiting = until > now;
  // Another device's cookie is not this one's: a device that isn't known also gives its e-mail.
  const askEmail = needs === "sign-in";

  // What the gateway knows about this device decides the fields; the app behind can't be reached while the card is up.
  useEffect(() => {
    void refreshAccountState();
    const page = document.getElementById("root");
    page?.setAttribute("inert", "");
    page?.setAttribute("aria-hidden", "true");
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    return () => {
      page?.removeAttribute("inert");
      page?.removeAttribute("aria-hidden");
      // Back where they were: the field they were writing in takes the cursor again.
      if (previous?.isConnected) previous.focus({ preventScroll: true });
    };
  }, []);

  const back = useCallback(() => {
    clearEnded();
    reconnectApp();
  }, []);

  const fail = (cause: unknown) => {
    if (cause instanceof AccountError && cause.code === "wait") {
      setUntil(Date.now() + (cause.retryAfterMs || 60_000));
      return setError(null);
    }
    if (startsOver(cause)) {
      setStep("password");
      setCode("");
    }
    setError(
      cause instanceof AccountError && cause.code === "wrong"
        ? phase === "code"
          ? t("account.code.wrong")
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
        remember: true,
        ...(typedEmail.trim() ? { email: typedEmail.trim() } : {}),
      });
      if (reply.signedIn) return back();
      setStep("code");
    } catch (cause) {
      fail(cause);
    } finally {
      setBusy(false);
    }
  };

  const sendCode = async (typed: string) => {
    if (busy || waiting) return;
    setBusy(true);
    setError(null);
    setWrongCode(false);
    try {
      await accountApi.code({ code: typed });
      back();
    } catch (cause) {
      fail(cause);
      if (cause instanceof AccountError && cause.code === "wrong") {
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
    <div className="acc-ended" ref={root} style={botTokens(color ?? "green")} data-kin-trusted="">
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
              {phase === "code" ? t("account.code.title") : t("account.ended.title")}
            </h2>
            <p id="acc-ended-text" className="acc-card-sub">
              {phase === "code" ? t("account.code.sub") : t("account.ended.text")}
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
        ) : (
          <div className="acc-stack">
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
            <div className="acc-buttons">
              <TextButton onClick={() => void signOutOrSay()}>{t("account.ended.out")}</TextButton>
              <TextButton
                onClick={() => {
                  setStep("password");
                  setError(null);
                }}
              >
                {t("account.back")}
              </TextButton>
            </div>
          </div>
        )}
      </div>
    </div>,
    document.body,
  );
}
