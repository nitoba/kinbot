// The first tap on the microphone with no local model yet (board "40 · Dictation", 5): over the composer, the offer of the
// best model for the dictation language, then its download (the conversation goes on meanwhile), then "Ready, go ahead
// and talk!". "Use the browser" makes the browser the way from now on; "See others" opens the models.
import { DownloadIcon, MicIcon } from "../../../icons";
import { getLocale, t } from "../../../lib/i18n";
import { activeModel, download, useVoiceModels } from "../../../lib/kinbot/useVoiceModels";
import { formatBytes, recommend, tierOf, type VoiceModel } from "../../../lib/kinbot/voiceModels";
import { Pill } from "../../ui";
import { Card, GradeRing } from "../finish";
import { ModelButton, progressWords, viewOf } from "../DictationModelParts";
import { SceneFace, useSceneBots } from "../Scene";

export function DictationOffer({
  language,
  onBrowser,
  onModels,
  onTalk,
}: {
  language: string;
  onBrowser: () => void;
  onModels: () => void;
  onTalk: () => void;
}) {
  const now = useVoiceModels();
  const bot = useSceneBots()[0];
  const models = now.models ?? [];
  const ready = activeModel(now);
  const picks = recommend(models, language, tierOf(now.status));
  const running = models.find((model) => {
    const phase = now.downloads[model.id]?.phase;
    return phase === "downloading" || phase === "verifying";
  });
  const offered: VoiceModel | undefined =
    running ?? picks.best ?? picks.lightest ?? picks.precise ?? models.find((model) => model.state !== "installed");

  if (ready)
    return (
      <Card className="kin-offer" data-offer="ready" role="status">
        <GradeRing state={{ kind: "ready" }} size={52} />
        <div className="kin-offer-copy">
          <p className="kin-offer-title">{t("dm.offer.ready")}</p>
          <p className="kin-offer-text">{t("dm.offer.readyText")}</p>
        </div>
        <Pill onClick={onTalk}>
          <MicIcon size={14} aria-hidden="true" />
          {t("dm.offer.talk")}
        </Pill>
      </Card>
    );
  if (running) {
    const view = viewOf(running, now, language);
    return (
      <Card className="kin-offer" data-offer="downloading" role="status">
        <GradeRing state={view.ring} label={view.ringLabel} size={52} />
        <div className="kin-offer-copy">
          <p className="kin-offer-title">{t("dm.offer.downloading", { name: running.name })}</p>
          <p className="kin-offer-text">
            {view.action === "stop"
              ? `${progressWords(running, now.downloads[running.id]?.rate ?? null)}. ${t("dm.offer.keepChatting")}`
              : view.line}
          </p>
        </div>
        <ModelButton model={running} view={view} />
      </Card>
    );
  }
  const view = offered ? viewOf(offered, now, language) : null;
  return (
    <Card className="kin-offer" data-offer="offer" role="status">
      <div className="kin-offer-top">
        {bot && (
          <span className="kin-offer-face">
            <SceneFace bot={bot} mood="idle" size={52} />
          </span>
        )}
        <div className="kin-offer-copy">
          <p className="kin-offer-title">{t("dm.offer.title")}</p>
          <p className="kin-offer-text" data-bad={view?.bad ? "" : undefined}>
            {view && view.action !== "download" ? view.line : t("dm.offer.text")}
          </p>
        </div>
        {offered && view && <GradeRing state={view.ring} label={view.ringLabel} size={52} className="kin-offer-ring" />}
      </div>
      <div className="kin-offer-actions">
        {offered && view?.action === "download" ? (
          <Pill onClick={() => void download(offered.id)}>
            <DownloadIcon size={15} aria-hidden="true" />
            {t("dm.downloadSize", { size: formatBytes(offered.size, getLocale()) })}
          </Pill>
        ) : (
          offered && view && <ModelButton model={offered} view={view} main />
        )}
        <Pill variant="soft" onClick={onBrowser}>
          {t("dm.offer.browser")}
        </Pill>
        <Pill variant="ghost" onClick={onModels} className="kin-offer-more">
          {t("dm.offer.others")}
        </Pill>
      </div>
    </Card>
  );
}
