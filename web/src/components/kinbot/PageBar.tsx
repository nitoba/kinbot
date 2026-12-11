// The bar at the top of a page (All chats, Routines, Work, the Bot map): its icon on a tile, its name, one line about it, and
// its controls at the right. On a phone the tile is the way back.
import { useRef, type ReactNode } from "react";
import { clsx } from "clsx";
import { ArrowLeftIcon, type IconComponent } from "../../icons";
import { t } from "../../lib/i18n";
import { Tile } from "./finish";
import { useThumb } from "./finish/useThumb";

export function PageBar({
  icon: Icon,
  title,
  sub,
  narrow,
  back = t("words.back"),
  onBack,
  live,
  className,
  children,
}: {
  icon: IconComponent;
  title: string;
  sub?: ReactNode;
  narrow: boolean;
  /** What the way back says to a screen reader. */
  back?: string;
  onBack?: () => void;
  /** The line under the name is read out when it changes. */
  live?: boolean;
  className?: string;
  children?: ReactNode;
}) {
  return (
    <header className={clsx("kin-pagebar", className)}>
      {narrow ? (
        <button type="button" aria-label={back} onClick={onBack} className="kin-pagebar-back">
          <ArrowLeftIcon size={20} aria-hidden="true" />
        </button>
      ) : (
        <Tile size={42}>
          <Icon size={21} aria-hidden="true" />
        </Tile>
      )}
      <div className="kin-pagebar-copy">
        <h1>{title}</h1>
        {sub && (
          <p className="kin-pagebar-sub" aria-live={live ? "polite" : undefined}>
            {sub}
          </p>
        )}
      </div>
      {children}
    </header>
  );
}

/** A period to look at (24 h · 7 days · 30 days): toggle buttons over one thumb that slides. */
export function RangeSwitch<T extends string>({
  label,
  value,
  options,
  onChange,
  className,
}: {
  label: string;
  value: T;
  options: readonly { id: T; label: string }[];
  onChange: (id: T) => void;
  className?: string;
}) {
  const row = useRef<HTMLDivElement>(null);
  const thumb = useThumb(row, value, options.length);
  return (
    <div ref={row} role="group" aria-label={label} className={clsx("kf-seg", className)}>
      {thumb && <span aria-hidden="true" className="kf-seg-thumb" style={thumb} />}
      {options.map((option) => (
        <button
          key={option.id}
          type="button"
          data-id={option.id}
          aria-pressed={value === option.id}
          onClick={() => onChange(option.id)}
          className="kf-seg-item max-sm:min-h-11"
        >
          {option.label}
        </button>
      ))}
    </div>
  );
}
