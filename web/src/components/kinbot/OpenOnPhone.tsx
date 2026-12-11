// "Open on phone" (delivery 8, frame "07 · Modal · Open on phone"), what App opens for the `mobile` dialog instead
// of Kinbot's MobileDialog. The QR code beside the two ways to reach this computer (Tailscale, Cloudflare link), the one
// in use marked, and the address with its Copy button. The way to the phone is still lib/mobileLink's: Tailscale while it
// serves, a Cloudflare link in its place, neither leaves the chooser. A route that is not on is set up in Remote access.
import { useEffect, useState } from "react";
import { clsx } from "clsx";
import { CopyIcon } from "../../icons";
import { api, type AccessState } from "../../lib/api";
import { mobileLink, type MobileLink } from "../../lib/mobileLink";
import { openDialog, toast, useApp } from "../../store";
import { QrCode } from "../QrCode";
import { Modal, Pill, Spinner } from "../ui";
import { ModalFooter } from "./ModalFooter";
import { t } from "../../lib/i18n";

type Route = "tailscale" | "cloudflare";

/** Opens Settings › Remote access in place of this dialog. */
function openRemoteAccess() {
  useApp.setState({ settingsPane: "access" });
  openDialog("settings");
}

async function copy(text: string) {
  try {
    await navigator.clipboard.writeText(text);
    toast(t("words.linkCopied"));
  } catch {
    toast(text);
  }
}

/** What each route says about itself: its line, and whether the person has something to do first (amber). */
export function routeNote(route: Route, state: AccessState, active: boolean): { text: string; warn: boolean } {
  if (route === "tailscale") {
    if (active) return { text: t("onPhone.private"), warn: false };
    if (!state.tailscale.installed) return { text: t("onPhone.installTailscale"), warn: true };
    return { text: t("onPhone.private"), warn: false };
  }
  if (active) return { text: t("onPhone.public"), warn: false };
  if (!state.tunnel.available) return { text: t("onPhone.unavailable"), warn: true };
  if (!state.password.set) return { text: t("onPhone.setPassword"), warn: true };
  return { text: t("onPhone.public"), warn: false };
}

function RouteOption({
  route,
  title,
  active,
  recommended,
  note,
}: {
  route: Route;
  title: string;
  active: boolean;
  recommended?: boolean;
  note: { text: string; warn: boolean };
}) {
  const body = (
    <>
      <span
        aria-hidden="true"
        className={clsx(
          "mt-0.5 size-3.5 shrink-0 rounded-full",
          active ? "border-[4px] border-bot bg-surface-raised" : "border-[1.5px] border-line-strong",
        )}
      />
      <span className="flex min-w-0 flex-col gap-px text-left">
        <span className="flex items-center gap-1.5 text-[13px] font-semibold">
          {title}
          {recommended && (
            <span className="rounded-md bg-fill-2 px-2 py-0.5 text-[11.5px] font-medium text-success-text">
              {t("words.recommended")}
            </span>
          )}
        </span>
        <span className={clsx("text-[12px]", note.warn ? "text-warn-text" : "text-text-subtle")}>{note.text}</span>
      </span>
    </>
  );
  const shape = "flex items-start gap-2.5 rounded-lg border px-3 py-2.5";
  return active ? (
    <div data-route={route} aria-current="true" className={clsx(shape, "border-bot bg-bot-bg")}>
      {body}
    </div>
  ) : (
    <button
      type="button"
      data-route={route}
      onClick={openRemoteAccess}
      className={clsx(shape, "border-line hover:bg-hover focus-visible:outline-2 focus-visible:outline-focus")}
    >
      {body}
    </button>
  );
}

function Routes({ state, link }: { state: AccessState; link: MobileLink }) {
  const on = link.kind;
  return (
    <div className="flex flex-col gap-2">
      <RouteOption
        route="tailscale"
        title={t("onPhone.tailscale")}
        active={on === "tailscale"}
        recommended
        note={routeNote("tailscale", state, on === "tailscale")}
      />
      <RouteOption
        route="cloudflare"
        title={t("onPhone.cloudflare")}
        active={on === "cloudflare"}
        note={routeNote("cloudflare", state, on === "cloudflare")}
      />
    </div>
  );
}

