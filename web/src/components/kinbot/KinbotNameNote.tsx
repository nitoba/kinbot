// What the owner reads when the name they type for a bot is Kinbot's own: it is allowed, and this is how it will show (#197).
import { passesForKinbot } from "../../../../shared/bot-name.mts";
import { t } from "../../lib/i18n";

/** The explanation, or "" for any other name. */
export const kinbotNameNote = (name: string) =>
  passesForKinbot(name) ? t("newbot.nameKinbot", { name: name.trim() }) : "";

export function KinbotNameNote({ name }: { name: string }) {
  const note = kinbotNameNote(name);
  return (
    note && (
      <p role="status" className="kin-swap mt-1.5 text-[12px] leading-snug [overflow-wrap:anywhere] text-muted">
        {note}
      </p>
    )
  );
}
