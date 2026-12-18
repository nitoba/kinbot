// Signing in (board "39 · Entrar", "Duas etapas" and the states beside them). A known device asks only for the password; a new
// one asks for the e-mail too. If two steps are on, the code comes next: six boxes that send themselves, or a backup code. Too
// many tries wait, with the clock on the card. A request that never reached the gateway says so and tries again by itself; it is
// never "wrong password". Errors never say whether it was the e-mail or the password. The stage behind is the night scene: the
// bots sleep until someone types, and wake up when the door opens.
import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { ArrowLeftIcon, ArrowRightIcon, KeyRoundIcon, MailIcon } from "../../../icons";
import type { AccountState } from "../../../../../shared/account.mts";
import { botTokens } from "../../../lib/kinbot/botTokens";
import type { CrewPose } from "../../../lib/kinbot/crewReactions";
import { useCrew } from "../../../lib/kinbot/useCrew";
import { useNarrow } from "../../../lib/kinbot/useNarrow";
import { OnboardingCrew } from "../OnboardingCrew";
import { t, useLocale } from "../../../lib/i18n";
import { LANGUAGE_NAMES, type Locale } from "../../../../../shared/i18n/index.mts";
import { AccountError, accountApi } from "../../../lib/kinbot/account/accountApi";
import {
  backupOf,
  COMMANDS,
  emailCheck,
  errorText,
  helloText,
  startsOver,
  waitText,
} from "../../../lib/kinbot/account/accountModel";
import { keepDraft, useAccount } from "../../../lib/kinbot/account/accountStore";
import { chooseDoorLanguage } from "../../../lib/kinbot/account/doorLanguage";
import { keepChoice, rememberedChoice } from "../../../lib/kinbot/account/rememberChoice";
import { Checkbox } from "../Checkbox";
import { Segmented } from "../Segmented";
import { AccountField, Alert, CodeBoxes, CommandBox, GoButton, PasswordField, TextButton } from "./AccountFields";
import { AccountStage, type StageBubble } from "./AccountStage";
import { useCountdown, useReducedMotion } from "./useAccountMotion";
import { KinbotMark } from "../KinbotMark";

type Phase = "password" | "code" | "backup" | "forgot" | "lost";

export const LOCALES: readonly { id: Locale; label: string }[] = [
  // i18n-ok: a language's own name
  { id: "pt-BR", label: "Português" },
  { id: "en", label: LANGUAGE_NAMES.en },
];

/** Português / English, in the corner of the door. Nobody is signed in yet, so the choice is saved after the sign-in. */
export function DoorLanguage() {
  const locale = useLocale();
  return (
    <Segmented
      className="acc-lang"
      label={t("account.language.label")}
      items={LOCALES}
      value={locale}
      onChange={chooseDoorLanguage}
    />
  );
}

/** The badge of the person at the door: their initial, in their colour, with a ring that breathes. */
export function Badge({ name, color, size = 58 }: { name: string; color: string | null; size?: number }) {
  const letter = Array.from(name.trim())[0]?.toLocaleUpperCase() ?? "·";
  return (
    <span
      className="acc-av"
      style={{ ...botTokens(color ?? "green"), width: size, height: size, fontSize: size * 0.45 }}
    >
      <span key={letter} aria-hidden="true">
        {letter}
      </span>
    </span>
  );
}

