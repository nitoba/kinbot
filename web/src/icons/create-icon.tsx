import { forwardRef, useId } from "react";
import type { ForwardRefExoticComponent, ReactNode, RefAttributes, SVGProps } from "react";

export interface IconProps extends Omit<SVGProps<SVGSVGElement>, "ref"> {
  /** Width and height. Default 24. */
  size?: number | string;
  /** Accessible name. Without it (or aria-label) the icon is decorative and hidden from assistive tech. */
  title?: string;
}

export type IconComponent = ForwardRefExoticComponent<IconProps & RefAttributes<SVGSVGElement>>;

/**
 * The shell every icon shares. Colour comes from currentColor: the detail tone is the full colour and the body tone is
 * the same colour at half opacity. A place can change either tone with --kbs-detail / --kbs-body (and the *-opacity pair).
 * Every drawing sits between 2 and 22 of its 24-unit box, so the view crops that margin and the icon fills its size.
 * `[dx, dy]` nudges a drawing so its weight, not only its outline, sits in the middle: beside a word it must look centred.
 * Each svg carries `class="kin-icon"` and `data-icon="<name>"`, so styles and tests find an icon by what it is.
 */
export function createIcon(
  name: string,
  displayName: string,
  render: (id: string) => ReactNode,
  [dx, dy]: readonly [number, number] = [0, 0],
): IconComponent {
  const Component = forwardRef<SVGSVGElement, IconProps>(function KinIcon(
    { size = 24, title, className, children, ...props },
    ref,
  ) {
    const id = "ki" + useId().replace(/[^a-zA-Z0-9_-]/g, "");
    // At 13 px and under the body would fill the icon into a blot, so it is drawn lighter.
    const shell = typeof size === "number" && size <= 13 ? "kin-icon kin-icon-small" : "kin-icon";
    const labelled = Boolean(title || props["aria-label"] || props["aria-labelledby"]);
    return (
      <svg
        ref={ref}
        xmlns="http://www.w3.org/2000/svg"
        width={size}
        height={size}
        viewBox={`${2 - dx} ${2 - dy} 20 20`}
        overflow="visible"
        shapeRendering="geometricPrecision"
        focusable="false"
        role={labelled ? "img" : undefined}
        aria-hidden={labelled ? undefined : true}
        aria-labelledby={title && !props["aria-label"] ? `${id}-title` : undefined}
        className={className ? `${shell} ${className}` : shell}
        data-icon={name}
        {...props}
      >
        {title ? <title id={`${id}-title`}>{title}</title> : null}
        {render(id)}
        {children}
      </svg>
    );
  });
  Component.displayName = displayName;
  return Component;
}
