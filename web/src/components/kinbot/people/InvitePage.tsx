// The page of an invite link (board "45 · Convite · Criar conta" and "45 · Convite · estados"): the night scene of the door, and on it
// who invited, as what, to which rooms and what the bots of those rooms reach, before the person makes an account. The link is
// `/#invite=<secret>`; its secret is read from the address once and sent only in a header (lib/kinbot/people/peopleApi.ts).
import { useEffect, useState, type FormEvent } from "react";
import { ArrowRightIcon, CrownIcon, HashIcon, LockIcon, MailIcon, UserRoundIcon } from "../../../icons";
import { fmt, t } from "../../../lib/i18n";
import { dropLink, spendLink } from "../../../lib/kinbot/account/accountLink";
import { accountApi } from "../../../lib/kinbot/account/accountApi";
import { emailCheck, nameOk, NEW_PASSWORD_LENGTH, passwordOk } from "../../../lib/kinbot/account/accountModel";
import { reloadSignedIn } from "../../../lib/pageKey";
import { reloadAsSomeoneElse, signOutHere } from "../../../lib/kinbot/account/sessionActions";
import { PeopleApiError, peopleApi, peopleErrorText } from "../../../lib/kinbot/people/peopleApi";
import { splitReach } from "../../../lib/kinbot/people/model";
import type { InviteInfo } from "../../../../../shared/people.mts";
import { KinbotMark } from "../KinbotMark";
import { Skeleton } from "../Shimmer";
import { OrgMark } from "../Organizations";
import { AccountField, Alert, GoButton, PasswordField, TextButton } from "../account/AccountFields";
import { DoorFrame } from "../account/DoorScreens";

type Load =
  | { kind: "loading" }
  | { kind: "ready"; info: InviteInfo }
  | { kind: "refused"; code: "invite-not-found" | "invite-expired" | "invite-used-up" | "invite-cancelled" }
  | { kind: "wait"; minutes: number }
  | { kind: "unavailable" };

type Mode = "create" | "signin" | "other" | "already";

const REFUSED = new Set(["invite-not-found", "invite-expired", "invite-used-up", "invite-cancelled"]);

export function InvitePage({ secret }: { secret: string }) {
  const [load, setLoad] = useState<Load>({ kind: "loading" });
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let live = true;
    peopleApi.inviteInfo(secret).then(
      (info) => live && setLoad({ kind: "ready", info }),
      (error: unknown) => {
        if (!live) return;
        const code = (error as PeopleApiError).code;
        if (REFUSED.has(code)) return setLoad({ kind: "refused", code: code as never });
        if (code === "wait")
          return setLoad({
            kind: "wait",
            minutes: Math.max(1, Math.ceil(((error as PeopleApiError).retryAfterMs || 300_000) / 60_000)),
          });
        setLoad({ kind: "unavailable" });
      },
    );
    return () => {
      live = false;
    };
    // oxlint-disable-next-line react/exhaustive-effect-dependencies, react-hooks/exhaustive-deps -- asked again when `attempt` says so
  }, [secret, attempt]);
  /** Asks again: the card goes back to its skeleton while the answer is on its way. */
  const read = () => {
    setLoad({ kind: "loading" });
    setAttempt((n) => n + 1);
  };

  if (load.kind === "loading") return <Opening />;
  if (load.kind === "unavailable")
    return (
      <Message
        mood="surprised"
        title={t("people.invite.unavailable.title")}
        text={t("people.invite.unavailable.text")}
        action={{ label: t("people.tryAgain"), onClick: read }}
      />
    );
  if (load.kind === "wait")
    return (
      <Message
        mood="sleeping"
        title={t("people.invite.wait.title")}
        text={t("people.invite.wait.text", { minutes: load.minutes })}
      />
    );
  if (load.kind === "refused") {
    const key = load.code.replace("invite-", "") as "expired" | "used-up" | "cancelled" | "not-found";
    return (
      <Message
        mood="surprised"
        title={t(`people.invite.${key}.title` as "people.invite.expired.title")}
        text={t(`people.invite.${key}.text` as "people.invite.expired.text")}
        note={key === "expired" || key === "used-up" || key === "cancelled" ? t("people.invite.noAsk") : undefined}
        action={{ label: t("people.invite.backToKinbot"), onClick: leave }}
      />
    );
  }
  return <Invitation secret={secret} info={load.info} onReload={read} />;
}