export function SignInScreen({
  state,
  onIn,
  notice: firstNotice = null,
}: {
  state: AccountState;
  onIn: () => void;
  /** A line of good news to start with ("Password changed"). */
  notice?: string | null;
}) {
  const reduced = useReducedMotion();
  const [phase, setPhase] = useState<Phase>(state.needs === "code" ? "code" : "password");
  const [forceNew, setForceNew] = useState(false);
  const known = state.known && !forceNew ? state.known : null;
  const [email, setEmail] = useState(() => useAccount.getState().draft.email);
  const [password, setPassword] = useState("");
  const [peeking, setPeeking] = useState(false);
  const [remember, setRemember] = useState(rememberedChoice);
  const [code, setCode] = useState("");
  const [backup, setBackup] = useState("");
  const [trust, setTrust] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(firstNotice);
  const [offline, setOffline] = useState(false);
  const [wrongCode, setWrongCode] = useState(false);
  const [until, setUntil] = useState(() => Date.now() + state.retryAfterMs);
  const [day, setDay] = useState(false);
  const [focused, setFocused] = useState<"email" | "password" | null>(null);
  const [reaction, setReaction] = useState<{ kind: "no" | "joy"; seq: number } | null>(null);
  const [shake, setShake] = useState(0);
  const password$ = useRef<HTMLInputElement>(null);
  const now = useCountdown(until);
  const waiting = until > now;
  const needEmail = !known;
  const person = known?.name ?? "";
  // On a phone the second step is a page of its own (board "39 · Celular · Código"): Kinbot and the crew above, no card.
  const narrow = useNarrow();
  const flat = narrow && (phase === "code" || phase === "backup");
  const phonePose = useMemo<CrewPose>(
    () =>
      day
        ? {
            host: "celebrate",
            bots: ["happy", "happy", "happy", "happy", "happy"],
            bubble: { title: t("account.signin.welcome.sub") },
          }
        : {
            host: "curious",
            bots: ["idle", "idle", "idle", "idle", "idle"],
            bubble: { title: t("account.code.bubble.phone.title"), sub: t("account.code.bubble.phone.sub") },
          },
    [day],
  );
  const { view: phoneView } = useCrew(phonePose);

  // No answer at all: ask again every few seconds and when the network says it is back. Typed fields stay as they are.
  useEffect(() => {
    if (!offline) return;
    let stopped = false;
    const ask = () =>
      void accountApi.state().then(
        (next) => {
          if (stopped) return;
          setOffline(false);
          setUntil(Date.now() + next.retryAfterMs);
        },
        () => {},
      );
    const timer = window.setInterval(ask, 4000);
    window.addEventListener("online", ask);
    return () => {
      stopped = true;
      window.clearInterval(timer);
      window.removeEventListener("online", ask);
    };
  }, [offline]);

  const fail = useCallback((cause: unknown, fallback: Phase = "password") => {
    if (cause instanceof AccountError && cause.code === "network") return void setOffline(true);
    if (cause instanceof AccountError && cause.code === "wait") {
      setUntil(Date.now() + (cause.retryAfterMs || 60_000));
      setError(null);
      return;
    }
    if (startsOver(cause)) {
      setPhase("password");
      setCode("");
      setNotice(null);
      setError(t("account.code.expired"));
      return;
    }
    const wrong = cause instanceof AccountError && cause.code === "wrong";
    if (wrong && cause instanceof AccountError && cause.retryAfterMs > 0) setUntil(Date.now() + cause.retryAfterMs);
    setError(
      wrong
        ? fallback === "password"
          ? t("account.signin.wrong")
          : fallback === "backup"
            ? t("account.code.wrongBackup")
            : t("account.code.wrong")
        : errorText(cause),
    );
    if (wrong) {
      setShake((n) => n + 1);
      setReaction((r) => ({ kind: "no", seq: (r?.seq ?? 0) + 1 }));
    }
  }, []);

  const enter = useCallback(() => {
    setError(null);
    setDay(true);
    setReaction((r) => ({ kind: "joy", seq: (r?.seq ?? 0) + 1 }));
    window.setTimeout(onIn, reduced ? 350 : 1900);
  }, [onIn, reduced]);

  const submit = async (event?: FormEvent) => {
    event?.preventDefault();
    if (busy || waiting || offline || !password || (needEmail && emailCheck(email) !== "ok")) return;
    setBusy(true);
    setError(null);
    setNotice(null);
    keepChoice(remember);
    try {
      const reply = await accountApi.signIn({
        password,
        remember,
        ...(email.trim() ? { email: email.trim() } : {}),
      });
      if (reply.signedIn) return enter();
      setPhase("code");
      setCode("");
      setWrongCode(false);
    } catch (cause) {
      fail(cause);
      password$.current?.select();
    } finally {
      setBusy(false);
    }
  };

  const sendCode = async (typed: string, asBackup: boolean) => {
    if (busy || waiting || offline) return;
    setBusy(true);
    setError(null);
    setWrongCode(false);
    try {
      await accountApi.code({ code: asBackup ? backupOf(typed) : typed, backup: asBackup, trust });
      enter();
    } catch (cause) {
      fail(cause, asBackup ? "backup" : "code");
      if (cause instanceof AccountError && cause.code === "wrong") {
        setWrongCode(true);
        if (!asBackup) window.setTimeout(() => setCode(""), reduced ? 0 : 520);
      }
    } finally {
      setBusy(false);
    }
  };

  // What the stage says and who is awake: asleep at the door, awake while typing, listening at the second step.
  const typed = password.length;
  const awake =
    phase === "code" || phase === "backup" ? 5 : phase === "password" ? Math.min(5, Math.ceil(typed / 2)) : 0;
  // Kinbot looks away once someone starts typing the password, not when the cursor lands there.
  const sleepyKinbot = focused === "password" && phase === "password" && typed > 0;
  const bubble: StageBubble | null = useMemo(() => {
    if (day) return null;
    if (offline)
      return { title: t("account.signin.bubble.offline.title"), sub: t("account.signin.bubble.offline.sub") };
    if (waiting) return { title: t("account.signin.bubble.wait.title"), sub: t("account.signin.bubble.wait.sub") };
    if (error && reaction?.kind === "no")
      return { title: t("account.signin.bubble.wrong.title"), sub: t("account.signin.bubble.wrong.sub") };
    if (phase === "code" || phase === "backup")
      return { title: t("account.code.bubble.title"), sub: t("account.code.bubble.sub") };
    if (phase === "forgot" || phase === "lost")
      return { title: t("account.signin.bubble.sleeping.title"), sub: t("account.signin.bubble.sleeping.sub") };
    if (peeking && typed > 0) return { title: t("account.setup.peek.title"), sub: t("account.setup.peek.sub") };
    if (sleepyKinbot || typed > 0)
      return { title: t("account.signin.bubble.typing.title"), sub: t("account.signin.bubble.typing.sub") };
    return { title: t("account.signin.bubble.sleeping.title"), sub: t("account.signin.bubble.sleeping.sub") };
  }, [day, offline, waiting, error, reaction, phase, peeking, sleepyKinbot, typed]);
  const mood = day
    ? "celebrate"
    : offline
      ? "surprised"
      : error && reaction?.kind === "no"
        ? "oops"
        : phase === "password"
          ? peeking
            ? "wink"
            : sleepyKinbot
              ? "sleeping"
              : "happy"
          : "idle";

  const title =
    phase === "forgot"
      ? t("account.forgot.title")
      : phase === "lost"
        ? t("account.lost.title")
        : phase === "backup"
          ? t("account.code.backup.title")
          : phase === "code"
            ? t("account.code.title")
            : known
              ? helloText(person)
              : t("account.signin.title");
  const sub =
    phase === "backup"
      ? t("account.code.backup.sub")
      : phase === "code"
        ? t("account.code.sub")
        : phase === "password"
          ? known
            ? t("account.signin.sub.known")
            : null
          : null;

  const banner = offline ? (
    <Alert tone="offline">{t("account.signin.offline")}</Alert>
  ) : waiting ? (
    <Alert tone="wait">{t("account.signin.wait", { time: waitText(until - now) })}</Alert>
  ) : error ? (
    <Alert tone="bad" live="assertive">
      {error}
    </Alert>
  ) : notice ? (
    <Alert tone="good">{notice}</Alert>
  ) : state.insecure && phase === "password" ? (
    <Alert tone="warn" live="off">
      {t("account.signin.insecure")}
    </Alert>
  ) : null;

  const toPassword = () => {
    setPhase("password");
    setCode("");
    setBackup("");
    setError(null);
  };
  const toBackup = () => {
    setPhase("backup");
    setCode("");
    setError(null);
  };
  const codeBoxes = (
    <CodeBoxes
      value={code}
      onChange={(value) => {
        setCode(value);
        setWrongCode(false);
        if (error) setError(null);
      }}
      onComplete={(value) => void sendCode(value, false)}
      state={wrongCode ? "bad" : busy || day ? "ok" : null}
      disabled={busy || waiting || offline}
      label={t("account.field.codeLabel")}
    />
  );
  const trustBox = (
    <label className="acc-check">
      <Checkbox checked={trust} onChange={(event) => setTrust(event.target.checked)} />
      <span>{t("account.code.trust")}</span>
    </label>
  );
  const backupField = (
    <AccountField
      id="acc-backup"
      label={t("account.field.code")}
      icon={KeyRoundIcon}
      autoComplete="off"
      autoFocus
      value={backup}
      onChange={(value) => {
        setBackup(value);
        if (error) setError(null);
      }}
    />
  );
  const sendBackup = (event?: FormEvent) => {
    event?.preventDefault();
    if (backup.trim()) void sendCode(backup, true);
  };

  if (flat)
    return (
      <div className="acc-door acc-flat" style={botTokens(known?.color ?? "green")} data-out={day || undefined}>
        <div className="acc-flat-page">
          <div className="acc-flat-top">
            <button type="button" className="acc-flat-back" aria-label={t("account.back")} onClick={toPassword}>
              <ArrowLeftIcon size={20} aria-hidden="true" />
            </button>
            <DoorLanguage />
          </div>
          <OnboardingCrew view={phoneView} lamp="ok" narrow />
          <h1 className="acc-flat-title">
            {day
              ? person
                ? t("account.signin.bubble.in.title", { name: person })
                : t("account.signin.bubble.in.noname")
              : phase === "backup"
                ? t("account.code.backup.title")
                : t("account.code.title.phone")}
          </h1>
          <p className="acc-flat-sub">
            {day
              ? t("account.signin.welcome.sub")
              : phase === "backup"
                ? t("account.code.backup.sub")
                : t("account.code.sub.phone")}
          </p>
          <div className="acc-er" data-open={banner ? "" : undefined}>
            <div>{banner}</div>
          </div>
          {phase === "code" ? (
            <div className="acc-stack">
              {codeBoxes}
              {trustBox}
            </div>
          ) : (
            <form className="acc-stack" onSubmit={sendBackup} noValidate>
              {backupField}
            </form>
          )}
          <div className="acc-flat-foot">
            <GoButton
              type="button"
              busy={busy}
              disabled={
                phase === "code" ? code.length !== 6 || waiting || offline : !backup.trim() || waiting || offline
              }
              onClick={() => (phase === "code" ? void sendCode(code, false) : sendBackup())}
            >
              {t("account.continue")}
            </GoButton>
            {phase === "code" ? (
              <TextButton onClick={toBackup}>{t("account.code.backup")}</TextButton>
            ) : (
              <>
                <TextButton onClick={() => setPhase("code")}>{t("account.code.backup.back")}</TextButton>
                <TextButton onClick={() => setPhase("lost")}>{t("account.code.lost")}</TextButton>
              </>
            )}
          </div>
        </div>
      </div>
    );

  return (
    <div className="acc-door" style={botTokens(known?.color ?? "green")}>
      <AccountStage awake={awake} kinbot={mood} bubble={bubble} day={day} reaction={reaction}>
        <DoorLanguage />
        <div className="acc-card" data-out={day || undefined} data-shake={shake ? (shake % 2 ? "a" : "b") : undefined}>
          <div className="acc-me">
            {phase === "forgot" || phase === "lost" ? (
              <KinbotMark size={52} mood="idle" />
            ) : known ? (
              <Badge name={person} color={known.color} size={60} />
            ) : phase === "password" ? null : email.trim() ? (
              // The password was right on a device Kinbot doesn't know: the e-mail just typed says whose it is.
              <Badge name={email} color={null} size={60} />
            ) : (
              <KinbotMark size={56} mood="idle" />
            )}
            <div>
              <h1 className="acc-card-title">{title}</h1>
              {sub && <p className="acc-card-sub">{sub}</p>}
            </div>
          </div>
          <div className="acc-er" data-open={banner ? "" : undefined}>
            <div>{banner}</div>
          </div>

          {phase === "forgot" && (
            <div className="acc-stack">
              <p className="acc-text">{t("people.forgot.text")}</p>
              <p className="acc-text">{t("account.forgot.text")}</p>
              <CommandBox command={COMMANDS.password} />
              <div className="acc-row-end">
                <TextButton onClick={() => setPhase("password")}>{t("account.back")}</TextButton>
              </div>
            </div>
          )}

          {phase === "lost" && (
            <div className="acc-stack">
              <p className="acc-text">{t("account.lost.text")}</p>
              <CommandBox command={COMMANDS.resetTwoSteps} />
              <div className="acc-row-end">
                <TextButton onClick={() => setPhase("backup")}>{t("account.back")}</TextButton>
              </div>
            </div>
          )}

          {phase === "password" && (
            <form className="acc-stack" onSubmit={submit} noValidate>
              {needEmail && (
                <AccountField
                  id="acc-email"
                  label={t("account.field.email")}
                  icon={MailIcon}
                  type="email"
                  inputMode="email"
                  autoComplete="username"
                  name="email"
                  autoFocus
                  value={email}
                  onChange={(value) => {
                    setEmail(value);
                    keepDraft({ email: value });
                  }}
                  state={emailCheck(email) === "ok" ? "good" : null}
                  onFocus={() => setFocused("email")}
                  onBlur={() => setFocused(null)}
                />
              )}
              <PasswordField
                id="acc-password"
                label={t("account.field.password")}
                icon={KeyRoundIcon}
                autoComplete="current-password"
                name="password"
                autoFocus={!needEmail}
                inputRef={password$}
                value={password}
                onChange={(value) => {
                  setPassword(value);
                  if (error) setError(null);
                }}
                onFocus={() => setFocused("password")}
                onBlur={() => setFocused(null)}
                onPeek={setPeeking}
              />
              <label className="acc-check">
                <Checkbox checked={remember} onChange={(event) => setRemember(event.target.checked)} />
                <span>{t("account.signin.stay")}</span>
              </label>
              <GoButton
                busy={busy}
                disabled={!password || waiting || offline || (needEmail && emailCheck(email) !== "ok")}
                arrow={<ArrowRightIcon size={16} aria-hidden="true" />}
              >
                {busy
                  ? t("account.signin.busy")
                  : waiting
                    ? t("account.signin.waitShort", { time: waitText(until - now) })
                    : state.insecure
                      ? t("account.signin.anyway")
                      : t("account.signin.submit")}
              </GoButton>
              <div className="acc-links">
                {known ? (
                  <TextButton
                    onClick={() => {
                      setForceNew(true);
                      setError(null);
                      setPassword("");
                    }}
                  >
                    {t("account.signin.notYou")}
                  </TextButton>
                ) : (
                  <span />
                )}
                <TextButton onClick={() => setPhase("forgot")}>{t("account.signin.forgot")}</TextButton>
              </div>
            </form>
          )}

          {phase === "code" && (
            <div className="acc-stack">
              {codeBoxes}
              {trustBox}
              {/* The boxes send themselves. Six digits still there were not sent (the connection failed): send them again. */}
              {code.length === 6 && !wrongCode && !busy && !day && (
                <GoButton type="button" disabled={waiting || offline} onClick={() => void sendCode(code, false)}>
                  {t("account.continue")}
                </GoButton>
              )}
              <div className="acc-links">
                <TextButton onClick={toPassword}>{t("account.back")}</TextButton>
                <TextButton onClick={toBackup}>{t("account.code.backup")}</TextButton>
              </div>
            </div>
          )}

          {phase === "backup" && (
            <form className="acc-stack" onSubmit={sendBackup} noValidate>
              {backupField}
              <GoButton busy={busy} disabled={!backup.trim() || waiting || offline}>
                {t("account.signin.submit")}
              </GoButton>
              <div className="acc-links">
                <TextButton onClick={() => setPhase("code")}>{t("account.code.backup.back")}</TextButton>
                <TextButton onClick={() => setPhase("lost")}>{t("account.code.lost")}</TextButton>
              </div>
            </form>
          )}
        </div>
        <div className="acc-hi" data-on={day || undefined} aria-live="polite">
          {day && (
            <>
              <b>
                {person ? t("account.signin.bubble.in.title", { name: person }) : t("account.signin.bubble.in.noname")}
              </b>
              <span>{t("account.signin.welcome.sub")}</span>
            </>
          )}
        </div>
        {day && !reduced && <Confetti />}
      </AccountStage>
    </div>
  );
}

const CONFETTI = ["#00c972", "#ff9800", "#9159fe", "#1084fe", "#ff309b", "#3be39a"];

/** Twelve bits of paper that fly up from the card and fade. Decoration. */
export function Confetti() {
  return (
    <span className="acc-confetti" aria-hidden="true">
      {CONFETTI.flatMap((color, index) => [color, color].map((c, copy) => ({ c, i: index * 2 + copy }))).map(
        ({ c, i }) => (
          <i
            key={i}
            style={
              {
                background: c,
                "--x": `${(i - 5.5) * 56}px`,
                "--y": `${(i % 4) * 44 - 150}px`,
                "--r": `${i * 123 - 300}deg`,
                animationDelay: `${(i % 3) * 50}ms`,
              } as React.CSSProperties
            }
          />
        ),
      )}
    </span>
  );
}
