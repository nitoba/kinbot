import clsx from "clsx";
import {
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type ButtonHTMLAttributes,
  type ReactNode,
  type Ref,
  type RefObject,
} from "react";
import { createPortal } from "react-dom";
import { ChevronLeftIcon, ChevronRightIcon, XIcon } from "../icons";
import "../mobile-settings.css";
import { modalShape } from "../lib/kinbot/modalShape"; // a phone shows most modals as a bottom sheet
import { modalPanels } from "../lib/kinbot/overlayExit"; // a dialog fading out is not the top dialog
import { usePillLoading } from "../lib/kinbot/pillLoading"; // Pill's `loading`
import { t } from "../lib/i18n";
import { pagePoint, pageWindow, pageZoom } from "../lib/kinbot/pageUnits";
import { useTopLayer } from "../lib/kinbot/useTopLayer"; // Menu
import { openingFocus } from "../lib/kinbot/modalFocus"; // Where a dialog puts focus when it opens

export function IconButton({
  className,
  children,
  ref,
  ...rest
}: ButtonHTMLAttributes<HTMLButtonElement> & { ref?: Ref<HTMLButtonElement> }) {
  return (
    <button
      ref={ref}
      type="button"
      {...rest}
      className={clsx(
        "kf-hit grid size-8 shrink-0 place-items-center rounded-full text-muted transition-colors enabled:hover:bg-hover enabled:hover:text-fg disabled:opacity-40", // a disabled piece has no hover
        className,
      )}
    >
      {children}
    </button>
  );
}

export function RoundButton({
  className,
  children,
  ...rest
}: ButtonHTMLAttributes<HTMLButtonElement> & { ref?: Ref<HTMLButtonElement> }) {
  return (
    <button
      type="button"
      {...rest}
      className={clsx(
        "kf-hit grid size-[30px] shrink-0 place-items-center rounded-full border border-line bg-elevated/40 text-fg/80 transition-colors enabled:hover:bg-hover enabled:hover:text-fg",
        className,
      )} // a disabled piece has no hover
    >
      {children}
    </button>
  );
}

// `loading` (lib/kinbot/pillLoading.ts) keeps the pill's exact size and swallows clicks while the label is the verb
// in progress, with no hover. A caller that only sets `disabled` keeps working as before.
export function Pill({
  variant = "primary",
  className,
  children,
  loading,
  onClick,
  ref,
  ...rest
}: ButtonHTMLAttributes<HTMLButtonElement> & {
  ref?: Ref<HTMLButtonElement>;
  /** primary: THE action of the view, one per view. soft: secondary, an outline. tonal: secondary, filled, where there is no
   * card around it (a section's heading). ghost: quiet. danger: red. (docs/design/FINISH.md, "Buttons") */
  variant?: "primary" | "soft" | "tonal" | "ghost" | "danger";
  loading?: boolean;
}) {
  const busy = usePillLoading({ loading, onClick, ref });
  return (
    <button
      type="button"
      {...rest}
      {...busy}
      data-pill={variant}
      className={clsx("kf-btn", className)} // 36 px, radius 10, one look per variant (finish.css, "Buttons")
    >
      {children}
    </button>
  );
}

export function Switch({
  checked,
  onChange,
  label,
  labelledBy,
  describedBy,
  busy,
  disabled,
}: {
  checked: boolean;
  onChange: (v: boolean) => void;
  label?: string;
  labelledBy?: string;
  describedBy?: string;
  busy?: boolean;
  disabled?: boolean;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={labelledBy ? undefined : label}
      aria-labelledby={labelledBy}
      aria-describedby={describedBy}
      aria-busy={busy || undefined}
      disabled={disabled}
      onClick={(e) => {
        e.stopPropagation();
        onChange(!checked);
      }}
      className={clsx(
        "switch kf-hit relative h-[22px] w-[38px] shrink-0 rounded-full", // its colours and its spring are in finish.css
      )}
    >
      <span
        className={clsx(
          "absolute top-[3px] left-0 size-4 rounded-full shadow",
          checked ? "translate-x-[19px]" : "translate-x-[3px]",
        )}
      />
    </button>
  );
}

