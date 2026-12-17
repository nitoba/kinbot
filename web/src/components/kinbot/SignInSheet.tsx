// The sheet that signs in to a connected app from the phone (issue #72, boards `20 · Phone sign-in · Signing in`, `· Connected` and `· State sheet`).
// Kinbot does the OAuth itself over remote access, so the sign-in comes back to the Tailscale or Cloudflare address this page is on, and the
// sheet says so (the line "Comes back to this phone"). The states: signing in, connected, couldn't finish (the sign-in went to an address
// the phone can't open, or was refused), link expired, no remote access, done on another device, cancelled.
//
// On the computer Kinbot runs on, and for a server Kinbot can't sign in by itself (it wants a Client ID made on its platform), the sheet gives
// way to T3's own sign-in (`legacy`), the one that finishes by itself when the browser is on the T3 machine and takes a pasted address
// otherwise. With `onThisComputer` (the Needs you card, which has no chat whose agent could sign in), a server T3's Labs MCP Gateway can't
// sign in is signed in by Kinbot on the computer too, back to the gateway's own loopback address ("Comes back to this computer").
import { clsx } from "clsx";
import {
  ArrowRightIcon,
  BookOpenIcon,
  CalendarDaysIcon,
  CheckIcon,
  CircleXIcon,
  ExternalLinkIcon,
  HardDriveIcon,
  HourglassIcon,
  LoaderIcon,
  LogInIcon,
  MailIcon,
  MonitorIcon,
  PlugIcon,
  RotateCwIcon,
  ShieldCheckIcon,
  WifiOffIcon,
  XIcon,
} from "../../icons";
import type { ReactNode } from "react";
import { useCallback, useEffect, useRef, useState } from "react";
import { t } from "../../lib/i18n";
import { dataLine } from "../../lib/kinbot/helpers";
import { botColor } from "../../lib/character";
import {
  afterFlow,
  failureWords,
  nameList,
  noRemoteWords,
  OAuthError,
  oauthApi,
  providerName,
  stepsOf,
  timeOf,
  type Flow,
  type SheetState,
  type StepState,
} from "../../lib/kinbot/phoneSignIn";
import { openSettings, toast } from "../../store";
import { IconButton, Modal, Pill } from "../ui";

export type SheetBot = { name: string; color?: string };

const POLL_MS = 2_000;

const ICONS: [RegExp, typeof MailIcon][] = [
  [/mail|inbox/i, MailIcon],
  [/drive|file|disk/i, HardDriveIcon],
  [/calendar|cal\b/i, CalendarDaysIcon],
  [/notion|note|docs?\b/i, BookOpenIcon],
];
function AppIcon({ server, size }: { server: string; size: number }) {
  const Icon = ICONS.find(([pattern]) => pattern.test(server))?.[1] ?? PlugIcon;
  return <Icon size={size} aria-hidden="true" />;
}
/** `gmail` → "Gmail", `google-drive` → "Google drive". */
export const appName = (server: string) =>
  server.replace(/[-_]+/g, " ").replace(/^./, (letter) => letter.toUpperCase());

/** The check, drawn stroke by stroke (the stroke animates; a still page shows it whole). */
function DrawnCheck({ size = 18, stroke = 2.4 }: { size?: number; stroke?: number }) {
  return (
    <svg
      className="kin-si-check"
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={stroke}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M5 12.5l4.5 4.5L19 7.5" pathLength={1} />
    </svg>
  );
}

function Step({ state, icon, title, detail }: { state: StepState; icon: ReactNode; title: string; detail?: string }) {
  return (
    <li className="kin-si-step" data-state={state} aria-current={state === "current" ? "step" : undefined}>
      <span className="kin-si-disc" aria-hidden="true">
        {state === "done" ? <DrawnCheck size={17} /> : icon}
      </span>
      <span className="min-w-0 pt-1">
        <span className="kin-si-step-title block text-[15px] font-medium leading-5">{title}</span>
        {detail && <span className="mt-0.5 block text-[13.5px] leading-5 text-muted">{detail}</span>}
      </span>
    </li>
  );
}

/**
 * The sheet. `legacy` draws T3's own sign-in when this device is the computer or the server can't be signed in by Kinbot; `onSignedIn` runs
 * once when the app is connected (here or elsewhere) so the lists and Needs you re-read.
 */
