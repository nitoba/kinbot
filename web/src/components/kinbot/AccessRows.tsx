// (#67) The rows and cards Details › Access is made of (board "24 · Access · Details panel" and "State sheet"). Drawing only: what
// they say comes from `GET /api/bots/:slug/access` (see `lib/kinbot/accessView.ts`).
import { clsx } from "clsx";
import { t } from "../../lib/i18n";
import {
  ChevronRightIcon,
  EyeOffIcon,
  LaptopIcon,
  LockIcon,
  ServerIcon,
  ShieldCheckIcon,
  ShieldOffIcon,
} from "../../icons";
import { useId, useState, type CSSProperties, type ReactNode } from "react";
import type { AccessView } from "../../lib/kinbot/accessView";
import { hiddenSummary } from "../../lib/kinbot/accessView";
import { Skeleton } from "./Shimmer";

/** A path with a place to break after each slash, so a narrow panel wraps it between folders and never inside a name. */
const breakable = (path: string) => path.replaceAll("/", "/\u200b");

/** One section: a small title, then its rows. Sections fade up one after another (`--i`, 30 ms apart). */
export function AccessSection({ title, index, children }: { title: string; index: number; children: ReactNode }) {
  return (
    <section className="kin-acc-sec" style={{ ["--i" as string]: index } as CSSProperties} aria-label={title}>
      <h3 className="kin-acc-title">{title}</h3>
      <div className="kin-acc-rows">{children}</div>
    </section>
  );
}

export function AccessRow({
  icon,
  children,
  tag,
  tone,
  fresh,
  mono,
  title,
  onClick,
}: {
  icon: ReactNode;
  children: ReactNode;
  tag?: ReactNode;
  tone?: "never" | "always";
  /** Arrived since the last read: slides in highlighted. */
  fresh?: boolean;
  mono?: boolean;
  title?: string;
  onClick?: () => void;
}) {
  const body = (
    <>
      <span className="kin-acc-icon" data-tone={tone} aria-hidden="true">
        {icon}
      </span>
      <span className={clsx("kin-acc-text", mono && "kin-acc-mono")} title={title}>
        {mono && typeof children === "string" ? breakable(children) : children}
      </span>
      {tag && <span className="kin-acc-tag">{tag}</span>}
    </>
  );
  return onClick ? (
    <button type="button" className="kin-acc-row" data-new={fresh || undefined} onClick={onClick}>
      {body}
    </button>
  ) : (
    <div className="kin-acc-row" data-new={fresh || undefined}>
      {body}
    </div>
  );
}

