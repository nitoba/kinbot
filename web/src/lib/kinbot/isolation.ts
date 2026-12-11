// The "Isolate bots from Kinbot's secrets" setting (Settings → Permissions): the gateway's state for it and the
// sentence that says what the state means. The calls are in `isolationApi.ts`; the switch is `server/isolation-control.mts`.

import { t } from "../i18n.ts";

/** What `GET /api/isolation` answers. `active` is whether T3 launches the wrapper now, `null` when T3 didn't answer. */
export type IsolationStatus = {
  supported: boolean;
  reason?: string;
  enabled: boolean;
  active: boolean | null;
  wrappers: string[];
  error: string | null;
  /** (#161) The command that fixes `error`, when there is one. */
  fix?: string | null;
  /** A Kinbot password is set: the switch needs one, since while it's on Kinbot asks for it on this computer too. */
  passwordSet?: boolean;
};

/** The switch can't be turned on without a password; one already on can always be turned off. */
export const needsPassword = (status: IsolationStatus | null) =>
  !!status && status.supported && !status.enabled && status.passwordSet === false;

export type IsolationNote = { tone: "ok" | "warn" | "error" | "info"; text: string };

/** The line under the switch. `loadError` is why the state couldn't be read at all. */
export function isolationNote(status: IsolationStatus | null, loadError: string | null): IsolationNote {
  if (loadError) return { tone: "error", text: t("isolation.readFailed", { reason: loadError }) };
  if (!status) return { tone: "info", text: t("isolation.checking") };
  if (!status.supported)
    return { tone: "info", text: t("isolation.unavailable", { reason: status.reason ?? "" }).trim() };
  if (status.error) return { tone: "error", text: t("isolation.notApplied", { reason: status.error }) };
  if (needsPassword(status))
    return {
      tone: "warn",
      text: t("isolation.needsPassword"),
    };
  if (!status.enabled) return { tone: "info", text: t("isolation.off") };
  if (status.active === null) return { tone: "warn", text: t("isolation.noAnswer") };
  if (!status.active) return { tone: "warn", text: t("isolation.notLaunching") };
  return {
    tone: "ok",
    text: t("isolation.on"),
  };
}