/** The invite is over for this tab: the link leaves the address and the page starts as the door does. */
function leave() {
  dropLink();
  reloadSignedIn();
}

/** The skeleton in the card's own place: logo, title, rooms and fields, so nothing jumps when the invite arrives. */
function Opening() {
  return (
    <DoorFrame mood="sleeping" label={t("people.invite.opening")}>
      <div className="people-invite" aria-busy="true">
        <p className="sr-only" role="status">
          {t("people.invite.opening")}
        </p>
        <div className="people-invite-head">
          <Skeleton width={46} height={46} radius={14} />
          <div className="people-invite-title">
            <Skeleton width="70%" height={18} radius={8} />
            <Skeleton width="90%" height={12} radius={6} />
          </div>
        </div>
        <Skeleton width={120} height={12} radius={6} />
        <div className="people-chips">
          <Skeleton width={110} height={26} radius={13} />
          <Skeleton width={150} height={26} radius={13} />
        </div>
        <Skeleton width="100%" height={92} radius={14} />
        {[0, 1, 2].map((row) => (
          <Skeleton key={row} width="100%" height={48} radius={12} />
        ))}
        <Skeleton width="100%" height={44} radius={12} />
      </div>
    </DoorFrame>
  );
}

function Message({
  mood,
  title,
  text,
  note,
  action,
}: {
  mood: "surprised" | "sleeping";
  title: string;
  text: string;
  note?: string;
  action?: { label: string; onClick: () => void };
}) {
  return (
    <DoorFrame mood={mood} label={title}>
      <div className="acc-me">
        <KinbotMark size={52} mood={mood} />
        <div>
          <h1 className="acc-card-title">{title}</h1>
          <p className="acc-card-sub">{text}</p>
        </div>
      </div>
      {note && <p className="acc-text people-quiet">{note}</p>}
      {action && (
        <GoButton type="button" onClick={action.onClick} arrow={<ArrowRightIcon size={16} aria-hidden="true" />}>
          {action.label}
        </GoButton>
      )}
    </DoorFrame>
  );
}