export function Modal({
  onClose,
  onDismiss,
  onBack,
  children,
  className,
  title,
  label = "Dialog",
  headerActions,
  backIcon,
  backdropStyle,
  backdropClassName,
  bare,
  initialFocus,
}: {
  onClose: () => void;
  /** The caller draws its own head (title and ×), so the dialog adds none: a phone sheet showed both */ bare?: boolean;
  /** The click outside and Esc, when they must not do what × does (default: onClose) */ onDismiss?: () => void;
  onBack?: () => void;
  children: ReactNode;
  className?: string;
  title?: ReactNode;
  label?: string;
  headerActions?: ReactNode;
  backIcon?: ReactNode;
  backdropStyle?: CSSProperties;
  backdropClassName?: string;
  initialFocus?: RefObject<HTMLElement | null>;
}) {
  const panel = useRef<HTMLDivElement>(null);
  const previousFocus = useRef(document.activeElement);
  const close = useRef(onDismiss ?? onClose); // onDismiss
  close.current = onDismiss ?? onClose;
  const titleId = useId();
  useEffect(() => {
    const elements = () =>
      Array.from(
        panel.current?.querySelectorAll<HTMLElement>("button, a[href], input, textarea, select, [tabindex]") ?? [],
      ).filter(
        (element) =>
          !element.matches(':disabled, [tabindex="-1"], [hidden]') &&
          element.getClientRects().length > 0 &&
          getComputedStyle(element).visibility !== "hidden",
      );
    // a dialog opens on a field its caller names, else its first text field, else the panel: never on × or "Got it", which would draw a focus ring on open (lib/kinbot/modalFocus.ts)
    if (modalPanels().at(-1) === panel.current && !panel.current?.contains(document.activeElement))
      (initialFocus?.current ?? openingFocus(elements()) ?? panel.current)?.focus(); // modalPanels() skips a ghost
    const onKey = (e: KeyboardEvent) => {
      // modalPanels() skips a ghost; under an inert page (the sign-in over the app) a dialog is out of reach, keys too
      if (modalPanels().at(-1) !== panel.current || panel.current?.closest("[inert]")) return;
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopImmediatePropagation();
        close.current();
      }
      if (e.key !== "Tab") return;
      const list = elements();
      const first = list[0];
      const last = list.at(-1);
      if (!first || !last) {
        e.preventDefault();
        panel.current?.focus();
        return;
      }
      if (e.shiftKey && (document.activeElement === first || !panel.current?.contains(document.activeElement))) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && (document.activeElement === last || !panel.current?.contains(document.activeElement))) {
        e.preventDefault();
        first.focus();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("keydown", onKey);
      // A remembered control restores focus; the page itself was never a trigger, and focusing it would steal
      // the focus a closing dialog's caller set deliberately.
      if (
        previousFocus.current instanceof HTMLElement &&
        previousFocus.current !== document.body &&
        previousFocus.current.isConnected
      )
        previousFocus.current.focus({ preventScroll: true });
    };
  }, []);
  // `kin-modal-backdrop`, `kin-modal` and `kin-modal-sheet|page` carry Kinbot's shell (foundations.css, "Modal shell")
  return createPortal(
    <div
      data-kin-trusted=""
      style={backdropStyle}
      className={clsx(
        "bot-modal-backdrop kin-modal-backdrop fixed inset-0 z-50 grid place-items-center bg-[var(--overlay)] p-4",
        backdropClassName,
      )}
      onMouseDown={(e) => e.target === e.currentTarget && (onDismiss ?? onClose)()}
    >
      <div
        ref={panel}
        data-bot-modal
        role="dialog"
        aria-modal="true"
        aria-labelledby={title !== undefined ? titleId : undefined}
        aria-label={title === undefined ? label : undefined}
        tabIndex={-1}
        className={clsx(
          "pop-in kin-modal flex max-h-[calc(var(--screen-h)*0.9)] min-w-0 flex-col overflow-y-auto rounded-2xl border border-line bg-elevated shadow-[var(--shadow-pop)]",
          `kin-modal-${modalShape(className)}`,
          className,
        )}
      >
        {title !== undefined && (
          <div className="bot-modal-header flex min-h-12 shrink-0 items-center gap-2 border-b border-line pr-2 pl-4">
            {onBack && (
              <IconButton onClick={onBack} className="bot-modal-back" aria-label={t("modal.back")}>
                {backIcon ?? <ChevronLeftIcon size={20} />}
              </IconButton>
            )}
            <IconButton className="bot-modal-dismiss" onClick={onClose} aria-label={t("modal.close")}>
              <XIcon size={16} />
            </IconButton>
            <div id={titleId} className="bot-modal-title min-w-0 flex-1 break-words text-[14px] font-semibold">
              {title}
            </div>
            {headerActions}
          </div>
        )}
        {title === undefined && !bare && (
          <div className="bot-mobile-only-header bot-modal-header">
            <IconButton onClick={onClose} className="bot-modal-dismiss" aria-label={t("modal.close")}>
              <XIcon size={16} />
            </IconButton>
            <span className="bot-modal-title">{label === "Dialog" ? "" : label}</span>
          </div>
        )}
        {children}
      </div>
    </div>,
    document.body,
  );
}