export function SignInSheet({
  server,
  bots = [],
  legacy,
  onSignedIn,
  onClose,
  onThisComputer = false,
}: {
  server: string;
  bots?: readonly SheetBot[];
  onThisComputer?: boolean;
  legacy: (why: "local" | "unsupported" | "other-machine") => ReactNode;
  onSignedIn: () => void;
  onClose: () => void;
}) {
  const [state, setState] = useState<SheetState>({ kind: "starting" });
  const flowId = useRef<string | null>(null);
  const finished = useRef(false);
  const app = dataLine(appName(server), 60);
  const names = bots.map((bot) => bot.name);

  const started = useCallback((flow: Flow) => {
    // An answer that isn't a flow (a gateway from before this sheet) is no reason to stop: T3's sign-in still works.
    if (typeof flow?.state !== "string" || typeof flow.returnAddress?.host !== "string") {
      setState({ kind: "legacy", why: "unsupported" });
      return;
    }
    flowId.current = flow.id || null;
    setState(afterFlow(flow, false));
  }, []);
  const failedToStart = useCallback((error: unknown) => {
    const code = error instanceof OAuthError ? error.code : null;
    if (code === "local" || code === "other-machine") setState({ kind: "legacy", why: code });
    else if (code === "no-remote-access" || code === "unlisted-address") setState({ kind: "no-remote", reason: code });
    // An answer with no code (a gateway from before this sheet, an error of its own): T3's sign-in still works. Only no answer at all is a failure.
    else if (error instanceof OAuthError) setState({ kind: "legacy", why: "unsupported" });
    else setState({ kind: "failed", flow: null, failure: { reason: "network" } });
  }, []);

  // Starting over (Try again, Start again, Sign in again) shows the first screen at once, then asks for a new link.
  const begin = () => {
    setState({ kind: "starting" });
    flowId.current = null;
    oauthApi.start(server, { onThisComputer }).then(started, failedToStart);
  };
  useEffect(() => {
    let live = true;
    oauthApi.start(server, { onThisComputer }).then(
      (flow) => live && started(flow),
      (error) => live && failedToStart(error),
    );
    return () => {
      live = false;
    };
  }, [server, onThisComputer, started, failedToStart]);

  // While the sign-in page is open the sheet asks how it stands: every two seconds, and at once when the person comes back to this tab.
  const waitingFor = state.kind === "waiting" ? state.flow.id : "";
  useEffect(() => {
    if (!waitingFor) return;
    const id = waitingFor;
    let live = true;
    let asking = false;
    const ask = () => {
      if (asking || document.visibilityState === "hidden") return;
      asking = true;
      oauthApi
        .status(id)
        .then(
          (flow) =>
            live &&
            setState((current) =>
              current.kind === "waiting" && current.flow.id === id ? afterFlow(flow, current.opened) : current,
            ),
          (error) => live && error instanceof OAuthError && error.code === "gone" && setState({ kind: "expired" }),
        )
        .finally(() => (asking = false));
    };
    const timer = setInterval(ask, POLL_MS);
    document.addEventListener("visibilitychange", ask);
    window.addEventListener("focus", ask);
    return () => {
      live = false;
      clearInterval(timer);
      document.removeEventListener("visibilitychange", ask);
      window.removeEventListener("focus", ask);
    };
  }, [waitingFor]);

  const done = state.kind === "connected" || state.kind === "elsewhere";
  useEffect(() => {
    if (done && !finished.current) {
      finished.current = true;
      onSignedIn();
    }
  }, [done, onSignedIn]);

  // Leaving while the link is still good ends it: the sign-in page can't finish a sign-in nobody is waiting for.
  const leave = () => {
    if (state.kind === "waiting" && flowId.current) void oauthApi.cancel(flowId.current).catch(() => {});
    onClose();
  };
  const cancel = async () => {
    const id = flowId.current;
    setState({ kind: "cancelled" });
    if (id) await oauthApi.cancel(id).catch(() => {});
  };
  const here = "flow" in state && state.flow?.returnAddress.via === "this-computer";
  // Already on the computer: "Do it on my computer" is T3's own sign-in, right here.
  const onComputer = () => {
    if (here) {
      if (state.kind === "waiting" && flowId.current) void oauthApi.cancel(flowId.current).catch(() => {});
      setState({ kind: "legacy", why: "local" });
      return;
    }
    toast(t("sheet.onComputerToast", { app }));
    leave();
  };

  if (state.kind === "legacy") return <>{legacy(state.why)}</>;

  const opened = state.kind === "waiting" && state.opened;
  const setOpened = () => setState((current) => (current.kind === "waiting" ? { ...current, opened: true } : current));
  const flow: Flow | null = "flow" in state && state.flow ? state.flow : null;
  const provider = providerName(flow?.authorizationUrl ?? flow?.providerHost);
  const steps = stepsOf(state);
  const who = nameList(names);

  return (
    <Modal bare onClose={leave} label={t("sheet.title", { app })} className="w-[min(440px,100%)]">
      <div className="flex flex-col gap-5 px-5 pt-4 pb-5" data-signin-state={state.kind}>
        {state.kind === "connected" ? (
          <>
            <div className="flex flex-col items-center gap-3 pt-3 text-center">
              <span className="kin-si-done">
                <DrawnCheck size={42} stroke={2.2} />
              </span>
              <h2 className="font-display text-[22px] font-semibold">{t("sheet.connected", { app })}</h2>
              <p className="max-w-[320px] text-[14.5px] leading-6 text-muted">
                {t("sheet.canUse", { who: names.length ? who : t("sheet.yourBots"), count: names.length || 2, app })}
              </p>
              {bots.length > 0 && (
                <ul className="flex flex-wrap justify-center gap-2" aria-label={t("sheet.botsWhoCan")}>
                  {bots.map((bot, index) => (
                    <li key={bot.name} className="kin-si-chip" style={{ "--i": index } as never}>
                      <i
                        style={bot.color ? ({ "--bot-fill": botColor(bot.color) } as never) : undefined}
                        aria-hidden="true"
                      />
                      {bot.name}
                    </li>
                  ))}
                </ul>
              )}
            </div>
            <Pill onClick={onClose} className="kin-si-primary h-12 w-full text-[15px] max-md:h-12">
              <CheckIcon size={16} aria-hidden="true" /> {t("tools.done")}
            </Pill>
          </>
        ) : (
          <>
            <div className="flex items-center gap-3.5">
              <span className="kin-si-logo">
                <AppIcon server={server} size={24} />
              </span>
              <div className="min-w-0 flex-1">
                <h2 className="font-display text-[22px] font-semibold leading-7">{t("sheet.title", { app })}</h2>
                <p className="text-[14.5px] text-muted">{t("sheet.for", { who })}</p>
              </div>
              <IconButton onClick={leave} aria-label={t("sheet.close")} className="self-start">
                <XIcon size={16} />
              </IconButton>
            </div>
            <Body
              state={state}
              {...{ app, provider, opened, setOpened, begin, cancel, onClose: leave, onComputer, who, flow, steps }}
            />
          </>
        )}
      </div>
    </Modal>
  );
}