/** What the invite says and what the person does with it. The top is the same in every state; only the part below changes. */
function Invitation({ secret, info, onReload }: { secret: string; info: InviteInfo; onReload: () => void }) {
  const [mode, setMode] = useState<Mode>(info.signedInAs ? "other" : "create");
  const [joined, setJoined] = useState<string | null>(null);
  const [typed, setTyped] = useState("");
  const visitorOnly = info.roleName === undefined ? info.role === "visitor" : info.writes === false;
  const shareable = info.reach.rooms.map((room) => ({ ...room, ...splitReach(room) }));
  const inviter = info.invitedBy;
  const single = info.reach.rooms.length === 1 ? info.reach.rooms[0]! : null;
  const title =
    visitorOnly && single
      ? t("people.invite.titleRead", { name: inviter?.name ?? t("people.invite.someone"), room: single.name })
      : t("people.invite.title", { name: inviter?.name ?? t("people.invite.someone"), org: info.organization.name });
  return (
    <DoorFrame
      mood={mode === "create" ? "happy" : "idle"}
      label={title}
      bubble={bubbleFor(mode)}
      awake={mode === "create" ? 2 : 1}
    >
      <div className="people-invite">
        <div className="people-invite-head">
          <OrgMark org={{ ...info.organization, color: info.organization.color as never }} size={46} />
          <div className="people-invite-title">
            <h1 className="acc-card-title">{title}</h1>
            <p className="acc-card-sub">
              {info.roleName === undefined
                ? t(`people.invite.as.${info.role}` as "people.invite.as.member")
                : t("people.invite.as.custom", { role: info.roleName })}
            </p>
            {inviter && (
              <p className="people-invite-by">
                {inviter.serverOwner && (
                  <span className="people-owner-mark" title={t("people.serverOwner")}>
                    <CrownIcon size={11} aria-hidden="true" />
                    {t("people.serverOwner")}
                  </span>
                )}
                <span>{inviter.email}</span>
              </p>
            )}
          </div>
        </div>

        <section aria-label={t("people.invite.rooms")}>
          <h2 className="people-label">{t("people.invite.rooms")}</h2>
          <ul className="people-chips">
            {shareable.map((room) => (
              <li key={room.id} className="people-chip">
                <HashIcon size={12} aria-hidden="true" />
                {room.name}
              </li>
            ))}
          </ul>
        </section>

        {shareable.some((room) => room.shareable.length > 0) && (
          <section className="people-reach" aria-label={t("people.invite.reach")}>
            <h2 className="people-label">{t("people.invite.reach")}</h2>
            <ul>
              {shareable.flatMap((room) =>
                room.shareable.map((bot) => (
                  <li key={`${room.id}:${bot.slug}`}>
                    <b>{bot.name}</b>
                    <span>{reachWords(bot, visitorOnly)}</span>
                  </li>
                )),
              )}
            </ul>
            <p className="people-quiet">
              {t(visitorOnly ? "people.invite.reach.noteRead" : "people.invite.reach.note")}
            </p>
          </section>
        )}

        {mode === "create" && (
          <CreateAccount
            secret={secret}
            onTaken={(email) => {
              setTyped(email);
              setMode("signin");
            }}
            onSignIn={() => setMode("signin")}
            onOther={() => setMode("other")}
            onAlready={(org) => {
              setJoined(org);
              setMode("already");
            }}
          />
        )}
        {mode === "signin" && (
          <SignInToAccept
            secret={secret}
            email={typed}
            onBack={() => setMode("create")}
            onAlready={(org) => {
              setJoined(org);
              setMode("already");
            }}
          />
        )}
        {mode === "other" && info.signedInAs && (
          <SignedInAsOther
            secret={secret}
            name={info.signedInAs.name}
            onSignedOut={onReload}
            onAlready={(org) => {
              setJoined(org);
              setMode("already");
            }}
          />
        )}
        {mode === "already" && <AlreadyIn org={joined ?? info.organization.name} />}

        {mode !== "already" && (
          <p className="people-validity">
            {t("people.invite.validUntil", {
              date: fmt.date(new Date(info.expiresAt), "monthDay"),
              uses: info.usesLeft,
            })}
          </p>
        )}
      </div>
    </DoorFrame>
  );
}

const bubbleFor = (mode: Mode) =>
  mode === "create"
    ? { title: t("people.invite.bubble.create.title"), sub: t("people.invite.bubble.create.sub") }
    : null;

/** "Gmail da empresa e 4 logins do cofre", or "Só o que é dito na sala"; for a visitor, "Só leitura". */
export function reachWords(bot: { apps: number; vaultItems: number }, readOnly: boolean) {
  if (readOnly) return t("people.reach.readOnly");
  if (bot.apps === 0 && bot.vaultItems === 0) return t("people.reach.none");
  const parts = [
    bot.apps ? t("people.reach.apps", { count: bot.apps }) : null,
    bot.vaultItems ? t("people.reach.vault", { count: bot.vaultItems }) : null,
  ].filter((part): part is string => !!part);
  return fmt.list(parts);
}

// ---------- a new account ----------

