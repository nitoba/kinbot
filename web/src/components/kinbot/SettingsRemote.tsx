// Settings › Remote access (board "07 · Settings · Remote access"): one card for each way in, with its icon, its
// state and its switch, and the address, QR and password underneath. It does what Kinbot's `RemoteAccessPane` did and
// calls the same gateway routes: Tailscale on or off (and its shared failover URL), the Cloudflare link, the password, and
// the guide for your own domain. A Profile that isn't the main one only has its local sign-in.
import {
  CloudIcon,
  CopyIcon,
  ExternalLinkIcon,
  GlobeIcon,
  KeyRoundIcon,
  Link2Icon,
  QrCodeIcon as QrIcon,
  RefreshCwIcon,
  ShieldIcon,
  TriangleAlertIcon,
} from "../../icons";
import { clsx } from "clsx";
import { useEffect, useState, type ReactNode } from "react";
import { PRODUCT_NAME } from "../../../../shared/brand.mts";
import { api, type AccessState } from "../../lib/api";
import { toast } from "../../store";
import { QrCode } from "../QrCode";
import { Pill, Switch } from "../ui";
import { Target } from "./SettingRows";
import { useAccount } from "../../lib/kinbot/account/accountStore";
import { CreateAccessDialog } from "./account/AccountDialogs";
import { Group, IconTile, Notice, Panel, StatusPill } from "./SettingsKit";
import { Skeleton } from "./Shimmer";
import { t } from "../../lib/i18n";

const ACCESS_GUIDE = "https://github.com/nitoba/kinbot/blob/main/docs/cloudflare-access.md";
const message = (error: unknown) => (error instanceof Error ? error.message : t("remote.wentWrong"));

async function copy(text: string) {
  try {
    await navigator.clipboard.writeText(text);
    toast(t("remote.copied"));
  } catch {
    toast(text);
  }
}

function OutLink({ href, children }: { href: string; children: ReactNode }) {
  return (
    <a
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      className="inline-flex h-9 shrink-0 items-center gap-1.5 rounded-lg bg-pill-soft px-3.5 text-[13px] font-medium hover:bg-active"
    >
      {children}
      <ExternalLinkIcon size={13} aria-hidden="true" />
    </a>
  );
}

/** The address (a link), Copy, and the QR a phone can scan. */
export function AddressLine({ url, scan = true }: { url: string; scan?: boolean }) {
  const [qr, setQr] = useState(false);
  return (
    <div>
      <div className="kin-address">
        <Link2Icon size={14} aria-hidden="true" className="shrink-0 text-text-subtle" />
        <a href={url} target="_blank" rel="noopener noreferrer" className="min-w-0 flex-1 truncate hover:underline">
          {url}
        </a>
        {/* i18n-ok: class names */}
        <Pill variant="soft" className="h-7! px-2.5!" aria-label={t("remote.copyLink")} onClick={() => void copy(url)}>
          <CopyIcon size={13} aria-hidden="true" /> {t("remote.copy")}
        </Pill>
        {scan && (
          <button
            type="button"
            aria-label={t("remote.qr")}
            aria-pressed={qr}
            onClick={() => setQr((value) => !value)}
            className={clsx(
              "grid size-7 shrink-0 place-items-center rounded-lg bg-pill-soft hover:bg-active",
              qr && "bg-active",
            )}
          >
            <QrIcon size={14} aria-hidden="true" />
          </button>
        )}
      </div>
      {qr && (
        <div className="kin-swap mt-3 flex items-center gap-3 text-[12.5px] leading-5 text-text-subtle">
          <QrCode url={url} className="size-32" />
          <p>{t("remote.scan", { product: PRODUCT_NAME })}</p>
        </div>
      )}
    </div>
  );
}

/** A way in: its icon, name, state and switch (or action) on top; what belongs to it under a line. */
function WayCard({
  icon,
  title,
  badge,
  desc,
  on,
  control,
  children,
}: {
  icon: ReactNode;
  title: string;
  badge?: ReactNode;
  desc: ReactNode;
  on?: boolean;
  control?: ReactNode;
  children?: ReactNode;
}) {
  return (
    <section aria-label={title} className="mb-4">
      <Panel tone={on ? "on" : undefined}>
        <div className="flex min-h-[66px] flex-wrap items-center gap-x-3.5 gap-y-2 px-4 py-3">
          <IconTile tone={on ? "on" : undefined}>{icon}</IconTile>
          <div className="min-w-0 flex-[1_1_180px]">
            <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[14px] leading-5 font-medium">
              {title}
              {badge}
            </div>
            <div className="text-[12.5px] leading-[18px] text-text-subtle [overflow-wrap:anywhere]">{desc}</div>
          </div>
          {control && <div className="ml-auto flex shrink-0 items-center gap-2">{control}</div>}
        </div>
        {children && <div className="border-t border-line px-4 py-3.5 text-[12.5px] leading-5">{children}</div>}
      </Panel>
    </section>
  );
}

