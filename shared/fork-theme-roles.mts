// fork: the colour roles of a Kinbot theme and how they map to T3 Code's theme format (issue #118).
// A role is a name for a job a colour does ("Cards", "Muted text"); `vars` are the CSS custom properties it sets, and `t3` is
// the key T3 Code's theme files use for it. T3 has 59 colour keys; Kinbot uses 26 of them and three of its own (`success*`).
// The other T3 keys are kept as they are, so a theme that goes through Kinbot comes back out of it whole.

export const ROLE_GROUPS = ["Backgrounds", "Text", "Lines", "Actions", "Messages", "States"] as const;
export type RoleGroup = (typeof ROLE_GROUPS)[number];

export type Role = { id: string; t3: string; vars: readonly string[]; group: RoleGroup; label: string; hint: string };

const role = <const I extends string>(
  id: I,
  t3: string,
  vars: string[],
  group: RoleGroup,
  label: string,
  hint: string,
) => ({ id, t3, vars, group, label, hint }) satisfies Role;

export const ROLES = [
  role("canvas", "canvas", ["--bg-chat", "--bg-details"], "Backgrounds", "Background", "Behind everything"),
  role("app", "chrome", ["--bg-app"], "Backgrounds", "Frame", "The edge around the app"),
  role("sidebar", "sidebar", ["--bg-sidebar"], "Backgrounds", "Sidebar", "The left column"),
  role(
    "surface",
    "surface",
    ["--bg-card", "--fill-1", "--bubble-bot"],
    "Backgrounds",
    "Cards",
    "Messages, cards, menus",
  ),
  role(
    "surfaceRaised",
    "surfaceOverlay",
    ["--bg-elevated", "--surface-raised"],
    "Backgrounds",
    "Popups",
    "Dialogs and menus",
  ),
  role(
    "surfaceInset",
    "surfaceRaised",
    ["--bg-card-inner", "--fill-2", "--fill-tile"],
    "Backgrounds",
    "Inset",
    "Fields inside cards",
  ),
  role("hover", "sidebarRowHover", ["--bg-hover"], "Backgrounds", "Hover", "A row under the pointer"),
  role("active", "sidebarRowActive", ["--bg-active"], "Backgrounds", "Pressed", "A row being pressed or open"),
  role("text", "text", ["--fg"], "Text", "Text", "Main reading text"),
  role("textMuted", "textMuted", ["--fg-muted"], "Text", "Muted text", "Times, hints, captions"),
  role("textSubtle", "secondaryLabel", ["--text-subtle"], "Text", "Quiet text", "Small labels"),
  role("placeholder", "placeholder", ["--fg-faint", "--text-placeholder"], "Text", "Placeholder", "Empty fields"),
  role("border", "border", ["--border"], "Lines", "Lines", "Dividers and card edges"),
  role("input", "input", ["--border-strong"], "Lines", "Field edges", "Inputs and buttons"),
  role("accent", "accent", ["--accent"], "Actions", "Accent", "Links and selected things"),
  role("messageAction", "messageAction", ["--pill"], "Actions", "Buttons", "Filled buttons"),
  role(
    "messageActionForeground",
    "messageActionForeground",
    ["--pill-fg"],
    "Actions",
    "Text on accent",
    "Words on buttons",
  ),
  role("focus", "focus", ["--focus"], "Actions", "Focus ring", "Keyboard focus"),
  role("messageSurface", "messageSurface", ["--bubble-user"], "Messages", "Your messages", "Your bubble"),
  role(
    "messageForeground",
    "messageForeground",
    ["--bubble-user-fg"],
    "Messages",
    "Text in your messages",
    "Words in your bubble",
  ),
  role("warning", "warning", ["--warn"], "States", "Needs you", "Amber marks"),
  role("warningForeground", "warningForeground", ["--warn-text"], "States", "Needs-you text", "Words in amber"),
  role("warningSurface", "warningSurface", ["--warn-bg"], "States", "Needs-you tint", "Amber notices"),
  role("error", "error", ["--danger"], "States", "Failed", "Red marks"),
  role("errorForeground", "errorForeground", ["--danger-text"], "States", "Failed text", "Words in red"),
  role("errorSurface", "errorSurface", ["--danger-bg"], "States", "Failed tint", "Red notices"),
  role("success", "success", ["--success"], "States", "Done", "Green marks"),
  role("successForeground", "successForeground", ["--success-text"], "States", "Done text", "Words in green"),
  role("successSurface", "successSurface", ["--success-bg"], "States", "Done tint", "Green notices"),
] as const satisfies readonly Role[];

export type RoleId = (typeof ROLES)[number]["id"];
export type RoleValues = Record<RoleId, string>;
export type RoleOverrides = Partial<Record<RoleId, string>>;

export const ROLE_IDS = ROLES.map((r) => r.id) as RoleId[];
export const roleOf = (id: string): Role | undefined => ROLES.find((r) => r.id === id);

/** Every colour key T3 Code's theme files define. */
export const T3_KEYS: readonly string[] = [
  "canvas",
  "chrome",
  "toolbar",
  "toolbarForeground",
  "toolbarBorder",
  "toolbarControl",
  "toolbarControlForeground",
  "toolbarControlHover",
  "surface",
  "surfaceRaised",
  "surfaceOverlay",
  "text",
  "textMuted",
  "border",
  "input",
  "focus",
  "accent",
  "accentForeground",
  "secondary",
  "secondaryForeground",
  "muted",
  "mutedForeground",
  "placeholder",
  "secondaryLabel",
  "iconMuted",
  "error",
  "errorForeground",
  "errorSurface",
  "warning",
  "warningForeground",
  "warningSurface",
  "update",
  "updateForeground",
  "updateSurface",
  "accentSurface",
  "accentSurfaceForeground",
  "messageSurface",
  "messageForeground",
  "messageAction",
  "messageActionForeground",
  "messageActionHover",
  "codeBackground",
  "codeForeground",
  "searchMatchBackground",
  "searchMatchForeground",
  "searchMatchActiveBackground",
  "searchMatchActiveForeground",
  "sidebar",
  "sidebarForeground",
  "sidebarMutedForeground",
  "sidebarControlSurface",
  "sidebarRowHover",
  "sidebarRowActive",
  "sidebarRowSelected",
  "sidebarBorder",
  "terminalBackground",
  "terminalForeground",
  "terminalCursor",
  "terminalSelection",
  "terminalScrollbar",
  "terminalScrollbarHover",
];

/** Keys Kinbot adds, which T3 Code reads as extra colour names and keeps. */
export const KINBOT_ONLY_KEYS = ["success", "successForeground", "successSurface"] as const;

/** The closed list of colour keys a theme file may carry. Anything else is dropped and reported. */
export const KNOWN_KEYS: ReadonlySet<string> = new Set([...T3_KEYS, ...KINBOT_ONLY_KEYS]);

const BY_T3 = new Map<string, RoleId>(ROLES.map((r) => [r.t3, r.id]));
/** The role a file key sets, if Kinbot uses that key. Keys it does not use are kept as extras. */
export const roleForKey = (key: string): RoleId | undefined => BY_T3.get(key);
