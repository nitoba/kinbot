// "Create your access", the first step of the first-run guide (board "39 · Primeiro acesso"). It is the only step that can't be
// skipped, and it stands where the rest of the guide stands: the same rail on the left (a top bar on a phone), Kinbot and the
// crew above. On the left of the step a badge hangs from a lanyard and builds itself as you type (name, e-mail, your colour);
// on the right are the four fields. Kinbot closes his eyes while you type a password, and winks if you peek. The password asks
// twice, says how strong it is and which rules it meets, and the button wakes up only when all of it is right.
import { clsx } from "clsx";
import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { ArrowRightIcon, CrownIcon, KeyRoundIcon, MailIcon, UserRoundIcon } from "../../../icons";
import { botTokens } from "../../../lib/kinbot/botTokens";
import type { CrewPose } from "../../../lib/kinbot/crewReactions";
import { useCrew } from "../../../lib/kinbot/useCrew";
import { useNarrow } from "../../../lib/kinbot/useNarrow";
import { t } from "../../../lib/i18n";
import { AccountError, accountApi } from "../../../lib/kinbot/account/accountApi";
import {
  emailCheck,
  errorText,
  nameOk,
  passwordOk,
  repeatWrong,
  rulesOf,
  type BadgeColor,
} from "../../../lib/kinbot/account/accountModel";
import { KinbotMark } from "../KinbotMark";
import { OnboardingCrew } from "../OnboardingCrew";
import { Rail, segmentsOf, TopBar } from "../OnboardingRail";
import { setupRail } from "../../../lib/kinbot/onboardingModel";
import {
  AccountField,
  Alert,
  ColorDots,
  GoButton,
  PasswordField,
  RuleChips,
  StrengthMeter,
  Stays,
  WeakHint,
} from "./AccountFields";
import { Confetti } from "./SignIn";
import { useReducedMotion } from "./useAccountMotion";

const IDLE_BOTS = ["idle", "idle", "idle", "idle", "idle"] as const;
const pose = (host: CrewPose["host"], title: string, sub?: string): CrewPose => ({
  host,
  bots: [...IDLE_BOTS],
  bubble: sub ? { title, sub } : { title },
});

type Focus = "name" | "email" | "password" | "repeat" | null;

/** The first letter of the name, or null: what goes on the badge's disc. */
const initialOf = (name: string) => Array.from(name.trim())[0]?.toLocaleUpperCase() ?? null;

/** Letters that arrive on the badge one by one: a letter keeps its place by its key, so only the ones added pop in. */
function Typed({ text, empty }: { text: string; empty: string }) {
  if (!text) return <>{empty}</>;
  return (
    <>
      {Array.from(text).map((letter, index) => (
        <span key={`${index}-${letter}`}>{letter}</span>
      ))}
    </>
  );
}

