// What the bots offer to learn (server/skill-offers.mts), for the server's owner: read at the start, again when the gateway says it
// changed (`skill-offers` on /api/events), and answered here. A person's page never asks for it, and the gateway wouldn't answer.
import { create } from "zustand";
import {
  skillFile,
  type OfferAccept,
  type OfferPreview,
  type OffersAnswer,
  type SkillOffer,
  type SkillText,
} from "../../../../shared/skill-offers.mts";
import type { MessageKey } from "../../../../shared/i18n/index.mts";
import { apiRequest } from "../api";
import { fmt, getLocale, t } from "../i18n";

type Store = OffersAnswer & { loaded: boolean };
export const useSkillOffers = create<Store>(() => ({ offers: [], off: [], heard: [], loaded: false }));

let loading: Promise<void> | null = null;
let again = false;

const take = ({ offers, off, heard }: OffersAnswer) =>
  useSkillOffers.setState({
    offers: Array.isArray(offers) ? offers : [],
    off: Array.isArray(off) ? off : [],
    heard: Array.isArray(heard) ? heard : [],
    loaded: true,
  });

export function loadSkillOffers(): Promise<void> {
  if (loading) {
    // Asked while one is on its way: what it brings may be from before the change.
    again = true;
    return loading;
  }
  loading = apiRequest<OffersAnswer>("/api/skill-offers", { cache: "no-store" })
    .then(take)
    // A gateway without the route has none.
    .catch(() => useSkillOffers.setState({ loaded: true }))
    .finally(() => {
      loading = null;
      if (again) {
        again = false;
        void loadSkillOffers();
      }
    });
  return loading;
}
export const receiveSkillOffers = () => void loadSkillOffers();

const replace = (offer: SkillOffer) =>
  useSkillOffers.setState((state) => ({
    offers: state.offers.some((one) => one.id === offer.id)
      ? state.offers.map((one) => (one.id === offer.id ? offer : one))
      : [...state.offers, offer],
  }));

const post = async (offer: SkillOffer, action: string, body: object = {}) => {
  try {
    const answer = await apiRequest<{ offer: SkillOffer }>(`/api/skill-offers/${offer.id}/${action}`, {
      method: "POST",
      body: JSON.stringify(body),
    });
    replace(answer.offer);
    return answer.offer;
  } catch (cause) {
    // Another device answered first, or it changed: the card shows what there is now.
    await loadSkillOffers();
    throw cause;
  }
};

/** Yes from the card, to the words as the bot wrote them. */
export const learnOffer = (offer: SkillOffer) => post(offer, "accept", { hash: offer.hash });
/** Yes from "See first": the very file that was on the screen goes with it. */
export function teachOffer(
  offer: SkillOffer,
  {
    name,
    text,
    bots,
    heard,
    mode,
  }: {
    name: string;
    text: SkillText;
    bots: string[];
    /** Of those, the ones the page said other people talk with. */
    heard: string[];
    mode: "new" | "improve";
  },
) {
  const body: OfferAccept = { hash: offer.hash, mode, name, text, file: skillFile(name, text), bots, heard };
  return post(offer, "accept", body);
}
/** Yes to a change to the instructions, every line of it on the card; `heard`: it said there that other people may hear it. */
export const acceptInstructions = (offer: SkillOffer, heard: boolean) =>
  post(offer, "accept", { hash: offer.hash, heard: heard ? [offer.bot.slug] : [] });
export const declineOffer = (offer: SkillOffer) => post(offer, "decline");
export const reopenOffer = (offer: SkillOffer) => post(offer, "reopen");
export const undoOffer = (offer: SkillOffer) => post(offer, "undo");
export const previewOffer = (id: string) => apiRequest<OfferPreview>(`/api/skill-offers/${id}`, { cache: "no-store" });
export const setOffers = async (slug: string, on: boolean) =>
  take(
    await apiRequest<OffersAnswer>("/api/skill-offers/settings", { method: "PUT", body: JSON.stringify({ slug, on }) }),
  );

const ERRORS = new Set([
  "answered",
  "gone",
  "changed",
  "read-first",
  "name-taken",
  "remote",
  "stale",
  "bots",
  "heard",
  "instructions",
  "stale-instructions",
  "waiting",
]);
const PROBLEMS = new Set(["title", "when", "steps", "step", "hidden", "runs", "at", "fence", "secret", "override"]);
/** Why it didn't go through, in the person's words. */
export function offerError(cause: unknown): string {
  const code = String((cause as { code?: unknown } | null)?.code ?? "");
  if (PROBLEMS.has(code)) return t(`offer.problem.${code}` as MessageKey);
  return t(`offer.error.${ERRORS.has(code) ? code : "failed"}` as MessageKey);
}

export const isOpen = (offer: SkillOffer) => offer.state === "open";
export const useOpenOfferCount = () => useSkillOffers((state) => state.offers.filter(isOpen).length);

/** The conversations it came from, the one being read said as "this one". */
export function sourcesLine(offer: SkillOffer, here: string | null): string {
  const others = offer.sources.filter((one) => one.threadId !== here);
  if (!others.length && here) return t("offer.fromHere");
  const shown = others.slice(0, 3).map((one) => one.title || t("offer.untitled"));
  if (others.length < offer.sources.length) shown.push(t("offer.this"));
  const left = offer.sources.length - shown.length;
  return t("offer.from", {
    count: offer.sources.length,
    titles: fmt.list(left > 0 ? [...shown, `+${left}`] : shown),
  });
}

/** "3 times this month", when every one of them was: the page's own clock and month. */
export function askedLine(offer: SkillOffer, now = new Date()): string {
  if (offer.asked) return t("offer.askedFor");
  const since = offer.since ? new Date(offer.since) : null;
  const month = since && since.getMonth() === now.getMonth() && since.getFullYear() === now.getFullYear();
  return t("offer.asked", { count: offer.times, month: month ? "yes" : "no" });
}

/** "I learned to check the card bill": in Portuguese a title that starts with a verb reads on. */
export function learnedTitle(title: string): string {
  const verb = getLocale() === "pt-BR" && /^\p{Lu}?\p{Ll}*[aeio]r\s/u.test(title);
  return t("offer.learned.title", {
    title: verb ? title.charAt(0).toLocaleLowerCase() + title.slice(1) : title,
    verb: verb ? "yes" : "no",
  });
}

/** What the card says of where part of it came from: the first that is known, else that it isn't. */
export const outsideKind = (offer: SkillOffer) => offer.outside[0]?.kind ?? null;
export function outsideList(offer: SkillOffer): string {
  return t("offer.outside.list", {
    list: fmt.list([
      ...new Set(
        offer.outside.map(({ kind, label }) =>
          (kind === "web" || kind === "file") && /[.]/.test(label)
            ? t(`offer.outside.a.${kind}At`, { label })
            : kind === "diary"
              ? t("offer.outside.a.diary", { bot: offer.bot.name })
              : t(`offer.outside.a.${kind}`),
        ),
      ),
    ]),
  });
}
