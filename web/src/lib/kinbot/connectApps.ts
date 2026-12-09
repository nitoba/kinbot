// What an app card says (delivery 8, frame "07 · Modal · Connect apps"): who it is signed in as when it is connected,
// that its sign-in has run out when it has, and the one button that goes with each. The status is Executor's; nothing
// is asked of it beyond what the apps list already carries.
import { t } from "../i18n.ts";
import type { ExecutorApp } from "../executor";

export type AppTone = "connected" | "reconnect" | "idle";

const accounts = (app: ExecutorApp) => app.requirements.flatMap((requirement) => requirement.accounts);

/** Connected, an account that needs signing in again, or neither. */
export function appTone(app: ExecutorApp): AppTone {
  if (app.status === "connected") return "connected";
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
  return tone === "connected" ? "Manage" : tone === "reconnect" ? "Reconnect" : "Connect";
}

/** Where sign-ins are kept, as the footer says it. */
export function loginsNote(backend: "cloud" | "self-hosted"): string {
  return backend === "self-hosted" ? "Sign-ins stay on this machine" : "Sign-ins are kept by Executor";
}
