// (section 51) What a bot offers to learn, in the chat it was asked in, in a room (for its owner alone) and on Needs you: "Want me to
// learn this?", with what it would do, when, and from which conversations. Nothing is made before the yes. It then says what became
// of it: learned (with Undo), not now (with a way back), undone. Every word of the offer is the bot's and is drawn as plain text.
import { useState, type ReactNode } from "react";
import type { SkillOffer } from "../../../../shared/skill-offers.mts";
import {
  BookOpenIcon,
  CheckIcon,
  CircleCheckIcon,
  ClockIcon,
  CopyIcon,
  EyeIcon,
  GlobeIcon,
  ListChecksIcon,
  LockIcon,
  MessageCircleIcon,
  RotateCcwIcon,
  SparklesIcon,
} from "../../icons";
import { fmt, t } from "../../lib/i18n";
import {
  askedLine,
  declineOffer,
  isOpen,
  learnedTitle,
  learnOffer,
  outsideKind,
  reopenOffer,
  sourcesLine,
  undoOffer,
  useSkillOffers,
} from "../../lib/kinbot/skillOffers";
import { useNow } from "../../lib/kinbot/useNow";
import { useApp } from "../../store";
import { SkillsDialog } from "../SkillsDialog";
import { richButton } from "./richButton";
import { IconTile, RichBody, RichCard, RichFooter, RichHeader, Settle } from "./RichCard";
import { ShimmerText } from "./Shimmer";
import { SkillOfferSheet } from "./SkillOfferSheet";
import { InstructionOffer } from "./InstructionOfferCard";
import { useAnswer } from "./useAnswer";

/** How long a room, or Needs you, still shows what became of an offer; the chat it was made in keeps it where it was. */
const SETTLED_MS = 10 * 60_000;

/** The head's words and tile, and what the main button does: they follow what there is to say first about this offer. */
function headOf(offer: SkillOffer) {
  const kind = outsideKind(offer);
  if (kind === "unknown")
    return { icon: GlobeIcon, title: t("offer.outside.unknown"), text: t("offer.outside.unknownText") };
  if (kind === "diary") {
    const { name: bot } = offer.bot;
    return {
      icon: BookOpenIcon,
      title: t("offer.outside.diary", { bot }),
      text: t("offer.outside.diaryText", { bot }),
    };
  }
  if (kind)
    return { icon: GlobeIcon, title: t("offer.outside.title", { kind }), text: t("offer.outside.text", { kind }) };
  if (offer.similar)
    return {
      icon: CopyIcon,
      title: t("offer.similar.title", { title: offer.similar.title }),
      text: t("offer.similar.text"),
    };
  if (offer.place.people) return { icon: LockIcon, title: t("offer.room.title"), text: t("offer.room.text") };
  return { icon: SparklesIcon, title: t("offer.title"), text: askedLine(offer) };
}

function Fact({ icon, children }: { icon: ReactNode; children: ReactNode }) {
  return (
    <li>
      <span aria-hidden="true">{icon}</span>
      <span>{children}</span>
    </li>
  );
}

function OpenOffer({ offer, here }: { offer: SkillOffer; here: string | null }) {
  const color = useApp((state) => state.bots[offer.bot.slug]?.color);
  const { busy, error, run } = useAnswer();
  const [sheet, setSheet] = useState<"new" | "improve" | null>(null);
  const heard = useSkillOffers((state) => state.heard.includes(offer.bot.slug));
  const { icon: Icon, title, text } = headOf(offer);
  const outside = offer.outside.length > 0;
  const similar = !outside && offer.similar !== null;
  // What came from outside, and what others can read or may hear, is looked at before it is learned.
  const direct = !outside && !similar && !offer.place.people && !heard;
  const see = outside ? t("offer.outside.read") : similar ? t("offer.similar.see") : t("offer.see");
  return (
    <>
      <RichCard
        tone={outside ? "warn" : "bot"}
        color={color}
        waiting={outside}
        className="kin-learn"
        data-kin-trusted=""
        data-offer={offer.id}
        data-may-be-heard={heard ? "" : undefined}
        aria-label={t("offer.label", { bot: offer.bot.name, title: offer.text.title })}
      >
        <RichHeader
          tile={
            <IconTile size={44} className="kin-learn-tile">
              <Icon size={22} />
            </IconTile>
          }
          title={title}
          subtitle={text}
        />
        <RichBody>
          <div className="kin-learn-what" data-untrusted="">
            <h4>{offer.text.title}</h4>
            <ul>
              <Fact icon={<ListChecksIcon size={15} />}>{offer.gist}</Fact>
              <Fact icon={<ClockIcon size={15} />}>{offer.text.when}</Fact>
              <Fact icon={<MessageCircleIcon size={15} />}>{sourcesLine(offer, here)}</Fact>
            </ul>
          </div>
          {error && (
            <p role="alert" className="kin-learn-error">
              {error}
            </p>
          )}
        </RichBody>
        <RichFooter
          // The main answer first, as every rich card has it: the row draws from the right (rich.css).
          hint={
            <>
              <LockIcon size={13} aria-hidden="true" />
              {offer.place.people && (outside || similar)
                ? t("offer.room.title")
                : heard
                  ? t("offer.heard", { bots: offer.bot.name })
                  : t("offer.safe")}
            </>
          }
        >
          {direct && (
            <button
              type="button"
              className={richButton("primary")}
              disabled={busy !== null}
              aria-busy={busy === "yes" || undefined}
              onClick={() => run("yes", () => learnOffer(offer))}
            >
              <SparklesIcon size={15} aria-hidden="true" />
              {busy === "yes" ? <ShimmerText>{t("offer.learning")}</ShimmerText> : t("offer.learn")}
            </button>
          )}
          <button
            type="button"
            className={richButton(direct ? "soft" : "primary")}
            disabled={busy !== null}
            onClick={() => setSheet(similar ? "improve" : "new")}
          >
            <EyeIcon size={15} aria-hidden="true" />
            {see}
          </button>
          {similar && (
            <button
              type="button"
              className={richButton("outline")}
              disabled={busy !== null}
              onClick={() => setSheet("new")}
            >
              {t("offer.similar.new")}
            </button>
          )}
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
      {sheet && <SkillOfferSheet offer={offer} mode={sheet} onClose={() => setSheet(null)} />}
    </>
  );
}

