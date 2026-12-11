// A card: the surface everything sits on (docs/design/FINISH.md, "Card"). It only draws. `tint` is the colour of the thing
// (a provider, an app, a bot): the corner glows in it. `tone` is a state, and takes the whole edge. `onClick` makes it a button.
import { clsx } from "clsx";
import type { CSSProperties, ElementType, HTMLAttributes, ReactNode, Ref } from "react";

export type CardTone = "warn" | "danger" | "success" | "bot";

export function Card({
  as,
  tint,
  tone,
  selected,
  press,
  pad,
  dashed,
  className,
  style,
  ref,
  children,
  ...rest
}: Omit<HTMLAttributes<HTMLElement>, "title"> & {
  as?: ElementType;
  ref?: Ref<HTMLElement>;
  /** Any CSS colour. The card's corner glows in it and, once selected, so does its edge. */
  tint?: string;
  /** What the card is in: it waits for the person, it failed, it is done. */
  tone?: CardTone;
  selected?: boolean;
  /** It reacts to the pointer. A card with `onClick` is a button already; pass this for a link or a label. */
  press?: boolean;
  /** The usual 16 px inside. */
  pad?: boolean;
  /** A place for something that isn't there yet. */
  dashed?: boolean;
  disabled?: boolean;
  href?: string;
  type?: string;
}) {
  const Tag = as ?? (rest.onClick ? "button" : "div");
  const own = tint ? ({ "--tint": tint, ...style } as CSSProperties) : style;
  return (
    <Tag
      {...(Tag === "button" ? { type: "button" } : null)}
      {...rest}
      ref={ref}
      style={own}
      data-glow={tint ? "" : undefined}
      data-tone={tone}
      data-selected={selected ? "" : undefined}
      data-press={(press ?? !!rest.onClick) ? "" : undefined}
      data-pad={pad ? "" : undefined}
      data-dashed={dashed ? "" : undefined}
      className={clsx("kf-card", className)}
    >
      {children}
    </Tag>
  );
}

/** A darker panel inside a card: a command, a note, a figure. */
export function Inset({ className, children, ...rest }: HTMLAttributes<HTMLDivElement> & { children: ReactNode }) {
  return (
    <div {...rest} className={clsx("kf-inset", className)}>
      {children}
    </div>
  );
}
