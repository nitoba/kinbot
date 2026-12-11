import { useState, type CSSProperties, type ReactNode } from "react";
import { appTint } from "../lib/kinbot/connectApps";
import { appDomain, siteIconUrl } from "../lib/siteIcons";
import { TicketImg } from "./TicketImg";

type Source = string | null | undefined;

/** The logo that loaded for an app, by name: every place that draws the app then shows the same picture, at once. */
const loaded = new Map<string, string>();
const keyOf = (name: string) => name.trim().toLocaleLowerCase();

/** The logos to try for an app, best first: the one already shown elsewhere, its own icons, then its site's icon. */
export function appIconSources(name: string, icons: Source | Source[], domain?: string | null) {
  const known = appDomain(name);
  const candidates = [
    loaded.get(keyOf(name)),
    ...(Array.isArray(icons) ? icons : [icons]),
    known && siteIconUrl(known),
    domain && siteIconUrl(domain),
  ];
  return [...new Set(candidates.filter((value): value is string => Boolean(value)))];
}

/**
 * An app's logo, on a white plate like the app's own icon. Until the picture arrives the app's initial sits on a square in
 * its colour, and the logo fades in over it, so nothing moves. Each source that fails gives way to the next; when none is
 * left, `fallback` (or the initial) stays.
 */
export function AppIcon({
  name,
  src,
  domain,
  fallback,
  badge,
  size = 36,
  className,
}: {
  name: string;
  src?: Source | Source[];
  domain?: string | null;
  fallback?: ReactNode;
  badge?: ReactNode;
  /** 36 in a row, 46 on a card, 64 at the head of the app's page. */
  size?: number;
  className?: string;
}) {
  const sources = appIconSources(name, src, domain);
  const [failed, setFailed] = useState<string[]>([]);
  const logo = sources.find((source) => !failed.includes(source));
  const [shown, setShown] = useState<string | null>(() => (logo && loaded.get(keyOf(name)) === logo ? logo : null));
  const ready = Boolean(logo) && shown === logo;
  const tint = appTint(name);
  const tile = (
    <span
      data-app-name={name}
      data-logo={ready ? "" : undefined}
      className={`app-logo ${className ?? ""}`}
      style={{ "--logo-size": `${size}px`, ...(tint ? { "--tint": tint } : null) } as CSSProperties}
    >
      <span className="app-logo-letter" aria-hidden="true">
        {(!logo && fallback) || name.trim().slice(0, 1).toUpperCase()}
      </span>
      {logo && (
        <TicketImg
          key={logo}
          src={logo}
          alt=""
          loading="lazy"
          className="app-logo-img"
          onLoad={() => {
            loaded.set(keyOf(name), logo);
            setShown(logo);
          }}
          onBroken={() => {
            if (loaded.get(keyOf(name)) === logo) loaded.delete(keyOf(name));
            setFailed((list) => [...list, logo]);
          }}
        />
      )}
    </span>
  );
  if (!badge) return tile;
  return (
    <span className="relative shrink-0">
      {tile}
      <span className="absolute -bottom-1 -right-1 grid size-4 place-items-center rounded-full bg-success text-white ring-2 ring-elevated">
        {badge}
      </span>
    </span>
  );
}
