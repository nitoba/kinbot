// Signing in to a provider, or installing it, without a terminal (docs/design/ROUND-APP.md, R3). `ProviderFlow` is
// the flow itself, with no frame: the Settings and the model picker put it in a dialog (`ProviderFlowDialog`, a sheet on a
// phone like the other dialogs) and the onboarding (R6) puts it in a step. It asks the gateway for the task when it
// opens (or follows the one already running), draws what the task is waiting for (a link, a device code, a code to paste,
// a terminal's output, a form) and ends in "Connected · email" or an error with Try again.
import { t } from "../../lib/i18n";
import { clsx } from "clsx";
import { useEffect, useRef, useState } from "react";
import {
  answerSignIn,
  cancelSignIn,
  forgetFinished,
  startInstall,
  startSignIn,
  useProviders,
  useWatchProviders,
} from "../../lib/kinbot/providers";
import { isActive, viewOf, whoOf, type FlowKind, type FlowView } from "../../lib/kinbot/providersModel";
import { ProviderInstanceIcon } from "../ProviderInstanceIcon";
import { Modal, Pill } from "../ui";
import {
  CredentialsStep,
  DeviceStep,
  InstallStep,
  LinkStep,
  Problem,
  Success,
  TerminalStep,
  Waiting,
} from "./ProviderFlowParts";

const BUTTON = "max-md:h-11 max-md:px-4";
const messageOf = (cause: unknown) => (cause instanceof Error ? cause.message : t("provider.wrong"));

/** Asks the gateway for the task. A refusal (not installed, busy…) goes to `fail` as the gateway's sentence. */
function ask(providerId: string, kind: FlowKind, fail: (message: string) => void) {
  forgetFinished(providerId);
  (kind === "install" ? startInstall(providerId) : startSignIn(providerId)).catch((cause) => fail(messageOf(cause)));
}

/** The flow's own state: the kind it is on (an install ends by offering the sign-in), whether it asked, and what failed. */
export function ProviderFlow({
  providerId,
  kind: first,
  again = false,
  onDone,
  onClose,
  onKind,
  className,
}: {
  providerId: string;
  kind: FlowKind;
  /** Sign in again to an account that is signed in: only the sign-in this opens ends it. */
  again?: boolean;
  /** The flow moved on to another kind (an install ends by offering the sign-in). */
  onKind?: (kind: FlowKind) => void;
  /** The task succeeded (a sign-in ended, or an install that has nothing to sign in to). Called once. */
  onDone?: () => void;
  /** The person is finished with it: Done, Close or Cancel. */
  onClose: () => void;
  className?: string;
}) {
  useWatchProviders();
  const provider = useProviders((state) => state.list?.find((entry) => entry.id === providerId));
  const loaded = useProviders((state) => state.list !== null);
  const [kind, setKind] = useState<FlowKind>(first);
  const asked = useProviders((state) => state.asking[providerId] === kind);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const done = useRef(false);
  const name = provider?.name ?? providerId;

  // Opens by asking for the task, unless this provider's own task of that kind is running or the person is signed in.
  const started = useRef(false);
  const [begun, setBegun] = useState(!again);
  const [ended, setEnded] = useState(false);
  const waiting = provider?.task && isActive(provider.task) ? provider.task.kind : null;
  const signedIn = provider?.signedIn ?? false;
  const listed = provider !== undefined;
  useEffect(() => {
    if (started.current || !loaded || !listed) return;
    started.current = true;
    setBegun(true);
    if (waiting === kind || (kind === "sign-in" && signedIn && !again)) return;
    ask(providerId, kind, setError);
  }, [loaded, listed, waiting, signedIn, kind, providerId, again]);

  // Signing in again, "signed in" is how it started, not how it ended; and the task that ended it is gone after a minute.
  const view: FlowView = !begun
    ? { step: "idle" }
    : again && ended
      ? { step: "connected", who: whoOf(provider?.account) }
      : viewOf(again && provider ? { ...provider, signedIn: false } : provider, kind, asked);
  const connected = view.step === "connected" || view.step === "installed";
  useEffect(() => {
    if (connected && !done.current) {
      done.current = true;
      setEnded(true);
      onDone?.();
    }
  }, [connected, onDone]);

  // What the person typed goes to the task; a refusal comes back as the task's own message or this error.
  const answer = async (payload: Parameters<typeof answerSignIn>[1]) => {
    setBusy(true);
    setError("");
    try {
      await answerSignIn(providerId, payload);
    } catch (cause) {
      setError(messageOf(cause));
    } finally {
      setBusy(false);
    }
  };

  const cancel = async () => {
    if (provider?.task?.kind === "sign-in" && isActive(provider.task)) await cancelSignIn(providerId).catch(() => {});
    onClose();
  };
  const retry = () => {
    done.current = false;
    setError("");
    ask(providerId, kind, setError);
  };
  const signInNext = () => {
    done.current = false;
    setError("");
    setKind("sign-in");
    onKind?.("sign-in");
    ask(providerId, "sign-in", setError);
  };

  if (loaded && !provider) {
    return (
      <div className={className}>
        <Problem>{t("provider.flow.gone")}</Problem>
        <div className="mt-4">
          <Pill variant="soft" className={BUTTON} onClick={onClose}>
            {t("provider.flow.close")}
          </Pill>
        </div>
      </div>
    );
  }

  const installedNeedsSignIn =
    view.step === "installed" && !!provider && provider.signIn !== "none" && !provider.signedIn;
  const running = isActive(provider?.task) && provider?.task?.kind === kind;
  // What the person can do now: finish, go on to the sign-in, try again, or stop.
  const mode = installedNeedsSignIn
    ? "next"
    : connected
      ? "done"
      : view.step === "failed" || view.step === "cancelled" || (error !== "" && !running && !asked)
        ? "retry"
        : "stop";
  const stuck = error !== "" && view.step === "idle";
  return (
    <div className={clsx("flex flex-col gap-4", className)} data-flow={view.step}>
      <div key={view.step} className="kin-swap flex flex-col gap-4">
        {(view.step === "idle" || view.step === "starting") && !stuck && (
          <Waiting>
            {kind === "install" ? t("provider.flow.starting", { name }) : t("provider.flow.gettingPage", { name })}
          </Waiting>
        )}
        {view.step === "link" && (
          <LinkStep
            url={view.url}
            acceptsCode={view.acceptsCode}
            consent={view.consent}
            message={view.message}
            name={name}
            busy={busy}
            onCode={(code) => void answer({ code })}
            onAnswer={(action) => void answer({ action })}
          />
        )}
        {view.step === "device" && <DeviceStep url={view.url} userCode={view.userCode} />}
        {view.step === "terminal" && <TerminalStep output={view.output} />}
        {view.step === "credentials" && (
          <CredentialsStep
            fields={view.fields}
            message={view.message}
            busy={busy}
            onSubmit={(values) => void answer({ values })}
          />
        )}
        {view.step === "working" && <Waiting>{view.label}</Waiting>}
        {view.step === "installing" && <InstallStep label={view.label} percent={view.percent} />}
        {view.step === "connected" && (
          <Success
            title={`${t("provider.flow.connected")}${whoOf(provider?.account) ? ` · ${whoOf(provider?.account)}` : ""}`}
            detail={
              provider?.account?.email && provider.account.label
                ? provider.account.label
                : t("provider.flow.ready", { name })
            }
          />
        )}
        {view.step === "installed" && (
          <Success
            title={t("provider.flow.installed", { name })}
            detail={installedNeedsSignIn ? t("provider.flow.oneMore") : t("provider.flow.itsReady")}
          />
        )}
        {view.step === "failed" && <Problem>{view.message}</Problem>}
        {view.step === "cancelled" && <p className="text-[13.5px] text-text-subtle">{t("provider.flow.cancelled")}</p>}
        {error && view.step !== "failed" && <Problem>{error}</Problem>}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        {mode === "done" && (
          <Pill className={BUTTON} onClick={onClose}>
            {t("provider.flow.done")}
          </Pill>
        )}
        {mode === "next" && (
          <>
            <Pill className={BUTTON} onClick={signInNext}>
              <span className="block min-w-0 truncate">{t("provider.flow.signInTo", { name })}</span>
            </Pill>
            <Pill variant="soft" className={BUTTON} onClick={onClose}>
              {t("provider.flow.later")}
            </Pill>
          </>
        )}
        {mode === "retry" && (
          <>
            <Pill className={BUTTON} onClick={retry}>
              {t("provider.tryAgain")}
            </Pill>
            <Pill variant="soft" className={BUTTON} onClick={onClose}>
              {t("provider.flow.close")}
            </Pill>
          </>
        )}
        {mode === "stop" && (
          <Pill variant="soft" className={BUTTON} onClick={() => void cancel()}>
            {kind === "sign-in" ? t("provider.flow.cancel") : t("provider.flow.close")}
          </Pill>
        )}
      </div>
    </div>
  );
}

