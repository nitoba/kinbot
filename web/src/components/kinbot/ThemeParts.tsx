// The small drawings a theme is shown with (issue #118): the thumbnail on a card, the live preview of a piece of the app,
// and the strip of colours worked out from two. They are painted from a face's roles through `--tp-*` variables set on the
// element itself, so they never depend on (or disturb) the colours of the page around them.
import { clsx } from "clsx";
import type { CSSProperties } from "react";
import type { RoleId, RoleValues } from "../../../../shared/theme-roles.mts";
import { t } from "../../lib/i18n";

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
    "aria-label": onPick && !holds ? t("themePreview.editNamed", { label }) : undefined,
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
          <i className="kin-preview-live" aria-hidden="true" />{" "}
          {t("themePreview.live", { name, mode: mode === "dark" ? t("words.dark") : t("words.light") })}
        </span>
        {onPick && <span className="max-md:hidden">{t("themePreview.click")}</span>}
      </div>
      <div className="kin-preview-frame" {...part("app", t("themeRole.app"), true)}>
        <div className="kin-preview-side" {...part("sidebar", t("themeRole.sidebar"), true)}>
          {[t("words.home"), t("words.needsYou"), t("words.allChats"), t("words.routines")].map((label) => (
            <span key={label} className="kin-preview-nav" data-on={label === t("words.allChats") || undefined}>
              {label}
            </span>
          ))}
        </div>
        <div className="kin-preview-chat" {...part("canvas", t("themeRole.canvas"), true)}>
          <span className="kin-preview-user" {...part("messageSurface", t("themeRole.messageSurface"))}>
            {t("themePreview.question")}
          </span>
          <span className="kin-preview-name" {...part("accent", t("themeRole.accent"))}>
            {t("themePreview.sender")}
          </span>
          <span className="kin-preview-tool">
            <i /> {t("themePreview.readFiles")} <code>error.log</code>
          </span>
          <span className="kin-preview-tool">
            <i /> {t("themePreview.ranCommand")} <code>git log -3</code>
          </span>
          <span className="kin-preview-text" {...part("text", t("themeRole.text"))}>
            {t("themePreview.found")}
          </span>
          <span className="kin-preview-muted" {...part("textMuted", t("themeRole.textMuted"))}>
            {t("themePreview.captions")}
          </span>
          <div className="kin-preview-card" {...part("warningSurface", t("themeRole.warningSurface"), true)}>
            <b>{t("themePreview.wants")}</b>
            <span className="kin-preview-actions">
              <span className="kin-preview-btn" {...part("messageAction", t("themeRole.messageAction"))}>
                {t("themePreview.approve")}
              </span>
              <span className="kin-preview-decline">{t("themePreview.decline")}</span>
            </span>
          </div>
          <span className="kin-preview-field" {...part("surface", t("themeRole.surface"))}>
            {t("themePreview.reply")}
          </span>
        </div>
      </div>
    </div>
  );
}