function SettledOffer({ offer }: { offer: SkillOffer }) {
  const color = useApp((state) => state.bots[offer.bot.slug]?.color);
  const { busy, error, run } = useAnswer();
  const [skills, setSkills] = useState(false);
  const bot = offer.bot.name;
  const learned = offer.state === "learned";
  const back = (
    <button
      type="button"
      className={richButton("soft")}
      disabled={busy !== null}
      onClick={() => run("back", () => reopenOffer(offer))}
    >
      {t("offer.changedMind")}
    </button>
  );
  return (
    <>
      <RichCard color={color} className="kin-learn kin-learn-done" data-offer={offer.id} data-offer-state={offer.state}>
        <RichHeader
          tile={
            <IconTile size={38} tint={learned ? "success" : "neutral"}>
              {learned ? <CircleCheckIcon size={20} /> : <CheckIcon size={18} />}
            </IconTile>
          }
          title={
            offer.instructions
              ? learned
                ? offer.text.title
                : t(offer.state === "undone" ? "offer.undone.title" : "offer.instructions.declined")
              : learned
                ? learnedTitle(offer.text.title)
                : t(offer.state === "undone" ? "offer.undone.title" : "offer.declined.title")
          }
          subtitle={
            offer.instructions
              ? t(learned ? "offer.instructions.done" : "offer.instructions.same", { bot })
              : learned
                ? t("offer.learned.text", { bots: fmt.list(offer.learned.map((one) => one.name)) })
                : t(offer.state === "undone" ? "offer.undone.text" : "offer.declined.text", { bot })
          }
        />
        <RichBody>
          {learned && offer.missed.length > 0 && (
            <ul className="kin-learn-missed">
              {offer.missed.map((one) => (
                <li key={one.slug}>{t(`offer.missed.${one.reason}`, { bot: one.name })}</li>
              ))}
            </ul>
          )}
          {error && (
            <p role="alert" className="kin-learn-error">
              {error}
            </p>
          )}
          <div className="kin-learn-back">
            {learned ? (
              <>
                {!offer.instructions && (
                  <button type="button" className={richButton("soft")} onClick={() => setSkills(true)}>
                    {t("offer.learned.see")}
                  </button>
                )}
                <button
                  type="button"
                  className={richButton("outline")}
                  disabled={busy !== null}
                  aria-busy={busy === "undo" || undefined}
                  onClick={() => run("undo", () => undoOffer(offer))}
                >
                  <RotateCcwIcon size={14} aria-hidden="true" />
                  {busy === "undo" ? <ShimmerText>{t("offer.learned.undoing")}</ShimmerText> : t("offer.learned.undo")}
                </button>
              </>
            ) : (
              back
            )}
          </div>
        </RichBody>
      </RichCard>
      {skills && <SkillsDialog slug={offer.learned[0]?.slug ?? offer.bot.slug} onClose={() => setSkills(false)} />}
    </>
  );
}

/** One offer in whatever state it is; `here` is the conversation it is drawn in, said as "this one". */
export function SkillOfferCard({ offer, here = null }: { offer: SkillOffer; here?: string | null }) {
  return (
    <Settle stateKey={offer.state}>
      {!isOpen(offer) ? (
        <SettledOffer offer={offer} />
      ) : offer.instructions ? (
        <InstructionOffer offer={offer} />
      ) : (
        <OpenOffer offer={offer} here={here} />
      )}
    </Settle>
  );
}

/** The card where the bot made the offer, in its own chat. Nothing for one that expired, or while the page doesn't know it yet. */
export function SkillOfferSlot({ offerId, threadId }: { offerId: string; threadId: string }) {
  const offer = useSkillOffers((state) => state.offers.find((one) => one.id === offerId));
  return offer ? (
    <div className="kin-learn-slot">
      <SkillOfferCard offer={offer} here={threadId} />
    </div>
  ) : null;
}

/** The offers made in a room, drawn above the place to write on its owner's page and nowhere else: they are no part of the room. */
export function RoomOffers({ roomId }: { roomId: string }) {
  const offers = useSkillOffers((state) => state.offers);
  const now = useNow(true, 30_000);
  const mine = offers.filter(
    (one) => one.place.roomId === roomId && (isOpen(one) || now - Date.parse(one.decidedAt ?? "") < SETTLED_MS),
  );
  if (!mine.length) return null;
  return (
    <div className="kin-calls">
      {mine.map((offer) => (
        <SkillOfferCard key={offer.id} offer={offer} here={offer.place.threadId} />
      ))}
    </div>
  );
}