function CreateAccount({
  secret,
  onTaken,
  onSignIn,
  onOther,
  onAlready,
}: {
  secret: string;
  onTaken: (email: string) => void;
  onSignIn: () => void;
  onOther: () => void;
  onAlready: (org: string) => void;
}) {
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [again, setAgain] = useState("");
  const [busy, setBusy] = useState(false);
  const [slow, setSlow] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [taken, setTaken] = useState(false);
  const [touched, setTouched] = useState({ email: false, password: false, again: false });
  useEffect(() => {
    if (!busy) return;
    const timer = window.setTimeout(() => setSlow(true), 2_000);
    return () => window.clearTimeout(timer);
  }, [busy]);

  const emailState = emailCheck(email);
  const passwordShort = password !== "" && password.length < NEW_PASSWORD_LENGTH;
  const mismatch = again !== "" && again !== password;
  const ready = nameOk(name) && emailState === "ok" && passwordOk(password) && again === password;

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!ready || busy) return;
    setBusy(true);
    setSlow(false);
    setError(null);
    setTaken(false);
    try {
      const accepted = await peopleApi.acceptNew({
        secret,
        name: name.trim(),
        email: email.trim(),
        password,
        password2: again,
      });
      spendLink();
      void accepted;
      // A new account is signed in here: nothing of whoever this browser was before stays.
      await reloadAsSomeoneElse();
    } catch (cause) {
      const code = (cause as PeopleApiError).code;
      if (code === "email-taken") {
        setTaken(true);
        setTouched((was) => ({ ...was, email: true }));
      } else if (code === "signed-in-as-someone-else") return onOther();
      else if (code === "already-member") return onAlready("");
      else setError(peopleErrorText(cause));
      setBusy(false);
    }
  };

  return (
    <form className="acc-stack" onSubmit={submit} noValidate>
      <h2 className="sr-only">{t("people.invite.create.title")}</h2>
      {error && (
        <Alert tone="bad" live="assertive">
          {error}
        </Alert>
      )}
      <AccountField
        id="invite-name"
        label={t("people.invite.field.name")}
        icon={UserRoundIcon}
        value={name}
        onChange={setName}
        autoComplete="name"
        maxLength={60}
        state={nameOk(name) ? "good" : null}
        disabled={busy}
      />
      <AccountField
        id="invite-email"
        label={t("people.invite.field.email")}
        icon={MailIcon}
        type="email"
        value={email}
        onChange={(value) => {
          setEmail(value);
          setTaken(false);
        }}
        autoComplete="email"
        inputMode="email"
        state={
          taken
            ? "bad"
            : touched.email && emailState !== "ok" && emailState !== "empty"
              ? "bad"
              : emailState === "ok"
                ? "good"
                : null
        }
        note={
          taken
            ? t("people.invite.emailTaken")
            : touched.email && emailState === "incomplete"
              ? t("account.email.incomplete")
              : null
        }
        onBlur={() => setTouched((was) => ({ ...was, email: true }))}
        disabled={busy}
      />
      <PasswordField
        id="invite-password"
        label={t("people.invite.field.password")}
        icon={LockIcon}
        value={password}
        onChange={setPassword}
        autoComplete="new-password"
        state={passwordShort && touched.password ? "bad" : passwordOk(password) ? "good" : null}
        note={
          passwordShort && touched.password ? t("people.invite.passwordShort", { count: NEW_PASSWORD_LENGTH }) : null
        }
        onBlur={() => setTouched((was) => ({ ...was, password: true }))}
        disabled={busy}
      />
      <PasswordField
        id="invite-again"
        label={t("people.invite.field.again")}
        icon={LockIcon}
        value={again}
        onChange={setAgain}
        autoComplete="new-password"
        state={mismatch && touched.again ? "bad" : again !== "" && again === password ? "good" : null}
        note={mismatch && touched.again ? t("people.invite.mismatch") : null}
        onBlur={() => setTouched((was) => ({ ...was, again: true }))}
        disabled={busy}
      />
      <GoButton busy={busy} disabled={!ready} arrow={<ArrowRightIcon size={16} aria-hidden="true" />}>
        {busy ? (slow ? t("people.invite.creatingSlow") : t("people.invite.creating")) : t("people.invite.create")}
      </GoButton>
      {busy && slow && (
        <p className="people-quiet" role="status">
          {t("people.invite.creatingNote")}
        </p>
      )}
      <div className="acc-links">
        <span className="people-quiet">
          {t("people.invite.haveAccount")} <TextButton onClick={onSignIn}>{t("people.invite.signIn")}</TextButton>
        </span>
        {taken && <TextButton onClick={() => onTaken(email.trim())}>{t("people.invite.signInToAccept")}</TextButton>}
      </div>
    </form>
  );
}

// ---------- an account that exists ----------