/** The password for signing in on a public link: set, changed here, or set by BOT_PASSWORD in .env. */
function PasswordLine({ state, busy, onSave }: { state: AccessState; busy: boolean; onSave: (value: string) => void }) {
  const [password, setPassword] = useState("");
  const [changing, setChanging] = useState(false);
  const set = state.password.set;
  if (state.password.fromEnv)
    return (
      <div className="flex items-center gap-2 text-success-text">
        <KeyRoundIcon size={14} aria-hidden="true" /> {t("remote.envPassword")}
      </div>
    );
  if (set && !changing)
    return (
      <div className="flex items-center gap-2">
        <span className="flex flex-1 items-center gap-2 text-success-text">
          <KeyRoundIcon size={14} aria-hidden="true" /> {t("remote.passwordSet")}
        </span>
        <button
          type="button"
          onClick={() => setChanging(true)}
          className="text-[12.5px] text-text-subtle underline-offset-2 hover:text-fg hover:underline"
        >
          {t("remote.change")}
        </button>
      </div>
    );
  return (
    <form
      className="flex max-w-full flex-wrap items-center gap-2"
      onSubmit={(event) => {
        event.preventDefault();
        const value = password;
        setPassword("");
        setChanging(false);
        onSave(value);
      }}
    >
      <input
        type="password"
        autoComplete="new-password"
        aria-label={set ? t("remote.newPassword") : t("remote.password")}
        placeholder={set ? t("remote.newPassword") : t("remote.password")}
        minLength={8}
        required
        value={password}
        onChange={(event) => setPassword(event.target.value)}
        className="settings-input w-48"
      />
      <Pill type="submit" variant="soft" disabled={busy || password.length < 8}>
        {busy ? t("remote.saving") : t("remote.save")}
      </Pill>
      {set && (
        <Pill type="button" variant="ghost" onClick={() => setChanging(false)}>
          {t("remote.cancel")}
        </Pill>
      )}
      <span className="basis-full text-text-subtle">
        {set ? t("remote.signsOut") : state.localOnly ? t("remote.require") : t("remote.before")}
      </span>
    </form>
  );
}

function RemoteSkeleton() {
  return (
    <div role="status" aria-label={t("remote.loading")} className="shimmer-container flex flex-col gap-4">
      {[0, 1, 2].map((index) => (
        <Panel key={index}>
          <div className="flex min-h-[66px] flex-wrap items-center gap-x-3.5 gap-y-2 px-4 py-3">
            <Skeleton width={36} height={36} radius={10} />
            <div className="flex flex-1 flex-col gap-2">
              <Skeleton width={110} height={11} radius={5} />
              <Skeleton width={index === 1 ? 330 : 260} height={9} radius={4} />
            </div>
            <Skeleton width={38} height={22} radius={11} />
          </div>
        </Panel>
      ))}
    </div>
  );
}

const ways = (body: ReactNode) => <Target id="remote.ways">{body}</Target>;

