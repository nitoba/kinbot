// The routine's one notification switch, "Notify me with the result". It is the routine's `finished` alert: on, a run
// that ends with something to say sends a push carrying the result; a run that ends with `(pass)` (nothing to act on) never
// does. A failure and a run that waits for you are not this switch's business: a failure speaks by default, and a wait is
// the bot asking for you, which the Notifications page governs.
import { t } from "../i18n.ts";

/** What the switch's row says. `notifications`: the bot's own Notifications switch; off, nothing the routine does can reach the phone. */
export function routineNotifyCopy(notifications: boolean, botName: string): { label: string; hint: string } {
  return {
    label: t("routines.notify.label"),
    hint: notifications ? t("routines.notify.hint") : t("routines.notify.off", { bot: botName }),
  };
}
