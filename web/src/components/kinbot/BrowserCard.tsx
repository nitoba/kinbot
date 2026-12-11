// The Browser view in the conversation (#119): one card per run that used T3's browser, at its first call. In the chat it
// is the live view; when the person moved it (beside, floating, a window) it is a row that says where the picture went, with
// a way to bring it back; a run that is over is a row too, because only the latest run has a browser still on screen.
import { EyeIcon, GlobeIcon } from "../../icons";
import { useEffect } from "react";
import { placeFor } from "../../lib/kinbot/browserPlace";
import { choosePlace, openSurface, sameTarget, useSurface } from "../../lib/kinbot/browserSurface";
import { usePhone } from "../../lib/kinbot/usePhone";
import type { Bot } from "../../lib/types";
import { BrowserView } from "./BrowserView";
import { PlaceIcons, openFull } from "./BrowserPlaces";
import { useBrowserWork } from "./useBrowserWork";
import { t } from "../../lib/i18n";

const WHERE = {
  get beside() {
    return t("bcard.inPanel");
  },
  floating: "floating",
  get window() {
    return t("bcard.inWindow");
  },
} as const;
const opened = new Set<string>();

export function BrowserCard({ bot, threadId, runId }: { bot: Bot; threadId: string; runId: string | null }) {
  const phone = usePhone();
  const surface = useSurface();
  const work = useBrowserWork(threadId, runId);
  const place = placeFor(surface.place, phone);
  const target = { slug: bot.slug, threadId };
  const slug = bot.slug;
  const latest = work.runs.at(-1)?.runId === runId;
  const live = latest;
  const here = sameTarget(surface.open, target);
  const key = `${threadId}:${runId}`;
  // A run that starts while the person has the browser beside or floating opens it there, once.
  useEffect(() => {
    if (!latest || !work.working || (place !== "beside" && place !== "floating") || here || opened.has(key)) return;
    opened.add(key);
    openSurface({ slug, threadId });
  }, [latest, work.working, place, here, key, slug, threadId]);
  const count = work.run?.count ?? 0;
  const actionsText = t("bview.actions", { count });
  if (live && place === "chat") {
    return (
      <div className="kin-bv-cardwrap">
        <BrowserView
          bot={bot}
          threadId={threadId}
          runId={runId}
          mode="card"
          phone={phone}
          onTimeline={() => openFull(target)}
          headerActions={phone ? undefined : <PlaceIcons place="chat" target={target} bot={bot} />}
        />
      </div>
    );
  }
  if (live && !phone && place !== "chat") {
    return (
      <div className="kin-bv-row" data-place={place}>
        <GlobeIcon size={15} aria-hidden="true" />
        <span>{t("bcard.using")}</span>
        <button
          type="button"
          onClick={() => (here || place === "window" ? choosePlace(place, target) : openSurface(target))}
        >
          {WHERE[place]} →
        </button>
        <small>{actionsText}</small>
      </div>
    );
  }
  return (
    <div className="kin-bv-row" data-place="done">
      <EyeIcon size={15} aria-hidden="true" />
      <span>{t("bcard.used", { domain: work.run?.domain ? ` · ${work.run.domain}` : "" })}</span>
      <button type="button" onClick={() => openFull(target)}>
        {t("words.seeWhat")}
      </button>
      <small>{actionsText}</small>
    </div>
  );
}