function Address({ url }: { url: string }) {
  return (
    <div className="flex h-[34px] min-w-0 items-center gap-2 rounded-lg bg-fill-1 pr-1.5 pl-2.5">
      <a
        href={url}
        target="_blank"
        rel="noopener noreferrer"
        className="min-w-0 flex-1 truncate font-mono text-[12px] underline-offset-2 hover:underline"
      >
        {url}
      </a>
      <button
        type="button"
        onClick={() => void copy(url)}
        aria-label={t("words.copyLink")}
        title={t("words.copyLink")}
        className="flex h-[26px] shrink-0 items-center gap-1.5 rounded-lg border border-line-strong px-3 text-[12px] font-medium hover:bg-hover"
      >
        <CopyIcon size={12} aria-hidden="true" /> {t("words.copy")}
      </button>
    </div>
  );
}

/** What to do on the phone, short: the one thing that is not obvious for the route in use. */
function Hint({ kind }: { kind: "tailscale" | "cloudflare" }) {
  return (
    <p className="text-[12px] leading-[18px] text-text-subtle">
      {kind === "tailscale" ? t("onPhone.tailscaleHow") : t("onPhone.publicHow")}
    </p>
  );
}

function Setup({ state }: { state: AccessState }) {
  return (
    <>
      <div className="flex flex-col gap-3 px-5 pb-4">
        <p className="text-[13px] leading-5 text-muted">{t("onPhone.pickOne")}</p>
        <Routes state={state} link={{ kind: "none" }} />
      </div>
      <ModalFooter>
        <span className="flex-1" />
        <Pill onClick={openRemoteAccess}>{t("onPhone.openRemote")}</Pill>
      </ModalFooter>
    </>
  );
}

function Linked({ state, link }: { state: AccessState; link: Exclude<MobileLink, { kind: "none" }> }) {
  return (
    <div className="kin-phone-body flex items-center gap-5 px-5 pb-[18px]">
      <QrCode url={link.url} className="kin-phone-qr size-[180px] rounded-2xl" />
      <div className="flex min-w-0 flex-1 flex-col gap-2">
        <Routes state={state} link={link} />
        <Address url={link.url} />
        <Hint kind={link.kind} />
      </div>
    </div>
  );
}

/** The body, loaded when it mounts; "Retry" mounts a fresh one (a new `key`), so the effect never re-runs on its own. */
function Body({ retry }: { retry: () => void }) {
  const [state, setState] = useState<AccessState | null>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    let live = true;
    api
      .access()
      .then((next) => live && setState(next))
      .catch((e) => live && setError(e instanceof Error ? e.message : t("words.somethingWrong")));
    return () => {
      live = false;
    };
  }, []);
  if (!state) {
    return (
      <div className="px-5 pb-5">
        {error ? (
          <div className="flex flex-col items-center gap-3 py-6 text-center">
            <p role="alert" className="text-[13px] text-danger-text">
              {error}
            </p>
            <Pill variant="soft" onClick={retry}>
              {t("words.retry")}
            </Pill>
          </div>
        ) : (
          <div role="status" className="grid h-24 place-items-center">
            <Spinner size={18} />
          </div>
        )}
      </div>
    );
  }
  if (state.localOnly) {
    return <p className="px-5 pb-5 text-[13px] leading-5 text-muted">{t("onPhone.profileLocal")}</p>;
  }
  const link = mobileLink(state);
  return link.kind === "none" ? <Setup state={state} /> : <Linked state={state} link={link} />;
}

/** Account menu → "Get Kinbot on your phone": a QR code that opens Kinbot on the phone. */
export function OpenOnPhone() {
  const [attempt, setAttempt] = useState(0);
  return (
    <Modal title={t("onPhone.get")} onClose={() => openDialog(null)} className="kin-open-phone w-[560px] max-w-full">
      <p className="px-5 pb-3.5 text-[13px] leading-5 text-muted">{t("onPhone.scan")}</p>
      <Body key={attempt} retry={() => setAttempt((count) => count + 1)} />
    </Modal>
  );
}