/**
 * The flow in a dialog: a centred dialog on a desktop, a bottom sheet on a phone. Only Cancel and × stop a sign-in that
 * waits. A click outside or Esc just closes the dialog: the click that brings the window back after signing in on the
 * other tab lands on the backdrop and must not cancel what the person finished. The row says "Signing in…" with Continue,
 * and the gateway ends a sign-in nobody comes back to after its 10 minutes.
 */
export function ProviderFlowDialog({
  providerId,
  kind: first,
  again,
  onClose,
  onDone,
}: {
  providerId: string;
  kind: FlowKind;
  again?: boolean;
  onClose: () => void;
  onDone?: () => void;
}) {
  const provider = useProviders((state) => state.list?.find((entry) => entry.id === providerId));
  const [kind, setKind] = useState<FlowKind>(first);
  const name = provider?.name ?? providerId;
  const leave = () => {
    const task = useProviders.getState().list?.find((entry) => entry.id === providerId)?.task;
    if (task?.kind === "sign-in" && isActive(task)) void cancelSignIn(providerId).catch(() => {});
    onClose();
  };
  return (
    <Modal
      onClose={leave}
      onDismiss={onClose}
      title={kind === "install" ? t("provider.flow.installTitle", { name }) : t("provider.flow.signInTo", { name })}
      className="kin-provider-flow w-full sm:w-[480px]"
    >
      <div className="flex items-center gap-3 px-5 pb-1">
        {provider && (
          <span className="kin-model-chip">
            <ProviderInstanceIcon
              driver={provider.driver}
              displayName={provider.name}
              className="size-4"
              iconClassName="size-4"
            />
          </span>
        )}
        <p className="text-[13px] text-text-subtle">
          {kind === "install" ? t("provider.flow.installLede", { name }) : t("provider.flow.signInLede", { name })}
        </p>
      </div>
      <ProviderFlow
        providerId={providerId}
        kind={first}
        again={again}
        onKind={setKind}
        onDone={onDone}
        onClose={onClose}
        className="px-5 pt-3 pb-5"
      />
    </Modal>
  );
}
