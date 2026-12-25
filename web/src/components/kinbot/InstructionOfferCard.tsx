// (section 51) A change a bot wants to make to its own instructions, when other people talk with it: every line that goes and comes, where
// part of it may have come from, who may hear it, and the owner's yes. It is an offer like the ones to learn (SkillOfferCard.tsx), with
// the change's own lines (ChangeCard.tsx). Said yes to, it is the bot's own change, with Undo.
import type { SkillOffer } from "../../../../shared/skill-offers.mts";
import { CheckIcon, GlobeIcon, LockIcon, PenLineIcon } from "../../icons";
import { t } from "../../lib/i18n";
import { acceptInstructions, declineOffer, outsideList, useSkillOffers } from "../../lib/kinbot/skillOffers";
import { useApp } from "../../store";
import { DiffLines } from "./ChangeCard";
import { richButton } from "./richButton";
import { IconTile, RichBody, RichCard, RichFooter, RichHeader } from "./RichCard";
import { ShimmerText } from "./Shimmer";
import { useAnswer } from "./useAnswer";

export function InstructionOffer({ offer }: { offer: SkillOffer }) {
  const color = useApp((state) => state.bots[offer.bot.slug]?.color);
  const heard = useSkillOffers((state) => state.heard.includes(offer.bot.slug));
  const { busy, error, run } = useAnswer();
  const bot = offer.bot.name;
  const outside = offer.outside.length > 0;
  return (
    <RichCard
      tone={outside ? "warn" : "bot"}
      color={color}
      waiting={outside}
      className="kin-learn"
      data-kin-trusted=""
      data-offer={offer.id}
      data-may-be-heard={heard ? "" : undefined}
      aria-label={t("offer.instructions.label", { bot })}
    >
      <RichHeader
        tile={
          <IconTile size={44} className="kin-learn-tile">
            <PenLineIcon size={22} />
          </IconTile>
        }
        title={t("offer.instructions.title")}
        subtitle={t("offer.instructions.text", { bot })}
      />
      <RichBody>
        <div className="kin-learn-what" data-untrusted="">
          <h4>{offer.text.title}</h4>
          {offer.text.when && <p className="kin-learn-means">{offer.text.when}</p>}
        </div>
        {outside && (
          <p className="kin-learn-from">
            <GlobeIcon size={15} aria-hidden="true" />
            {outsideList(offer)}
          </p>
        )}
        {error && (
          <p role="alert" className="kin-learn-error">
            {error}
          </p>
        )}
      </RichBody>
      {/* All of it, whatever its length: the yes is to these lines. */}
      <div
        className="chg-diff kin-learn-lines scroll-thin"
        tabIndex={0}
        aria-label={t("chg.whatChanged")}
        data-untrusted=""
      >
        <DiffLines diff={offer.instructions?.diff ?? []} />
      </div>
      <RichFooter
        hint={
          <>
            <LockIcon size={13} aria-hidden="true" />
            {heard ? t("offer.heard", { bots: bot }) : t("offer.safe")}
          </>
        }
      >
        <button
          type="button"
          className={richButton("primary")}
          disabled={busy !== null}
          aria-busy={busy === "yes" || undefined}
          onClick={() => run("yes", () => acceptInstructions(offer, heard))}
        >
          <CheckIcon size={15} aria-hidden="true" />
          {busy === "yes" ? (
            <ShimmerText>{t("offer.instructions.changing")}</ShimmerText>
          ) : (
            t("offer.instructions.change")
          )}
        </button>
        <button
          type="button"
          className={richButton("outline")}
          disabled={busy !== null}
          onClick={() => run("no", () => declineOffer(offer))}
        >
          {t("offer.notNow")}
        </button>
      </RichFooter>
    </RichCard>
  );
}
