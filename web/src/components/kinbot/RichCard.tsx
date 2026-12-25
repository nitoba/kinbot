// The shell every rich card shares (boards "27 · Requests" and "26 · Generative UI · Pieces"): a raised card with a
// header (a tile, the title, a line under it, something at the right), a body, and a footer with a hint on the left and
// the buttons on the right, at most one of them the main one. It only draws: what the card means stays with its owner.
// The card wears its bot's colour (`color`) or the amber of a request that waits on a decision (`tone="warn"`).
import { clsx } from "clsx";
import {
  type ElementType,
  type HTMLAttributes,
  type ReactNode,
  type Ref,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
} from "react";
import { CheckIcon, CopyIcon } from "../../icons";
import { t } from "../../lib/i18n";
import { botTokens } from "../../lib/kinbot/botTokens";
import { pageRect } from "../../lib/kinbot/pageUnits";

export type RichTone = "bot" | "warn" | "danger";

export function RichCard({
  tone = "bot",
  color,
  waiting,
  className,
  style,
  children,
  ref,
  ...rest
}: HTMLAttributes<HTMLElement> & {
  ref?: Ref<HTMLElement>;
  tone?: RichTone;
  /** The bot's colour name; the card's tint, its tile and its main button follow it. */
  color?: string;
  /** A request that waits on the person: the border takes the tint. */
  waiting?: boolean;
}) {
  const merged: CSSProperties = { ...(color ? botTokens(color) : null), ...style };
  return (
    <section
      {...rest}
      ref={ref}
      style={merged}
      data-tone={tone}
      data-waiting={waiting ? "" : undefined}
      className={clsx("rich-card fade-up", className)}
    >
      {children}
    </section>
  );
}

/** The 38 px tile in the card's tint: an icon, a bot's face (pass `bare`) or an app's logo. */
export function IconTile({
  tint = "tint",
  size = 38,
  bare,
  className,
  children,
}: {
  tint?: "tint" | "success" | "danger" | "neutral";
  size?: number;
  /** No tile behind it: the child is already a round picture (a face). */
  bare?: boolean;
  className?: string;
  children: ReactNode;
}) {
  return (
    <span
      aria-hidden="true"
      data-tint={tint}
      data-bare={bare ? "" : undefined}
      style={{ width: size, height: size }}
      className={clsx("rich-tile", className)}
    >
      {children}
    </span>
  );
}

export function RichHeader({
  tile,
  title,
  subtitle,
  aside,
  as: Heading = "h3",
}: {
  tile?: ReactNode;
  title: ReactNode;
  subtitle?: ReactNode;
  aside?: ReactNode;
  as?: ElementType;
}) {
  return (
    <header className="rich-head">
      {tile}
      <div className="rich-head-text">
        <Heading className="rich-title">{title}</Heading>
        {subtitle && <p className="rich-sub">{subtitle}</p>}
      </div>
      {aside && <div className="rich-head-aside">{aside}</div>}
    </header>
  );
}

export function RichBody({ className, children, ...rest }: HTMLAttributes<HTMLDivElement>) {
  return (
    <div {...rest} className={clsx("rich-body", className)}>
      {children}
    </div>
  );
}

/**
 * A hint on the left and the buttons on the right. On a phone the hint (with the seal, when there is one) is a row of its
 * own and the buttons fill the width; `primaryFirst` puts the main one above the others there, as on the boards.
 */
export function RichFooter({
  hint,
  seal,
  primaryFirst,
  children,
}: {
  hint?: ReactNode;
  /** Shown here on a phone only: the header carries it everywhere else. */
  seal?: ReactNode;
  primaryFirst?: boolean;
  children?: ReactNode;
}) {
  return (
    <footer className="rich-foot">
      {(hint || seal) && (
        <div className="rich-foot-hint">
          {seal && <span className="rich-foot-seal">{seal}</span>}
          {hint && <span className="rich-hint">{hint}</span>}
        </div>
      )}
      {children && (
        <div className="rich-actions" data-primary-first={primaryFirst ? "" : undefined}>
          {children}
        </div>
      )}
    </footer>
  );
}

/** The inset panel: the darkest surface in the card, a small label over what it holds (the command, mono). */
export function InsetPanel({
  label,
  action,
  mono,
  className,
  children,
}: {
  label?: ReactNode;
  /** A small control at the label's right (copy). */
  action?: ReactNode;
  mono?: boolean;
  className?: string;
  children: ReactNode;
}) {
  return (
    <div className={clsx("rich-inset", className)} data-mono={mono ? "" : undefined}>
      {(label || action) && (
        <div className="rich-inset-label">
          <span>{label}</span>
          {action}
        </div>
      )}
      {children}
    </div>
  );
}

/**
 * Keeps the scroll position steady while a card turns into its receipt (or back): the box eases from the height it had to
 * the height it has, so the page doesn't jump. `stateKey` changes when the content is swapped. Reduced motion swaps at once.
 */
export function Settle({
  stateKey,
  className,
  children,
}: {
  stateKey: string;
  className?: string;
  children: ReactNode;
}) {
  const box = useRef<HTMLDivElement>(null);
  const before = useRef<{ key: string; height: number } | null>(null);
  useLayoutEffect(() => {
    const element = box.current;
    if (!element) return;
    const height = pageRect(element.getBoundingClientRect()).height;
    const last = before.current;
    before.current = { key: stateKey, height };
    if (!last || last.key === stateKey || Math.abs(last.height - height) < 2) return;
    if (typeof element.animate !== "function" || window.matchMedia?.("(prefers-reduced-motion: reduce)").matches)
      return;
    element.animate(
      [
        { height: `${last.height}px`, overflow: "hidden" },
        { height: `${height}px`, overflow: "hidden" },
      ],
      { duration: 180, easing: "cubic-bezier(0.2, 0.8, 0.2, 1)" },
    );
  });
  return (
    <div ref={box} className={className} data-settle={stateKey}>
      {children}
    </div>
  );
}

/** A stable id for a disclosure's panel. */
export function usePanelId() {
  return `rich-${useId().replace(/:/g, "")}`;
}

/** Copies `text` and says so for a moment. A browser that refuses (no secure context) leaves the button as it was. */
export function CopyButton({ text, label = t("request.copy") }: { text: string; label?: string }) {
  const [done, setDone] = useState(false);
  useEffect(() => {
    if (!done) return;
    const timer = window.setTimeout(() => setDone(false), 1600);
    return () => window.clearTimeout(timer);
  }, [done]);
  return (
    <button
      type="button"
      aria-label={done ? t("request.copied") : label}
      onClick={() => {
        void navigator.clipboard?.writeText(text).then(
          () => setDone(true),
          () => undefined,
        );
      }}
      className="rich-copy"
    >
      {done ? <CheckIcon size={15} aria-hidden="true" /> : <CopyIcon size={15} aria-hidden="true" />}
    </button>
  );
}
