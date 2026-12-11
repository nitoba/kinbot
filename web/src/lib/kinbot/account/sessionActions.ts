// What the page does about the session itself: sign out, and pick the app's streams up again after signing back in over it.
import { api, signOutTarget } from "../../api";
import { t } from "../../i18n.ts";
import { allT3Clients } from "../../t3";
import { forgetDeviceCopy, refreshBots, tellSignedOut, toast } from "../../../store";
import { resumeGatewayEvents } from "../../../store/events";
import { clearEnded, loadDetails, refreshAccountState, useAccount } from "./accountStore";

/**
 * Signs out of this device and goes where signing out goes (the sign-in, or Cloudflare's own page behind Access). What this
 * device kept is readable without a password, so it is forgotten first. The gateway keeps the device known, so the next
 * visit to the door only asks for the password.
 */
export async function signOutOfKinbot(): Promise<void> {
  const target = await signOutTarget().catch(() => "/");
  await forgetDeviceCopy();
  // A gateway that says nobody is signed in already has what was asked; any other failure is the person's to see.
  try {
    await api.logout();
  } catch (cause) {
    if ((cause as { status?: number }).status !== 401) throw cause;
  }
  tellSignedOut();
  window.location.href = target;
}

/** The same, for a button: it says so when signing out didn't work, and the button gets to try again. */
export async function signOutOrSay(): Promise<boolean> {
  try {
    await signOutOfKinbot();
    return true;
  } catch {
    toast(t("settings.general.signOutFailed"));
    return false;
  }
}

/** Signed back in: the sign-in over the app goes, and the app picks up where it was. */
export function resumeSession(): void {
  clearEnded();
  reconnectApp();
}

/** Signed back in over the running app: its streams were closed by the gateway, so open them again and read what changed. */
export function reconnectApp(): void {
  resumeGatewayEvents();
  for (const client of allT3Clients()) client.checkAlive();
  void refreshBots();
  void refreshAccountState().then((state) => {
    if (state?.person && useAccount.getState().details) void loadDetails().catch(() => {});
  });
}
