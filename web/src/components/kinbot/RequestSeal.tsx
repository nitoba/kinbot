// "Kinbot request": the seal on an approval, a secret and a sign-in. Kinbot draws these cards itself and a bot's own
// words never reach inside them, so the seal tells the person this is the app asking, not the bot.
import { clsx } from "clsx";
import { ShieldCheckIcon } from "../../icons";
import { t } from "../../lib/i18n";
import "./rich.css";

export function RequestSeal({ className }: { className?: string }) {
  return (
    <span data-kin-seal="" title={t("seal.hint")} className={clsx("rich-seal", className)}>
      <ShieldCheckIcon size={14} aria-hidden="true" />
      {t("seal.label")}
    </span>
  );
}