function SignInToAccept({
  secret,
  email: first,
  onBack,
  onAlready,
}: {
  secret: string;
  email: string;
  onBack: () => void;
  onAlready: (org: string) => void;
}) {
  const [email, setEmail] = useState(first);
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (busy || !password || emailCheck(email) !== "ok") return;
    setBusy(true);
    setError(null);
    try {
      await peopleApi.acceptSignIn({ secret, email: email.trim(), password });
      spendLink();
      await reloadAsSomeoneElse();
    } catch (cause) {
      if ((cause as PeopleApiError).code === "already-member") return onAlready("");
      setError(peopleErrorText(cause));
      setBusy(false);
    }
  };
  return (
    <form className="acc-stack" onSubmit={submit} noValidate>
      <h2 className="people-subtitle">{t("people.invite.signIn.title")}</h2>
      <p className="people-quiet">
        {t("people.invite.signIn.text", { email: email.trim() || t("people.invite.field.email") })}
      </p>
      {error && (
        <Alert tone="bad" live="assertive">
          {error}
        </Alert>
      )}
      <AccountField
        id="accept-email"
        label={t("people.invite.field.email")}
        icon={MailIcon}
        type="email"
        value={email}
        onChange={setEmail}
        autoComplete="email"
        inputMode="email"
        disabled={busy}
        autoFocus={!first}
      />
      <PasswordField
        id="accept-password"
        label={t("people.invite.field.password")}
        icon={LockIcon}
        value={password}
        onChange={setPassword}
        autoComplete="current-password"
        disabled={busy}
        autoFocus={!!first}
      />
      <GoButton
        busy={busy}
        disabled={!password || emailCheck(email) !== "ok"}
        arrow={<ArrowRightIcon size={16} aria-hidden="true" />}
      >
        {busy ? t("account.signin.busy") : t("people.invite.signInAndAccept")}
      </GoButton>
      <div className="acc-links">
        <TextButton onClick={onBack}>{t("account.back")}</TextButton>
      </div>
    </form>
  );
}

function SignedInAsOther({
  secret,
  name,
  onSignedOut,
  onAlready,
}: {
  secret: string;
  name: string;
  onSignedOut: () => void;
  onAlready: (org: string) => void;
}) {
  const [busy, setBusy] = useState<"out" | "current" | null>(null);
  const [error, setError] = useState<string | null>(null);
  return (
    <div className="acc-stack">
      <h2 className="people-subtitle">{t("people.invite.other.title", { name })}</h2>
      <p className="people-quiet">{t("people.invite.other.text")}</p>
      {error && (
        <Alert tone="bad" live="assertive">
          {error}
        </Alert>
      )}
      <GoButton
        type="button"
        busy={busy === "out"}
        disabled={busy !== null}
        arrow={<ArrowRightIcon size={16} aria-hidden="true" />}
        onClick={async () => {
          setBusy("out");
          try {
            // The app's own sign-out, staying here: the copy and what was theirs go before the next person signs in.
            await signOutHere(() => accountApi.signOut());
            onSignedOut();
          } catch (cause) {
            setError(peopleErrorText(cause));
            setBusy(null);
          }
        }}
      >
        {t("people.invite.other.signOut")}
      </GoButton>
      <div className="acc-links">
        <TextButton onClick={leave}>{t("people.invite.backToKinbot")}</TextButton>
        <TextButton
          disabled={busy !== null}
          onClick={async () => {
            setBusy("current");
            try {
              await peopleApi.acceptCurrent(secret);
              spendLink();
              reloadSignedIn();
            } catch (cause) {
              if ((cause as PeopleApiError).code === "already-member") return onAlready("");
              setError(peopleErrorText(cause));
              setBusy(null);
            }
          }}
        >
          {t("people.invite.other.accept", { name })}
        </TextButton>
      </div>
    </div>
  );
}

function AlreadyIn({ org }: { org: string }) {
  return (
    <div className="acc-stack">
      <h2 className="people-subtitle">
        {org ? t("people.invite.already.title", { org }) : t("people.invite.already.titleHere")}
      </h2>
      <p className="people-quiet">{t("people.invite.already.text")}</p>
      <GoButton type="button" onClick={leave} arrow={<ArrowRightIcon size={16} aria-hidden="true" />}>
        {org ? t("people.invite.already.open", { org }) : t("people.invite.already.openHere")}
      </GoButton>
    </div>
  );
}
