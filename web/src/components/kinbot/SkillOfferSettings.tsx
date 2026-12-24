// (section 51) The offers in a bot's Skills window: whether it may offer at all, what waits, and every "not now", to change one's
// mind about. Off, it says how to ask for a skill anyway.
import { useEffect, useState } from "react";
import { BellOffIcon, SparklesIcon } from "../../icons";
import { t } from "../../lib/i18n";
import {
  isOpen,
  loadSkillOffers,
  offerError,
  reopenOffer,
  setOffers,
  useSkillOffers,
} from "../../lib/kinbot/skillOffers";
import { toast } from "../../store";
import { Pill, Switch } from "../ui";
import { Tile } from "./finish";
import { SkillOfferCard } from "./SkillOfferCard";

export function SkillOfferSettings({ slug, botName }: { slug: string; botName: string }) {
  const { offers, off, loaded } = useSkillOffers();
  const [busy, setBusy] = useState(false);
  useEffect(() => void loadSkillOffers(), []);
  if (!loaded) return null;
  const on = !off.includes(slug);
  const mine = offers.filter((one) => one.bot.slug === slug && !one.instructions);
  const waiting = mine.filter(isOpen);
  const declined = mine.filter((one) => one.state === "declined");
  const change = (next: boolean) => {
    setBusy(true);
    setOffers(slug, next)
      .catch(() => toast(t("offer.set.failed")))
      .finally(() => setBusy(false));
  };
  return (
    <section className="kin-learn-set" aria-label={t("offer.set.title")}>
      <div className="kin-learn-set-row" data-off={on ? undefined : ""}>
        <Tile>{on ? <SparklesIcon size={18} /> : <BellOffIcon size={18} />}</Tile>
        <div>
          <strong>{on ? t("offer.set.title") : t("offer.set.offTitle", { bot: botName })}</strong>
          <span>{on ? t("offer.set.text", { bot: botName }) : t("offer.set.offText")}</span>
        </div>
        {on ? (
          <Switch checked busy={busy} onChange={change} label={t("offer.set.title")} />
        ) : (
          <Pill variant="soft" loading={busy} onClick={() => change(true)}>
            {t("offer.set.on")}
          </Pill>
        )}
      </div>
      {waiting.length > 0 && (
        <>
          <h4 className="kin-skill-eyebrow">{t("offer.set.waiting")}</h4>
          {waiting.map((offer) => (
            <SkillOfferCard key={offer.id} offer={offer} />
          ))}
        </>
      )}
      {declined.length > 0 && (
        <details className="kin-disclosure kin-learn-said">
          <summary>
            {t("offer.set.said")} <span className="tabular">{declined.length}</span>
          </summary>
          <ul>
            {declined.map((offer) => (
              <li key={offer.id}>
                <span>{offer.text.title}</span>
                <Pill
                  variant="soft"
                  onClick={() => void reopenOffer(offer).catch((cause: unknown) => toast(offerError(cause)))}
                >
                  {t("offer.changedMind")}
                </Pill>
              </li>
            ))}
          </ul>
        </details>
      )}
    </section>
  );
}