export type MenuItem =
  | {
      label: string;
      icon?: ReactNode;
      onSelect?: () => void;
      items?: MenuItem[];
      danger?: boolean;
      detail?: string;
      chevron?: boolean;
      disabled?: boolean;
    }
  | "divider";

export type MenuPoint = { clientX: number; clientY: number; preventDefault: () => void };

/**
 * A row that opens a menu: long-press on touch, right-click on a mouse. A long press swallows the
 * click, so the row does not navigate while its menu opens.
 */
export function HoldButton({
  onMenu,
  onClick,
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement> & { onMenu: (point: MenuPoint) => void; ref?: Ref<HTMLButtonElement> }) {
  // `ref` (a row's entrance)
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const origin = useRef<{ x: number; y: number } | null>(null);
  const held = useRef(false);
  const cancel = () => {
    clearTimeout(timer.current);
  };
  useEffect(() => cancel, []);
  return (
    <button
      {...props}
      onPointerDown={(event) => {
        if (event.pointerType === "mouse" || event.button !== 0) return;
        held.current = false;
        origin.current = { x: event.clientX, y: event.clientY };
        const point = { clientX: event.clientX, clientY: event.clientY, preventDefault() {} };
        timer.current = setTimeout(() => {
          held.current = true;
          onMenu(point);
        }, 500);
      }}
      onPointerMove={(event) => {
        if (origin.current && Math.hypot(event.clientX - origin.current.x, event.clientY - origin.current.y) > 12)
          cancel();
      }}
      onPointerUp={cancel}
      onPointerCancel={cancel}
      onContextMenu={(event) => {
        event.preventDefault();
        cancel();
        if (!held.current) onMenu(event);
      }}
      onClick={(event) => {
        if (held.current) {
          held.current = false;
          event.preventDefault();
          return;
        }
        onClick?.(event);
      }}
    />
  );
}

export function Menu({
  items,
  onClose,
  x: screenX,
  y: screenY,
  flipX: screenFlipX,
}: {
  items: MenuItem[];
  onClose: () => void;
  x: number;
  y: number;
  flipX?: number;
}) {
  // They come from a pointer or a button's rect: the screen's pixels.
  const { x, y } = pagePoint({ x: screenX, y: screenY });
  const flipX = screenFlipX === undefined ? undefined : screenFlipX / pageZoom();
  const ref = useRef<HTMLDivElement>(null);
  const [submenu, setSubmenu] = useState<{ label: string; items: MenuItem[] } | null>(null);
  const [flyout, setFlyout] = useState<{ items: MenuItem[]; x: number; y: number; flipX: number } | null>(null);
  const hover = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(hover.current), []);
  const [placement, setPlacement] = useState({ left: x, top: y });
  useTopLayer(ref); // nothing around the menu covers or clips it
  const shown = submenu?.items ?? items;
  const icons = shown.some((item) => item !== "divider" && item.icon); // none: no empty column for them
  useLayoutEffect(() => {
    const box = ref.current;
    if (!box) return;
    // Measure the layout box before the pop-in transform.
    const place = () =>
      setPlacement({
        // A flyout that doesn't fit on the right opens on its parent menu's left instead.
        left: Math.max(
          8,
          flipX !== undefined && x + box.offsetWidth + 8 > pageWindow().width
            ? flipX - box.offsetWidth
            : Math.min(x, pageWindow().width - box.offsetWidth - 8),
        ),
        top: Math.max(8, Math.min(y, pageWindow().height - box.offsetHeight - 8)),
      });
    place();
    window.addEventListener("resize", place);
    return () => window.removeEventListener("resize", place);
  }, [x, y, flipX, shown]);
  useEffect(() => {
    const close = (e: PointerEvent) => !(e.target instanceof Element && e.target.closest(".app-menu")) && onClose();
    const key = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("pointerdown", close);
    window.addEventListener("keydown", key);
    return () => {
      window.removeEventListener("pointerdown", close);
      window.removeEventListener("keydown", key);
    };
  }, [onClose]);
  const fly = (target: HTMLElement, items?: MenuItem[]) => {
    const rect = target.getBoundingClientRect();
    setFlyout(items ? { items, x: rect.right, y: rect.top - 5, flipX: rect.left } : null);
  };
  return (
    <>
      <div
        ref={ref}
        role="menu"
        className="app-menu pop-in fixed z-[60] w-max max-w-[calc(var(--screen-w)-16px)] min-w-[210px] rounded-xl border border-line bg-elevated p-1 shadow-[var(--shadow-pop)]"
        style={placement}
      >
        {submenu && (
          <button
            role="menuitem"
            onClick={() => setSubmenu(null)}
            className="app-menu-item flex h-8 w-full items-center gap-2.5 rounded-lg px-2.5 text-left text-[13px] text-muted hover:bg-hover"
          >
            <span className="grid w-4 place-items-center opacity-80">
              <ChevronLeftIcon size={14} />
            </span>
            {submenu.label}
          </button>
        )}
        {shown.map((it, i) =>
          it === "divider" ? (
            <div key={i} className="my-1 h-px bg-line" />
          ) : (
            <button
              key={i}
              role="menuitem"
              disabled={it.disabled}
              // A short wait lets the pointer cross other items on its way to the open submenu.
              onPointerEnter={(e) => {
                const target = e.currentTarget;
                if (e.pointerType === "mouse") hover.current = setTimeout(() => fly(target, it.items), 100);
              }}
              onPointerLeave={() => clearTimeout(hover.current)}
              onClick={(e) => {
                if (it.items && "pointerType" in e.nativeEvent && e.nativeEvent.pointerType === "mouse")
                  return fly(e.currentTarget, it.items);
                if (it.items) {
                  clearTimeout(hover.current);
                  setFlyout(null);
                  return setSubmenu({ label: it.label, items: it.items });
                }
                onClose();
                it.onSelect?.();
              }}
              className={clsx(
                "app-menu-item flex h-8 w-full items-center gap-2.5 rounded-lg px-2.5 text-left text-[13px] hover:bg-hover disabled:opacity-40",
                it.danger && "text-danger",
              )}
            >
              {icons && <span className="grid w-4 place-items-center opacity-80">{it.icon}</span>}
              <span className={clsx("min-w-0 truncate", it.detail ? "shrink-0" : "flex-1")}>{it.label}</span>
              {it.detail && <span className="min-w-0 flex-1 truncate text-right text-muted">{it.detail}</span>}
              {(it.items || it.chevron) && <ChevronRightIcon size={14} className="shrink-0 opacity-60" />}
            </button>
          ),
        )}
      </div>
      {flyout && <Menu {...flyout} onClose={onClose} />}
    </>
  );
}

// Kinbot loads with a shimmer, never a spinner (DESIGN.md). Same name and size prop, so every
// Kinbot call site keeps working; it draws a short shimmering bar that fits where the icon was.
export { Spinner } from "./kinbot/Shimmer";
