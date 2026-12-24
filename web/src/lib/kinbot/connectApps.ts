// What an app card says (delivery 8, frame "07 · Modal · Connect apps"): who it is signed in as when it is connected,
// that its sign-in has run out when it has, and the one button that goes with each. The status is Executor's; nothing
// is asked of it beyond what the apps list already carries.
import { inPersonMode } from "./people/mode.ts";
import { t } from "../i18n.ts";
import type { ExecutorApp } from "../executor";

export type AppTone = "connected" | "reconnect" | "idle";

const accounts = (app: ExecutorApp) => app.requirements.flatMap((requirement) => requirement.accounts);

/** Connected, an account that needs signing in again, or neither. */
export function appTone(app: ExecutorApp): AppTone {
  // One that asks for no sign-in works as soon as it is there.
  if (app.status === "connected" || (app.status === "ready" && !app.requirements.length)) return "connected";
  return accounts(app).some((account) => account.signIn === "reconnect") ? "reconnect" : "idle";
}

/** The card's second line: the accounts it is connected as, or what is wrong, or what the app is for. */
export function appLine(app: ExecutorApp, fallback: string): string {
  const tone = appTone(app);
  if (tone === "connected") {
    const names = [
      ...new Set(
        accounts(app)
          .filter((account) => account.linked)
          .map((account) => account.name),
      ),
    ];
    return names.length > 0 ? names.join(", ") : t("connectors.status.connected");
  }
  if (tone === "reconnect") return t("connectors.app.signInExpired");
  return fallback;
}

/** The card's button: Manage for a connected app, Reconnect when its sign-in ran out, else Connect. */
export function appAction(app: ExecutorApp): "Manage" | "Reconnect" | "Connect" {
  const tone = appTone(app);
  // i18n-ok (names of the actions; the dialog looks their words up)
  return tone === "connected" ? "Manage" : tone === "reconnect" ? "Reconnect" : "Connect";
}

/** Where sign-ins are kept, as the footer says it. */
export function loginsNote(backend: "cloud" | "self-hosted"): string {
  // For somebody invited, "this computer" is not where Kinbot is.
  if (backend === "self-hosted" && inPersonMode()) return t("roleConnectors.loginsThere");
  return t(backend === "self-hosted" ? "apps.loginsHere" : "apps.loginsExecutor");
}

/** The colour of an app a person knows by it (Gmail's red, Calendar's blue), for its tile and its card's glow; the rest have none. */
const TINTS: [RegExp, string][] = [
  [/gmail|\bmail\b/i, "#ff4d4d"],
  [/calendar|agenda/i, "#2e8cff"],
  [/drive|sheets/i, "#1fb86a"],
  [/docs|outlook|teams|linear|trello|jira/i, "#5b8cff"],
  [/slack|figma|canva/i, "#c25be0"],
  [/discord/i, "#7c83fd"],
];
export const appTint = (name: string): string | undefined => TINTS.find(([pattern]) => pattern.test(name))?.[1];

/** What an app lets the bots do, in one plain line: what the catalog says, or Kinbot's own words for the apps people know. */
const DOES: [RegExp, Parameters<typeof t>[0]][] = [
  [/gmail|\bmail\b|outlook/i, "apps.does.mail"],
  [/calendar|agenda/i, "apps.does.calendar"],
  [/github|gitlab/i, "apps.does.code"],
  [/notion|docs|confluence/i, "apps.does.notes"],
  [/slack|teams|discord/i, "apps.does.chat"],
  [/drive|dropbox|onedrive/i, "apps.does.files"],
  [/linear|jira|trello|asana|todoist|clickup/i, "apps.does.tasks"],
];
export function appDoes(name: string, described?: string): string | undefined {
  if (described?.trim()) return described;
  const key = DOES.find(([pattern]) => pattern.test(name))?.[1];
  return key ? t(key) : undefined;
}

/** The popular tools in the add dialog: the site a brand's logo comes from, and the colour its card glows in. The tools
 * that are Kinbot's own kind of thing (a folder, a memory, a page fetched) keep a glyph, tinted by what they do. */
export const PRESET_LOOK: Record<string, { domain?: string; tint?: string }> = {
  github: { domain: "github.com" },
  slack: { domain: "slack.com", tint: "#c25be0" },
  linear: { domain: "linear.app", tint: "#5b8cff" },
  "brave-search": { domain: "brave.com", tint: "#fb542b" },
  context7: { domain: "context7.com", tint: "#1fb86a" },
  playwright: { domain: "playwright.dev", tint: "#2ead33" },
  filesystem: { tint: "#f5a524" },
  memory: { tint: "#a78bfa" },
  fetch: { tint: "#38bdf8" },
};
