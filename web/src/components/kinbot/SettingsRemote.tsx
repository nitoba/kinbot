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
import { Group, IconTile, Notice, Panel, StatusPill } from "./SettingsKit";
import { Skeleton } from "./Shimmer";

const ACCESS_GUIDE = "https://github.com/nitoba/kinbot/blob/main/docs/cloudflare-access.md";
const message = (error: unknown) => (error instanceof Error ? error.message : "Something went wrong");

async function copy(text: string) {
  try {
    await navigator.clipboard.writeText(text);
    toast("Link copied");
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
        <Pill variant="soft" className="h-7! px-2.5!" aria-label="Copy link" onClick={() => void copy(url)}>
          <CopyIcon size={13} aria-hidden="true" /> Copy
        </Pill>
        {scan && (
          <button
            type="button"
            aria-label="Show QR code"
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
          <p>Scan with your phone to open {PRODUCT_NAME}, then add it to your Home Screen.</p>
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
        <div className="flex min-h-[66px] items-center gap-3.5 px-4 py-3">
          <IconTile tone={on ? "on" : undefined}>{icon}</IconTile>
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[14px] leading-5 font-medium">
              {title}
              {badge}
            </div>
            <div className="text-[12.5px] leading-[18px] text-text-subtle [overflow-wrap:anywhere]">{desc}</div>
          </div>
          {control && <div className="flex shrink-0 items-center gap-2">{control}</div>}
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
        <KeyRoundIcon size={14} aria-hidden="true" /> Password set by BOT_PASSWORD in .env
      </div>
    );
  if (set && !changing)
    return (
      <div className="flex items-center gap-2">
        <span className="flex flex-1 items-center gap-2 text-success-text">
          <KeyRoundIcon size={14} aria-hidden="true" /> Password set · changing it signs out every other device
        </span>
        <button
          type="button"
          onClick={() => setChanging(true)}
          className="text-[12.5px] text-text-subtle underline-offset-2 hover:text-fg hover:underline"
        >
          Change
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
        aria-label={set ? "New password" : "Password"}
        placeholder={set ? "New password" : "Password"}
        minLength={8}
        required
        value={password}
        onChange={(event) => setPassword(event.target.value)}
        className="settings-input w-48"
      />
      <Pill type="submit" variant="soft" disabled={busy || password.length < 8}>
        {busy ? "Saving…" : "Save"}
      </Pill>
      {set && (
        <Pill type="button" variant="ghost" onClick={() => setChanging(false)}>
          Cancel
        </Pill>
      )}
      <span className="basis-full text-text-subtle">
        {set
          ? "Changing it signs out every other device."
          : state.localOnly
            ? "Require a password to open this profile."
            : "Set a password before turning the Cloudflare link on: anyone with a public link sees the sign-in page first."}
      </span>
    </form>
  );
}

function RemoteSkeleton() {
  return (
    <div role="status" aria-label="Loading remote access" className="shimmer-container flex flex-col gap-4">
      {[0, 1, 2].map((index) => (
        <Panel key={index}>
          <div className="flex min-h-[66px] items-center gap-3.5 px-4 py-3">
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
      setError(message(cause));
      void reread();
    } finally {
      setBusy(null);
    }
  };

  if (!state)
    return ways(
      error ? (
        <Notice tone="danger" title="Couldn't load remote access">
          <span role="alert">{error}</span>
          <div className="mt-2">
            <Pill variant="soft" onClick={() => void load()}>
              Try again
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
        <Group
          title="Local sign-in"
          hint="This profile is available on this device. Remote access is configured in the Personal profile."
        >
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
  let tsDesc: ReactNode = `A private https link that only ${ts.login ?? "you"} can open, from devices on your tailnet.`;
  let tsControl: ReactNode = null;
  const tsOn = ts.fromEnv || (ts.enabled && !!ts.url && !!ts.https);
  if (ts.fromEnv) {
    tsDesc = "Set up in .env (TAILNET_PORT).";
    tsControl = <Switch checked disabled label="Tailscale" onChange={() => {}} />;
  } else if (!ts.installed) {
    tsDesc = "Tailscale isn't installed on this machine.";
    tsControl = <OutLink href="https://tailscale.com/download">Get Tailscale</OutLink>;
  } else if (ts.needsLogin) {
    tsDesc = "Tailscale is signed out on this machine.";
    tsControl = ts.authUrl ? (
      <OutLink href={ts.authUrl}>Sign in</OutLink>
    ) : (
      <span className="text-[12.5px] text-text-subtle">Open Tailscale and sign in</span>
    );
  } else if (!ts.running) {
    tsDesc = "Tailscale isn't running on this machine. Start it, then check again.";
  } else if (!ts.https) {
    tsDesc = `HTTPS certificates are off for your tailnet. ${PRODUCT_NAME} needs them to work as an app on your phone.`;
    tsControl = <OutLink href="https://login.tailscale.com/admin/dns">Turn on HTTPS</OutLink>;
  } else if (ts.enabled && ts.url) {
    tsDesc =
      ts.serving === false
        ? "Tailscale isn't serving this link right now. Turn it off and on again."
        : `Only ${ts.users.join(", ")} can open it, from devices on your tailnet.`;
    tsControl = (
      <Switch
        checked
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
        label="Tailscale"
        busy={busy === "tailscale"}
        disabled={busy !== null}
        onChange={() => void act("tailscale", () => api.tailscale(true))}
      />
    );
  }
  const refresh = !ts.enabled && !ts.fromEnv && (
    <button
      type="button"
      onClick={check}
      aria-label="Check again"
      title="Check again"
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
          One permanent link that outlives any one machine. Turn it on here and on your other machine, such as a NAS and
          a Mac, and Tailscale opens whichever is up.
          {!service.tagged && (
            <span className="mt-1 block">
              Tailscale only lets tagged machines host a Service. Tag this machine in the Tailscale admin console first.
              <span className="mt-2 flex text-fg">
                <OutLink href="https://login.tailscale.com/admin/machines">Machines</OutLink>
              </span>
            </span>
          )}
        </>
      );
    } else if (!service.serving) {
      serviceDesc = (
        <>
          Tailscale isn't serving the shared link from this machine right now. Turn it off and on again.
          {service.url && <AddressLine url={service.url} scan={false} />}
        </>
      );
    } else if (!service.approved) {
      serviceDesc = (
        <>
          Waiting for Tailscale. Add a Service named <code>{label}</code> in the admin console and approve this machine
          as a host, then check again.
          {service.url && <AddressLine url={service.url} scan={false} />}
          <span className="mt-2 flex flex-wrap items-center gap-2 text-fg">
            <OutLink href="https://login.tailscale.com/admin/services">Services</OutLink>
            <Pill variant="soft" disabled={busy !== null} onClick={check}>
              {busy === "check" ? "Checking…" : "Check again"}
            </Pill>
          </span>
        </>
      );
    } else {
      serviceDesc = (
        <>
          This machine answers at the shared link. Turn it on on your other machine too, and the link keeps working when
          either one is off.
          {service.url && <AddressLine url={service.url} scan={false} />}
        </>
      );
    }
  }
  const showTsAddress = tsOn && ts.serving !== false && ts.url;

  // Cloudflare link: a public trycloudflare.com address behind a password.
  const turningOn = busy === "tunnel" && !tunnel.enabled;
  const cfDesc = tunnel.error ? (
    <span className="text-danger-text">{tunnel.error}</span>
  ) : (
    "Public link that works anywhere, protected by a password. No Cloudflare account needed."
  );
  const cf = state.cloudflareAccess;

  return ways(
    <>
      {errorNotice}
      <WayCard
        icon={<ShieldIcon size={17} />}
        title="Tailscale"
        on={tsOn}
        badge={
          tsOn ? (
            <StatusPill tone="ok" dot>
              On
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
                  <div className="text-[13px] font-medium text-fg">Shared failover URL (Tailscale Service)</div>
                  {serviceDesc}
                </div>
                <Switch
                  checked={service.enabled}
                  onChange={(on) => void act("service", () => api.tailscaleService(on))}
                  label="Shared failover URL"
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
        title="Cloudflare link"
        on={tunnel.enabled}
        badge={
          turningOn ? (
            <StatusPill tone="wait">{tunnel.available ? "Turning on…" : "Downloading cloudflared…"}</StatusPill>
          ) : tunnel.enabled ? (
            <StatusPill tone="ok" dot>
              On
            </StatusPill>
          ) : undefined
        }
        desc={cfDesc}
        control={
          <Switch
            checked={tunnel.enabled || turningOn}
            label="Cloudflare link"
            busy={busy === "tunnel"}
            disabled={busy !== null || (!tunnel.enabled && !state.password.set)}
            onChange={(on) => void act("tunnel", () => api.tunnel(on))}
          />
        }
      >
        <div className="flex flex-col gap-3">
          {tunnel.url && (
            <>
              <AddressLine url={tunnel.url} scan={!state.landingOnly && tunnel.enabled} />
              <p className="text-text-subtle">
                Anyone with this link sees the sign-in page. It changes each time {PRODUCT_NAME} restarts.
              </p>
            </>
          )}
          <PasswordLine state={state} busy={busy === "password"} onSave={savePassword} />
        </div>
      </WayCard>
      <WayCard
        icon={<GlobeIcon size={17} />}
        title="Your own domain"
        on={!!cf}
        badge={
          cf ? (
            <StatusPill tone="ok" dot>
              On
            </StatusPill>
          ) : undefined
        }
        desc={
          cf
            ? `${cf.emails.join(", ")} can sign in with Google on your domain.`
            : "Use bot.yourname.com with Google sign-in through Cloudflare Access."
        }
        control={cf ? undefined : <OutLink href={ACCESS_GUIDE}>Guide</OutLink>}
      >
        {cf?.url ? (
          <AddressLine url={cf.url} />
        ) : cf ? undefined : (
          <>
            Needs a Cloudflare account and 10 minutes.{" "}
            <a
              href={ACCESS_GUIDE}
              target="_blank"
              rel="noopener noreferrer"
              className="text-fg underline-offset-2 hover:underline"
            >
              Follow the guide →
            </a>
          </>
        )}
      </WayCard>
      {tunnel.enabled && (
        <Notice icon={<TriangleAlertIcon size={16} />}>
          Anyone with the Cloudflare link and password can use your bots, including their logins in the Vault. Use a
          long password.
        </Notice>
      )}
    </>,
  );
}