export function RemoteAccessSection() {
  const [state, setState] = useState<AccessState | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  // (#240) Opening Kinbot to the internet needs the account first: the way to make one comes before the switch does anything.
  const noAccount = useAccount((store) => store.state?.status === "none");
  const [asking, setAsking] = useState(false);

  const load = () =>
    api.access().then(
      (value) => {
        setState(value);
        setError("");
      },
      (cause) => setError(message(cause)),
    );
  /** After a change that failed: what is really on, with the reason left on screen. */
  const reread = () => api.access().then(setState, () => undefined /* the failure already shows */);
  useEffect(() => {
    let live = true;
    api.access().then(
      (value) => live && setState(value),
      (cause) => live && setError(message(cause)),
    );
    return () => {
      live = false;
    };
  }, []);
  const act = async (name: string, run: () => Promise<AccessState>) => {
    setBusy(name);
    try {
      setState(await run());
      setError("");
    } catch (cause) {
      if ((cause as { code?: string }).code === "needs-account") setAsking(true);
      else setError(message(cause));
      void reread();
    } finally {
      setBusy(null);
    }
  };
  /** A way in that opens Kinbot to others: with no account yet, the account is made first. */
  const open = (name: string, run: () => Promise<AccessState>) => (noAccount ? setAsking(true) : void act(name, run));

  if (!state)
    return ways(
      error ? (
        <Notice tone="danger" title={t("remote.loadFailed")}>
          <span role="alert">{error}</span>
          <div className="mt-2">
            <Pill variant="soft" onClick={() => void load()}>
              {t("remote.tryAgain")}
            </Pill>
          </div>
        </Notice>
      ) : (
        <RemoteSkeleton />
      ),
    );

  const errorNotice = error && (
    <Notice tone="danger">
      <span role="alert">{error}</span>
    </Notice>
  );
  const savePassword = (value: string) => void act("password", () => api.setPassword(value));

  if (state.localOnly)
    return ways(
      <>
        {errorNotice}
        <Group title={t("remote.local")} hint={t("remote.localText")}>
          <Panel>
            <div className="px-4 py-3.5 text-[12.5px]">
              <PasswordLine state={state} busy={busy === "password"} onSave={savePassword} />
            </div>
          </Panel>
        </Group>
      </>,
    );

  const ts = state.tailscale;
  const tunnel = state.tunnel;
  const check = () => void act("check", api.access);

  // Tailscale: what stands in the way, or the link when it's on.
  let tsDesc: ReactNode = t("remote.tsPrivate", { who: ts.login ?? t("remote.you") });
  let tsControl: ReactNode = null;
  const tsOn = ts.fromEnv || (ts.enabled && !!ts.url && !!ts.https);
  if (ts.fromEnv) {
    tsDesc = t("remote.envTs");
    // i18n-ok: a brand
    tsControl = <Switch checked disabled label="Tailscale" onChange={() => {}} />;
  } else if (!ts.installed) {
    tsDesc = t("remote.tsMissing");
    tsControl = <OutLink href="https://tailscale.com/download">{t("remote.getTs")}</OutLink>;
  } else if (ts.needsLogin) {
    tsDesc = t("remote.tsSignedOut");
    tsControl = ts.authUrl ? (
      <OutLink href={ts.authUrl}>{t("remote.signIn")}</OutLink>
    ) : (
      <span className="text-[12.5px] text-text-subtle">{t("remote.openTs")}</span>
    );
  } else if (!ts.running) {
    tsDesc = t("remote.tsStopped");
  } else if (!ts.https) {
    tsDesc = t("remote.tsNoHttps", { product: PRODUCT_NAME });
    tsControl = <OutLink href="https://login.tailscale.com/admin/dns">{t("remote.https")}</OutLink>;
  } else if (ts.enabled && ts.url) {
    tsDesc = ts.serving === false ? t("remote.tsNotServing") : t("remote.tsOnly", { who: ts.users.join(", ") });
    tsControl = (
      <Switch
        checked
        // i18n-ok: a brand
        label="Tailscale"
        busy={busy === "tailscale"}
        disabled={busy !== null}
        onChange={() => void act("tailscale", () => api.tailscale(false))}
      />
    );
  } else {
    tsControl = (
      <Switch
        checked={false}
        // i18n-ok: a brand
        label="Tailscale"
        busy={busy === "tailscale"}
        disabled={busy !== null}
        onChange={() => open("tailscale", () => api.tailscale(true))}
      />
    );
  }
  const refresh = !ts.enabled && !ts.fromEnv && (
    <button
      type="button"
      onClick={check}
      aria-label={t("remote.checkAgain")}
      title={t("remote.checkAgain")}
      className="grid size-8 place-items-center rounded-lg text-text-subtle hover:bg-hover hover:text-fg"
    >
      <RefreshCwIcon size={14} aria-hidden="true" />
    </button>
  );
  // The shared URL rides on the Tailscale link, so it is only offered once that link is on.
  const service = (ts.fromEnv || ts.enabled) && ts.running && ts.https && ts.service?.supported ? ts.service : null;
  let serviceDesc: ReactNode = null;
  if (service) {
    const label = service.name.replace(/^svc:/, "");
    if (!service.enabled) {
      serviceDesc = (
        <>
          {t("remote.serviceText")}
          {!service.tagged && (
            <span className="mt-1 block">
              {t("remote.needsTag")}
              <span className="mt-2 flex text-fg">
                <OutLink href="https://login.tailscale.com/admin/machines">{t("remote.machines")}</OutLink>
              </span>
            </span>
          )}
        </>
      );
    } else if (!service.serving) {
      serviceDesc = (
        <>
          {t("remote.sharedNotServing")}
          {service.url && <AddressLine url={service.url} scan={false} />}
        </>
      );
    } else if (!service.approved) {
      serviceDesc = (
        <>
          {t("remote.waitingBefore")} <code>{label}</code> {t("remote.waitingAfter")}
          {service.url && <AddressLine url={service.url} scan={false} />}
          <span className="mt-2 flex flex-wrap items-center gap-2 text-fg">
            <OutLink href="https://login.tailscale.com/admin/services">{t("remote.services")}</OutLink>
            <Pill variant="soft" disabled={busy !== null} onClick={check}>
              {busy === "check" ? t("remote.checking") : t("remote.checkAgain")}
            </Pill>
          </span>
        </>
      );
    } else {
      serviceDesc = (
        <>
          {t("remote.sharedOn")}
          {service.url && <AddressLine url={service.url} scan={false} />}
        </>
      );
    }
  }
  const showTsAddress = tsOn && ts.serving !== false && ts.url;

  // Cloudflare link: a public trycloudflare.com address behind a password.
  const turningOn = busy === "tunnel" && !tunnel.enabled;
  const cfDesc = tunnel.error ? <span className="text-danger-text">{tunnel.error}</span> : t("remote.cfText");
  const cf = state.cloudflareAccess;

  return ways(
    <>
      {asking && <CreateAccessDialog reason="remote" onClose={() => setAsking(false)} />}
      {errorNotice}
      <WayCard
        icon={<ShieldIcon size={17} />}
        // i18n-ok: a brand
        title="Tailscale"
        on={tsOn}
        badge={
          tsOn ? (
            <StatusPill tone="ok" dot>
              {t("remote.on")}
            </StatusPill>
          ) : undefined
        }
        desc={tsDesc}
        control={
          <>
            {refresh}
            {tsControl}
          </>
        }
      >
        {(showTsAddress || service) && (
          <div className="flex flex-col gap-3">
            {showTsAddress && <AddressLine url={ts.url!} />}
            {service && (
              <div className="flex items-start gap-3">
                <div className="min-w-0 flex-1 text-text-subtle">
                  <div className="text-[13px] font-medium text-fg">{t("remote.failover")}</div>
                  {serviceDesc}
                </div>
                <Switch
                  checked={service.enabled}
                  onChange={(on) => void act("service", () => api.tailscaleService(on))}
                  label={t("remote.failoverShort")}
                  busy={busy === "service"}
                  disabled={busy !== null}
                />
              </div>
            )}
          </div>
        )}
      </WayCard>
      <WayCard
        icon={<CloudIcon size={17} />}
        title={t("remote.cfLink")}
        on={tunnel.enabled}
        badge={
          turningOn ? (
            <StatusPill tone="wait">{tunnel.available ? t("remote.turningOn") : t("remote.downloading")}</StatusPill>
          ) : tunnel.enabled ? (
            <StatusPill tone="ok" dot>
              {t("remote.on")}
            </StatusPill>
          ) : undefined
        }
        desc={cfDesc}
        control={
          <Switch
            checked={tunnel.enabled || turningOn}
            label={t("remote.cfLink")}
            busy={busy === "tunnel"}
            disabled={busy !== null || (!tunnel.enabled && !state.password.set)}
            onChange={(on) =>
              on ? open("tunnel", () => api.tunnel(true)) : void act("tunnel", () => api.tunnel(false))
            }
          />
        }
      >
        <div className="flex flex-col gap-3">
          {tunnel.url && (
            <>
              <AddressLine url={tunnel.url} scan={!state.landingOnly && tunnel.enabled} />
              <p className="text-text-subtle">{t("remote.anyone", { product: PRODUCT_NAME })}</p>
            </>
          )}
          <PasswordLine state={state} busy={busy === "password"} onSave={savePassword} />
        </div>
      </WayCard>
      <WayCard
        icon={<GlobeIcon size={17} />}
        title={t("remote.domain")}
        on={!!cf}
        badge={
          cf ? (
            <StatusPill tone="ok" dot>
              {t("remote.on")}
            </StatusPill>
          ) : undefined
        }
        desc={cf ? t("remote.google", { emails: cf.emails.join(", ") }) : t("remote.domainText")}
        control={cf ? undefined : <OutLink href={ACCESS_GUIDE}>{t("remote.guide")}</OutLink>}
      >
        {cf?.url ? (
          <AddressLine url={cf.url} />
        ) : cf ? undefined : (
          <>
            {t("remote.needsAccount")}{" "}
            <a
              href={ACCESS_GUIDE}
              target="_blank"
              rel="noopener noreferrer"
              className="text-fg underline-offset-2 hover:underline"
            >
              {t("remote.followGuide")}
            </a>
          </>
        )}
      </WayCard>
      {tunnel.enabled && <Notice icon={<TriangleAlertIcon size={16} />}>{t("remote.warning")}</Notice>}
    </>,
  );
}