/** The badge that hangs from the lanyard: it follows the pointer a little, and swings when the name changes. */
function Lanyard({
  name,
  email,
  color,
  onColor,
  flip,
}: {
  name: string;
  email: string;
  color: BadgeColor;
  onColor: (color: BadgeColor) => void;
  flip: boolean;
}) {
  const lanyard = useRef<HTMLDivElement>(null);
  const badge = useRef<HTMLDivElement>(null);
  const reduced = useReducedMotion();
  // It swings when what hangs from it changes (the name, the colour): the key says so, and a new key restarts the swing.
  const swingKey = `${name}|${color}`;
  useEffect(() => {
    const node = lanyard.current;
    if (!node || reduced) return;
    node.dataset.swung = swingKey;
    node.classList.remove("swing");
    void node.offsetWidth;
    node.classList.add("swing");
  }, [swingKey, reduced]);
  useEffect(() => {
    if (reduced) return;
    const move = (event: PointerEvent) => {
      const box = badge.current?.getBoundingClientRect();
      if (!box) return;
      const x = (event.clientX - box.left - box.width / 2) / box.width;
      const y = (event.clientY - box.top - box.height / 2) / box.height;
      if (Math.abs(x) > 1.2 || Math.abs(y) > 1.2) return;
      badge.current?.style.setProperty("--ry", `${x * 14}deg`);
      badge.current?.style.setProperty("--rx", `${-y * 10}deg`);
      badge.current?.style.setProperty("--gx", `${60 - x * 70}%`);
    };
    const leave = () => ["--rx", "--ry", "--gx"].forEach((key) => badge.current?.style.removeProperty(key));
    window.addEventListener("pointermove", move);
    document.addEventListener("pointerleave", leave);
    return () => {
      window.removeEventListener("pointermove", move);
      document.removeEventListener("pointerleave", leave);
    };
  }, [reduced]);
  const letter = initialOf(name);
  return (
    <div className="acc-lan" ref={lanyard}>
      <div
        className="acc-badge"
        ref={badge}
        data-flip={flip || undefined}
        aria-label={t("account.setup.cardLabel")}
        role="group"
      >
        <div className="acc-av acc-av-big" data-empty={letter ? undefined : ""}>
          <span key={letter ?? "?"} aria-hidden="true">
            {letter ?? "?"}
          </span>
          <i className="acc-crown" aria-hidden="true">
            <CrownIcon size={16} />
          </i>
        </div>
        <div className="acc-badge-name" data-empty={name.trim() ? undefined : ""}>
          <Typed text={name.trim()} empty={t("account.setup.badge.name")} />
        </div>
        <div className="acc-badge-mail" data-empty={email ? undefined : ""}>
          {email || t("account.setup.badge.email")}
        </div>
        <ColorDots value={color} onChange={onColor} />
        <div className="acc-badge-foot">
          <span>{t("account.setup.badge.kinbot")}</span>
          <b>{t("account.setup.badge.owner")}</b>
        </div>
      </div>
    </div>
  );
}

/** On a phone the badge is a strip: the disc, the name and who you will be. */
function BadgeStrip({
  name,
  color,
  onColor,
}: {
  name: string;
  color: BadgeColor;
  onColor: (color: BadgeColor) => void;
}) {
  const letter = initialOf(name);
  return (
    <div className="acc-strip">
      <div className="acc-av" data-empty={letter ? undefined : ""}>
        <span key={letter ?? "?"} aria-hidden="true">
          {letter ?? "?"}
        </span>
        <i className="acc-crown" aria-hidden="true">
          <CrownIcon size={13} />
        </i>
      </div>
      <div className="acc-strip-text">
        <b>
          <Typed text={name.trim()} empty={t("account.setup.badge.name")} />
        </b>
        <span>{t("account.setup.card")}</span>
      </div>
      <ColorDots value={color} onChange={onColor} />
    </div>
  );
}

type Problem = { field: "name" | "email" | "password" | null; text: string };

