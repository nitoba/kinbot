// What Kinbot says and how he looks while someone makes their access, by where the cursor is: the guide's first step and the
// dialog for an install from before accounts say the same. He looks away while a password is typed, and winks at a peek.
import { t } from "../../i18n.ts";
import type { CrewPose } from "../crewReactions";

export type AccessFocus = "name" | "email" | "password" | "repeat" | null;

export const pose = (host: CrewPose["host"], title: string, sub?: string): CrewPose => ({
  host,
  bots: ["idle", "idle", "idle", "idle", "idle"],
  bubble: sub ? { title, sub } : { title },
});

/** The pose for a field, or null where the page has its own words (the name, or no field at all). */
export function accessPose(focus: AccessFocus, { peeking, name }: { peeking: boolean; name: string }): CrewPose | null {
  if (focus === "password" || focus === "repeat")
    return peeking
      ? pose("wink", t("account.setup.peek.title"), t("account.setup.peek.sub"))
      : pose(
          "sleeping",
          t("account.setup.password.title"),
          focus === "repeat" ? t("account.setup.repeat.sub") : t("account.setup.password.sub"),
        );
  if (focus === "email")
    return pose(
      "curious",
      name ? t("account.setup.hello", { name }) : t("account.setup.email.title"),
      t("account.setup.email.sub"),
    );
  return null;
}