/** A row that opens in place: its height is animated and its items fade in (220 ms). */
export function Expandable({
  icon,
  label,
  items,
  tag,
  pending,
}: {
  /** Not enforced yet (T3 isn't launching the sandbox): drawn dim. */
  pending?: boolean;
  icon: ReactNode;
  label: string;
  items: { key: string; icon: ReactNode; text: string; title?: string; count?: number }[];
  tag?: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const panel = useId();
  return (
    <div className="kin-acc-fold" data-open={open || undefined} data-pending={pending || undefined}>
      <button
        type="button"
        className="kin-acc-row kin-acc-foldhead"
        aria-expanded={open}
        aria-controls={panel}
        onClick={() => setOpen(!open)}
      >
        <span className="kin-acc-icon" aria-hidden="true">
          {icon}
        </span>
        <span className="kin-acc-text">{label}</span>
        {tag && <span className="kin-acc-tag">{tag}</span>}
        <ChevronRightIcon size={14} aria-hidden="true" className="kin-acc-chevron" />
      </button>
      <div id={panel} className="kin-acc-foldbody" role="region" aria-label={label} inert={!open}>
        <ul className="kin-acc-folditems">
          {items.map((item, index) => (
            <li
              key={item.key}
              className="kin-acc-miniature"
              style={{ ["--i" as string]: index } as CSSProperties}
              title={item.title}
            >
              <span className="kin-acc-icon" aria-hidden="true">
                {item.icon}
              </span>
              <span className="kin-acc-text">{item.text}</span>
              {item.count !== undefined && item.count > 1 && <span className="kin-acc-tag">{item.count}</span>}
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}

/** The big card at the top: green when the bot is in its sandbox, amber when it runs as you (or can't be isolated here). */
export function StateCard({
  view,
  name,
  running,
  onTurnOn,
}: {
  view: AccessView;
  name: string;
  /** (#160) What it has running now: all of it with the isolation in use, something without, or not known. */
  running: "current" | "old" | "unknown";
  onTurnOn: () => void;
}) {
  const { isolation } = view;
  if (isolation.provider) {
    return (
      <Card tone="warn" icon={<ShieldOffIcon size={16} />} title={t("access.uncovered")}>
        {t("access.uncovered.text", { provider: isolation.provider, name })}
      </Card>
    );
  }
  if (isolation.state === "unavailable") {
    const mac = view.platform === "darwin";
    return (
      <Card
        tone="warn"
        icon={<LaptopIcon size={16} />}
        title={mac ? "Isolation isn't available on macOS yet" : "Isolation isn't available here"}
      >
        {mac
          ? `${name} runs as you here. Keep bots with sensitive work on Linux, or limit them with Never rules.`
          : `${name} runs as you here. ${isolation.reason ?? ""}`.trim()}
      </Card>
    );
  }
  if (isolation.state === "off") {
    return (
      <Card
        tone="warn"
        icon={<ShieldOffIcon size={16} />}
        title={`${name} runs as you`}
        action={
          <button type="button" className="kin-acc-action" onClick={onTurnOn}>
            <ShieldCheckIcon size={14} aria-hidden="true" /> Turn on isolation
          </button>
        }
      >
        {`It can read and change what you can, your other bots' folders included. Turn on isolation to hide Kinbot's secrets from it and limit where its commands write.`}
      </Card>
    );
  }
  if (isolation.active === false) {
    return (
      <Card tone="warn" icon={<ShieldOffIcon size={16} />} title="Isolation is on, but T3 isn't using it yet">
        {`${name}'s next session starts in the sandbox once T3 Code launches it. Turn isolation off and on again in Settings to apply it.`}
      </Card>
    );
  }
  if (running === "old")
    return (
      <Card tone="warn" icon={<ShieldOffIcon size={16} />} title={t("access.sessions.title", { bot: name })}>
        {t("access.sessions.text", { bot: name })}
      </Card>
    );
  if (running === "unknown")
    return (
      <Card tone="warn" icon={<ShieldOffIcon size={16} />} title={t("access.sessions.unknown.title", { bot: name })}>
        {t("access.sessions.unknown.text", { bot: name })}
      </Card>
    );
  return (
    <Card tone="ok" icon={<ShieldCheckIcon size={16} />} title={`${name} runs in its own sandbox`}>
      {`Its commands write only where listed here and can't read what's hidden. It can still read the rest of your files.${
        isolation.active === null ? " T3 Code isn't answering, so Kinbot can't confirm it." : ""
      }`}
    </Card>
  );
}

function Card({
  tone,
  icon,
  title,
  children,
  action,
}: {
  tone: "ok" | "warn";
  icon: ReactNode;
  title: string;
  children: ReactNode;
  action?: ReactNode;
}) {
  return (
    <div className="kin-acc-card" data-tone={tone} role="status">
      <span className="kin-acc-draw" aria-hidden="true">
        {icon}
      </span>
      <div className="min-w-0">
        <p className="kin-acc-card-title">{title}</p>
        <p className="kin-acc-card-text">{children}</p>
        {action}
      </div>
    </div>
  );
}

/** A bot on another computer: its access is set there. */
export function RemoteCard({ machine, name }: { machine: string; name: string }) {
  return (
    <div className="kin-acc-card kin-acc-remote" data-tone="plain" role="status">
      <span className="kin-acc-draw" aria-hidden="true">
        <ServerIcon size={16} />
      </span>
      <div className="min-w-0">
        <p className="kin-acc-card-title">{`Access is set on ${machine}`}</p>
        <p className="kin-acc-card-text">{`Open Kinbot there to see and change what ${name} can reach.`}</p>
      </div>
    </div>
  );
}

/** What the sandbox hides, as one line that opens into the groups the plan makes. */
export function HiddenRows({ view, pending }: { view: AccessView; pending: boolean }) {
  if (!view.hidden.length) {
    return (
      <AccessRow icon={<EyeOffIcon size={15} />} tone={undefined}>
        {t(view.isolation.state === "off" ? "access.hidden.off" : "access.hidden.none")}
      </AccessRow>
    );
  }
  return (
    <Expandable
      icon={<EyeOffIcon size={15} />}
      pending={pending}
      label={
        pending
          ? t("access.hidden.later", { what: hiddenSummary(view.hidden) })
          : t("access.hidden.now", { what: hiddenSummary(view.hidden) })
      }
      items={view.hidden.map((group) => ({
        key: group.id,
        icon: <EyeOffIcon size={14} />,
        text: t(`access.hidden.${group.id}`),
        title: group.paths.join("\n"),
        count: group.count,
      }))}
    />
  );
}

export function LockedRows({ view, pending }: { view: AccessView; pending: boolean }) {
  if (!view.locked.count) return null;
  return (
    <Expandable
      icon={<LockIcon size={15} />}
      pending={pending}
      label={`${pending ? "Read-only once T3 uses the sandbox" : "Read-only"}: your settings, shell start-up and ${view.locked.count - 2 > 0 ? `${view.locked.count - 2} more places` : "tools"}`}
      items={view.locked.paths.map((file) => ({ key: file, icon: <LockIcon size={13} />, text: file }))}
    />
  );
}

/** The placeholder before the first answer: four bars in the final layout, one shared sweep. */
export function AccessShimmer() {
  return (
    <div className="shimmer-container kin-acc-shimmer" role="status" aria-label="Loading what this bot can reach">
      {[0, 1, 2, 3].map((index) => (
        <Skeleton key={index} width="100%" height={36} radius={12} />
      ))}
    </div>
  );
}
