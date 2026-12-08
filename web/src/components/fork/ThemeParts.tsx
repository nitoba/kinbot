// fork: the small drawings a theme is shown with (issue #118): the thumbnail on a card, the live preview of a piece of the app,
// and the strip of colours worked out from two. They are painted from a face's roles through `--tp-*` variables set on the
// element itself, so they never depend on (or disturb) the colours of the page around them.
import { clsx } from "clsx";
import type { CSSProperties } from "react";
import type { RoleId, RoleValues } from "../../../../shared/fork-theme-roles.mts";

/** The roles of a face as the variables the drawings read. */
export function faceStyle(r: RoleValues): CSSProperties {
  return {
    "--tp-app": r.app,
    "--tp-canvas": r.canvas,
    "--tp-sidebar": r.sidebar,
    "--tp-surface": r.surface,
    "--tp-inset": r.surfaceInset,
    "--tp-raised": r.surfaceRaised,
    "--tp-hover": r.hover,
    "--tp-active": r.active,
    "--tp-text": r.text,
    "--tp-muted": r.textMuted,
    "--tp-subtle": r.textSubtle,
    "--tp-placeholder": r.placeholder,
    "--tp-border": r.border,
    "--tp-input": r.input,
    "--tp-accent": r.accent,
    "--tp-action": r.messageAction,
    "--tp-action-fg": r.messageActionForeground,
    "--tp-msg": r.messageSurface,
    "--tp-msg-fg": r.messageForeground,
    "--tp-warn": r.warning,
    "--tp-warn-fg": r.warningForeground,
    "--tp-warn-bg": r.warningSurface,
    "--tp-danger": r.error,
    "--tp-success": r.success,
  } as CSSProperties;
}

/** A little window in a theme's colours: a rail with the accent, the canvas with two lines and a card with a button. */
export function ThemeThumb({
  roles,
  assemble,
  className,
}: {
  roles: RoleValues;
  assemble?: boolean;
  className?: string;
}) {
  return (
    <span
      className={clsx("kin-thumb", className)}
      style={faceStyle(roles)}
      data-assemble={assemble || undefined}
      aria-hidden="true"
    >
      <span className="kin-thumb-rail">
        <i className="kin-thumb-dot" data-tone="accent" />
        <i className="kin-thumb-dot" data-tone="text" />
        <i className="kin-thumb-dot" data-tone="dim" />
      </span>
      <span className="kin-thumb-main">
        <i className="kin-thumb-chip" />
        <i className="kin-thumb-line" data-tone="text" />
        <i className="kin-thumb-line" data-tone="muted" />
        <span className="kin-thumb-card">
          <i className="kin-thumb-bar" />
        </span>
      </span>
    </span>
  );
}

/** The ten colours "worked out for you", in the order the eye reads them. Each ripples when its own colour changes. */
export const SWATCH_ROLES: readonly RoleId[] = [
  "app",
  "sidebar",
  "surface",
  "surfaceInset",
  "surfaceRaised",
  "border",
  "textMuted",
  "text",
  "accent",
  "messageSurface",
];

export function Swatches({ roles }: { roles: RoleValues }) {
  return (
    <div className="kin-swatches" aria-hidden="true">
      {SWATCH_ROLES.map((role, index) => (
        <span
          key={`${role}-${roles[role]}`}
          className="kin-swatch"
          style={{ background: roles[role], ["--i" as string]: index }}
        />
      ))}
    </div>
  );
}

type Pick = (role: RoleId) => void;

/** A piece of the app in the theme's colours. A part is a button that jumps to the colour it is made of. */
export function ThemePreview({
  roles,
  name,
  mode,
  onPick,
}: {
  roles: RoleValues;
  name: string;
  mode: "dark" | "light";
  onPick?: Pick;
}) {
  // A leaf part is a button. A part that holds others (the sidebar, the canvas) only answers a click on itself, so buttons never nest.
  const part = (role: RoleId, label: string, holds = false) => ({
    "data-part": role,
    role: onPick && !holds ? ("button" as const) : undefined,
    tabIndex: onPick && !holds ? 0 : undefined,
    "aria-label": onPick && !holds ? `Edit ${label}` : undefined,
    onClick: onPick
      ? (event: React.MouseEvent) => {
          if (!holds || event.target === event.currentTarget) onPick(role);
        }
      : undefined,
    onKeyDown:
      onPick && !holds
        ? (event: React.KeyboardEvent) => {
            if (event.key === "Enter" || event.key === " ") {
              event.preventDefault();
              onPick(role);
            }
          }
        : undefined,
  });
  return (
    <div className="kin-preview" style={faceStyle(roles)}>
      <div className="kin-preview-note">
        <span>
          <i className="kin-preview-live" aria-hidden="true" /> Live preview · {name} ·{" "}
          {mode === "dark" ? "Dark" : "Light"}
        </span>
        {onPick && <span className="max-md:hidden">Click a part to jump to its colour</span>}
      </div>
      <div className="kin-preview-frame" {...part("app", "Frame", true)}>
        <div className="kin-preview-side" {...part("sidebar", "Sidebar", true)}>
          {["Home", "Needs you", "All chats", "Routines"].map((label) => (
            <span key={label} className="kin-preview-nav" data-on={label === "All chats" || undefined}>
              {label}
            </span>
          ))}
        </div>
        <div className="kin-preview-chat" {...part("canvas", "Background", true)}>
          <span className="kin-preview-user" {...part("messageSurface", "Your messages")}>
            Can we roll back yesterday&rsquo;s deploy?
          </span>
          <span className="kin-preview-name" {...part("accent", "Accent")}>
            Atlas · 10:43
          </span>
          <span className="kin-preview-tool">
            <i /> Read 6 files <code>error.log</code>
          </span>
          <span className="kin-preview-tool">
            <i /> Ran a command <code>git log -3</code>
          </span>
          <span className="kin-preview-text" {...part("text", "Text")}>
            Found it: the pool dropped from 20 to 5.
          </span>
          <span className="kin-preview-muted" {...part("textMuted", "Muted text")}>
            Times, hints and captions look like this.
          </span>
          <div className="kin-preview-card" {...part("warningSurface", "Needs-you tint", true)}>
            <b>Atlas wants to run a command</b>
            <span className="kin-preview-actions">
              <span className="kin-preview-btn" {...part("messageAction", "Buttons")}>
                Approve and run
              </span>
              <span className="kin-preview-decline">Decline</span>
            </span>
          </div>
          <span className="kin-preview-field" {...part("surface", "Cards")}>
            Reply to Atlas…
          </span>
        </div>
      </div>
    </div>
  );
}