function Card({
  tone,
  icon,
  title,
  children,
  actions,
}: {
  tone?: "danger" | "warn" | "success";
  icon: ReactNode;
  title: string;
  children?: ReactNode;
  actions: ReactNode;
}) {
  return (
    <div className="kin-si-card" data-tone={tone} role={tone === "danger" ? "alert" : "status"}>
      <div className="flex items-start gap-2.5">
        <span className="mt-0.5 shrink-0" aria-hidden="true">
          {icon}
        </span>
        <div className="min-w-0">
          <p className="text-[15px] font-semibold leading-5">{title}</p>
          {children && <p className="mt-1 text-[13.5px] leading-5">{children}</p>}
        </div>
      </div>
      <div className="flex flex-wrap gap-2">{actions}</div>
    </div>
  );
}

function Body({
  state,
  app,
  provider,
  opened,
  setOpened,
  begin,
  cancel,
  onClose,
  onComputer,
  who,
  flow,
  steps,
}: {
  state: SheetState;
  app: string;
  provider: string;
  opened: boolean;
  setOpened: () => void;
  begin: () => void;
  cancel: () => void;
  onClose: () => void;
  onComputer: () => void;
  who: string;
  flow: Flow | null;
  steps: [StepState, StepState, StepState];
}) {
  const again = (label: string) => (
    <Pill onClick={begin} className="kin-si-primary">
      <RotateCwIcon size={14} aria-hidden="true" /> {label}
    </Pill>
  );
  const computer = (label: string) => (
    <Pill variant="soft" onClick={onComputer}>
      <MonitorIcon size={14} aria-hidden="true" /> {label}
    </Pill>
  );

  if (state.kind === "no-remote") {
    const words = noRemoteWords(state.reason);
    return (
      <Card
        icon={<WifiOffIcon size={17} />}
        title={words.title}
        actions={
          <>
            {words.setup ? (
              <Pill
                className="kin-si-primary"
                onClick={() => {
                  onClose();
                  openSettings("remote-access");
                }}
              >
                <ArrowRightIcon size={14} aria-hidden="true" /> {t("sheet.setUpRemote")}
              </Pill>
            ) : null}
            {computer(t("sheet.doOnComputer"))}
          </>
        }
      >
        {words.body}
      </Card>
    );
  }
  if (state.kind === "failed") {
    const words = failureWords(state.failure, { app, provider, expected: flow?.returnAddress.host ?? null });
    return (
      <Card
        tone="danger"
        icon={<CircleXIcon size={17} />}
        title={words.title}
        actions={
          <>
            {words.again && again(t("connectors.tryAgain"))}
            {computer(t("sheet.openOnComputer"))}
          </>
        }
      >
        {words.body}
      </Card>
    );
  }
  if (state.kind === "expired")
    return (
      <Card
        tone="warn"
        icon={<HourglassIcon size={17} />}
        title={t("sheet.expired")}
        actions={again(t("sheet.startAgain"))}
      >
        {t("sheet.expiredText")}
      </Card>
    );
  if (state.kind === "elsewhere")
    return (
      <Card
        tone="success"
        icon={<CheckIcon size={17} />}
        title={t("sheet.elsewhere", { time: timeOf(state.flow.connectedAt) })}
        actions={
          <Pill variant="soft" onClick={onClose}>
            <XIcon size={14} aria-hidden="true" /> {t("sheet.close")}
          </Pill>
        }
      >
        {t("sheet.elsewhereText", { app, who })}
      </Card>
    );
  if (state.kind === "cancelled")
    return (
      <Card
        icon={<XIcon size={17} />}
        title={t("signin.cancelled")}
        actions={
          <>
            <Pill variant="soft" onClick={begin}>
              <LogInIcon size={14} aria-hidden="true" /> {t("signin.action.again")}
            </Pill>
            <Pill variant="ghost" onClick={onClose}>
              {t("sheet.close")}
            </Pill>
          </>
        }
      >
        {t("sheet.cancelledText", { app })}
      </Card>
    );

  // Starting, or waiting: the three steps, the return address and the two buttons.
  const waiting = state.kind === "waiting";
  const first: [string, string | undefined] = opened
    ? [t("sheet.opened", { provider }), t("sheet.openedText")]
    : [waiting ? t("sheet.open", { provider }) : t("sheet.preparing"), waiting ? t("sheet.openText") : undefined];
  const second = opened ? t("sheet.waitingBack", { provider }) : t("sheet.sendsBack", { provider });
  return (
    <>
      <ol className="flex flex-col gap-4" aria-label={t("sheet.steps")}>
        <Step
          state={steps[0]}
          icon={opened || !waiting ? <LoaderIcon size={17} className="kin-si-spin" /> : <ExternalLinkIcon size={16} />}
          title={first[0]}
          {...(first[1] ? { detail: first[1] } : {})}
        />
        <Step state={steps[1]} icon={<LoaderIcon size={17} className="kin-si-spin" />} title={second} />
        <Step state={steps[2]} icon={<PlugIcon size={16} />} title={t("connectors.status.connected")} />
      </ol>
      {flow && (
        <div className="kin-si-return" data-return={flow.returnAddress.host}>
          <ShieldCheckIcon size={19} className="shrink-0 text-success-text" aria-hidden="true" />
          <div className="min-w-0">
            <p className="text-[14.5px] font-semibold leading-5">
              {t(flow.returnAddress.via === "this-computer" ? "sheet.comesBackComputer" : "sheet.comesBack")}
            </p>
            <code>
              {flow.returnAddress.host} · {flow.returnAddress.label}
            </code>
          </div>
        </div>
      )}
      <div className="flex gap-2.5 pt-1">
        {waiting ? (
          <a
            href={state.flow.authorizationUrl ?? undefined}
            target="_blank"
            rel="noopener noreferrer"
            onClick={setOpened}
            data-pill={opened ? "soft" : "primary"}
            className={clsx(
              "inline-flex h-12 min-w-0 flex-1 items-center justify-center gap-2 rounded-xl px-4 text-[15px] font-medium",
              opened ? "bg-pill-soft text-fg" : "kin-si-primary",
            )}
          >
            <ExternalLinkIcon size={16} aria-hidden="true" />{" "}
            {t(opened ? "sheet.openAgain" : "sheet.openProvider", { provider })}
          </a>
        ) : (
          <span className="h-12 flex-1" aria-hidden="true" />
        )}
        <button
          type="button"
          onClick={cancel}
          className="inline-flex h-12 items-center justify-center rounded-xl border border-line-strong px-5 text-[15px] font-medium hover:bg-hover"
        >
          {t("connectors.cancel")}
        </button>
      </div>
    </>
  );
}
