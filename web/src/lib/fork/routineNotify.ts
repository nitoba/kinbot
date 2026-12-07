// fork: the routine's one notification switch, "Notify me with the result". It is the routine's `finished` alert: on, a run
// that ends with something to say sends a push carrying the result; a run that ends with `(pass)` (nothing to act on) never
// does. A failure and a run that waits for you are not this switch's business: a failure speaks by default, and a wait is
// the bot asking for you, which the Notifications page governs.
export const ROUTINE_NOTIFY_LABEL = "Notify me with the result";

/** What the switch's row says. `notifications`: the bot's own Notifications switch; off, nothing the routine does can reach the phone. */
export function routineNotifyCopy(notifications: boolean, botName: string): { label: string; hint: string } {
  return {
    label: ROUTINE_NOTIFY_LABEL,
    hint: notifications
      ? "Push to your phone · skip runs with nothing to act on"
      : `Notifications are off for ${botName}`,
  };
}
