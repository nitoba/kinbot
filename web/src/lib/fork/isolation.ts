// fork: the "Isolate bots from Kinbot's secrets" setting (Settings → Permissions): the gateway's state for it and the
// sentence that says what the state means. The calls are in `isolationApi.ts`; the switch is `server/fork-isolation-control.mts`.

/** What `GET /api/isolation` answers. `active` is whether T3 launches the wrapper now, `null` when T3 didn't answer. */
export type IsolationStatus = {
  supported: boolean;
  reason?: string;
  enabled: boolean;
  active: boolean | null;
  wrappers: string[];
  error: string | null;
  /** A Kinbot password is set: the switch needs one, since while it's on Kinbot asks for it on this computer too. */
  passwordSet?: boolean;
};

/** The switch can't be turned on without a password; one already on can always be turned off. */
export const needsPassword = (status: IsolationStatus | null) =>
  !!status && status.supported && !status.enabled && status.passwordSet === false;

export type IsolationNote = { tone: "ok" | "warn" | "error" | "info"; text: string };

/** The line under the switch. `loadError` is why the state couldn't be read at all. */
export function isolationNote(status: IsolationStatus | null, loadError: string | null): IsolationNote {
  if (loadError) return { tone: "error", text: `Couldn't read the state of this setting: ${loadError}` };
  if (!status) return { tone: "info", text: "Checking this machine…" };
  if (!status.supported) return { tone: "info", text: `Not available here. ${status.reason ?? ""}`.trim() };
  if (status.error) return { tone: "error", text: `Not applied: ${status.error}` };
  if (needsPassword(status))
    return {
      tone: "warn",
      text: "Needs a Kinbot password first. Set one in Settings → Remote access → Password: while bots are isolated, Kinbot asks for it on this computer too.",
    };
  if (!status.enabled)
    return { tone: "info", text: "Off. Bots run Claude Code as you, with access to Kinbot's files." };
  if (status.active === null)
    return { tone: "warn", text: "On. T3 Code isn't answering, so Kinbot can't confirm it is using the sandbox." };
  if (!status.active)
    return { tone: "warn", text: "On, but T3 Code isn't launching the sandbox. Turn it off and on again to apply it." };
  return {
    tone: "ok",
    text: "On. Claude Code sessions that start now run in the sandbox; a session already running keeps going without it, so restart running bot threads (also after updating Kinbot). Kinbot asks for your password on this computer too. A bot that ran before could have copied your Kinbot password, the vault key and Kinbot's tokens: replace the keys below, and change your Kinbot password (Kinbot can't tell if it was copied).",
  };
}