export function SetupStep({
  token,
  onBadLink,
  onDone = () => window.location.reload(),
}: {
  token: string;
  /** The gateway says the link is no good (used, expired). */
  onBadLink: () => void;
  /** The access is made, and the celebration is over: the page goes on to the rest of the guide. */
  onDone?: () => void;
}) {
  const narrow = useNarrow();
  const reduced = useReducedMotion();
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [repeat, setRepeat] = useState("");
  const [color, setColor] = useState<BadgeColor>("green");
  const [focus, setFocus] = useState<Focus>(null);
  const [touched, setTouched] = useState({ email: false });
  const [peek, setPeek] = useState<Record<"password" | "repeat", boolean>>({ password: false, repeat: false });
  const [phase, setPhase] = useState<"form" | "busy" | "done">("form");
  const [problem, setProblem] = useState<Problem | null>(null);
  const [failed, setFailed] = useState(false);
  const form = useRef<HTMLFormElement>(null);

  const mail = emailCheck(email);
  const valid =
    nameOk(name) && name.trim().length > 1 && mail === "ok" && passwordOk(password) && rulesOf(password, repeat).same;

  // What Kinbot says and how he looks is a function of where the cursor is.
  const rest = useMemo<CrewPose>(() => {
    const who = name.trim();
    if (phase === "done")
      return pose("celebrate", t("account.setup.created.title", { name: who }), t("account.setup.created.sub"));
    if (focus === "password" || focus === "repeat") {
      const peeking = peek[focus];
      return peeking
        ? pose("wink", t("account.setup.peek.title"), t("account.setup.peek.sub"))
        : pose(
            "sleeping",
            t("account.setup.password.title"),
            focus === "repeat" ? t("account.setup.repeat.sub") : t("account.setup.password.sub"),
          );
    }
    if (focus === "email")
      return pose(
        "curious",
        who ? t("account.setup.hello", { name: who }) : t("account.setup.email.title"),
        t("account.setup.email.sub"),
      );
    return pose("idle", t("account.setup.leadin"), t("account.setup.leadin.sub"));
  }, [focus, peek, name, phase]);
  const { view, send } = useCrew(rest);

  useEffect(() => send({ type: "arrive" }), [send]);

  const submit = useCallback(
    async (event?: FormEvent) => {
      event?.preventDefault();
      if (!valid || phase !== "form") return;
      setPhase("busy");
      setProblem(null);
      setFailed(false);
      try {
        await accountApi.create({ token, name: name.trim(), email: email.trim(), password, color, remember: true });
        setPhase("done");
        send({
          type: "finish",
          bubble: {
            title: t("account.setup.created.title", { name: name.trim() }),
            sub: t("account.setup.created.sub"),
          },
        });
        window.setTimeout(onDone, reduced ? 900 : 3100);
      } catch (cause) {
        setPhase("form");
        const code = cause instanceof AccountError ? cause.code : "unknown";
        if (code === "bad-link" || code === "not-set-up") return onBadLink();
        if (code === "exists") return onDone();
        send({ type: "failed" });
        if (code === "email") setProblem({ field: "email", text: t("account.email.invalid") });
        else if (code === "name") setProblem({ field: "name", text: errorText(cause) });
        else if (code === "password") setProblem({ field: "password", text: errorText(cause) });
        else {
          setFailed(true);
          setProblem({ field: null, text: code === "network" ? t("account.error.network") : errorText(cause) });
        }
      }
    },
    [valid, phase, token, name, email, password, color, send, reduced, onBadLink, onDone],
  );

  const mismatch = repeatWrong(password, repeat);
  const emailBad = touched.email && (mail === "incomplete" || mail === "typing");
  const busy = phase === "busy";
  const done = phase === "done";
  const sync = (value: string) => {
    if (problem) setProblem(null);
    return value;
  };

  const fields = (
    <form ref={form} className="acc-fields" onSubmit={submit} noValidate autoComplete="on">
      <AccountField
        id="acc-name"
        label={t("account.field.name")}
        icon={UserRoundIcon}
        autoComplete="name"
        name="name"
        autoFocus={!narrow}
        value={name}
        onChange={(value) => setName(sync(value))}
        state={nameOk(name) && name.trim().length > 1 ? "good" : null}
        note={problem?.field === "name" ? problem.text : null}
        onFocus={() => {
          setFocus("name");
          send({ type: "typing" });
        }}
        onBlur={() => setFocus(null)}
        disabled={busy || done}
      />
      <AccountField
        id="acc-email"
        label={t("account.field.email")}
        icon={MailIcon}
        type="email"
        inputMode="email"
        autoComplete="username"
        name="email"
        value={email}
        onChange={(value) => setEmail(sync(value))}
        state={problem?.field === "email" ? "bad" : mail === "ok" ? "good" : emailBad ? "bad" : null}
        note={problem?.field === "email" ? problem.text : emailBad ? t("account.email.incomplete") : null}
        onFocus={() => setFocus("email")}
        onBlur={() => {
          setFocus(null);
          setTouched({ email: true });
        }}
        disabled={busy || done}
      />
      <div className="acc-two">
        <PasswordField
          id="acc-new-password"
          label={t("account.field.password")}
          icon={KeyRoundIcon}
          autoComplete="new-password"
          name="new-password"
          value={password}
          onChange={(value) => setPassword(sync(value))}
          state={passwordOk(password) ? "good" : null}
          note={problem?.field === "password" ? problem.text : null}
          onFocus={() => setFocus("password")}
          onBlur={() => setFocus(null)}
          onPeek={(shown) => setPeek((current) => ({ ...current, password: shown }))}
          disabled={busy || done}
        />
        <PasswordField
          id="acc-repeat-password"
          label={t("account.field.repeat")}
          icon={KeyRoundIcon}
          autoComplete="new-password"
          name="repeat-password"
          value={repeat}
          onChange={(value) => setRepeat(sync(value))}
          state={rulesOf(password, repeat).same ? "good" : mismatch ? "warn" : null}
          note={mismatch ? t("account.mismatch") : null}
          onFocus={() => setFocus("repeat")}
          onBlur={() => setFocus(null)}
          onPeek={(shown) => setPeek((current) => ({ ...current, repeat: shown }))}
          disabled={busy || done}
        />
      </div>
      <StrengthMeter password={password} />
      <WeakHint password={password} />
      <RuleChips password={password} repeat={repeat} />
      {problem && !problem.field && (
        <Alert tone="bad" live="assertive">
          {problem.text}
        </Alert>
      )}
    </form>
  );

  const footer = (
    <footer className="acc-foot">
      <Stays>{t("account.setup.stays")}</Stays>
      <GoButton
        type="button"
        onClick={() => void submit()}
        busy={busy}
        done={done}
        disabled={!valid}
        arrow={<ArrowRightIcon size={16} aria-hidden="true" />}
      >
        {done ? t("account.created") : busy ? t("account.creating") : failed ? t("account.retry") : t("account.create")}
      </GoButton>
    </footer>
  );

  const body = (
    <section className="acc-setup" aria-labelledby="acc-setup-title">
      <p className="kin-ob-eyebrow">{t("onboarding.eyebrow", { at: 1, total: setupRail().length })}</p>
      {narrow && <BadgeStrip name={name} color={color} onColor={setColor} />}
      <div className="acc-setup-grid">
        {!narrow && <Lanyard name={name} email={email.trim()} color={color} onColor={setColor} flip={done} />}
        <div className="acc-setup-main">
          <h1 id="acc-setup-title" className="kin-ob-title">
            {t("account.setup.title")}
          </h1>
          <p className="kin-ob-lede">{t("account.setup.lede")}</p>
          {fields}
        </div>
      </div>
      {footer}
    </section>
  );

  return (
    <div
      className="kin-ob acc-ob"
      style={botTokens(color)}
      data-narrow={narrow || undefined}
      data-at="account"
      data-testid="account-setup"
    >
      {!narrow && <Rail items={setupRail()} current="account" sub={t("account.step.sub")} />}
      <main className={clsx("kin-ob-panel", !narrow && "kin-inset")} data-inset={narrow ? undefined : ""}>
        {narrow && <TopBar at={1} total={setupRail().length} segments={segmentsOf(setupRail().length, 1)} known />}
        <div className="kin-ob-col">
          <OnboardingCrew view={view} lamp="ok" narrow={narrow} />
          <div className="kin-ob-swap acc-swap">{body}</div>
        </div>
      </main>
      {done && !reduced && <Confetti />}
      <div className="acc-next" data-on={done || undefined} role="status">
        {done && (
          <>
            <span className="acc-next-ok" aria-hidden="true">
              <KinbotMark size={22} mood="happy" />
            </span>
            <span>{t("account.setup.next")}</span>
          </>
        )}
      </div>
    </div>
  );
}
