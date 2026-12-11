// Settings › Voice, "On this computer" (board "40 · Dictation", 1 and 3): the model in use with its grade, accuracy,
// speed and size; a bar for each download that runs, stopped or failed; and the states with nothing in use (the first
// time, T3 off, the model deleted in T3, a T3 too old for models).
import { useState } from "react";
import { GaugeIcon, HardDriveIcon, InfoIcon, MicIcon, ShieldCheckIcon, CircleCheckIcon } from "../../icons";
import { getLocale, t } from "../../lib/i18n";
import {
  activeModel,
  download,
  forgetLost,
  refresh,
  useVoiceModels,
  type VoiceModelsState,
} from "../../lib/kinbot/useVoiceModels";
import {
  formatAccuracy,
  formatBytes,
  formatSeconds,
  recommend,
  scoreOf,
  secondsOf,
  tierOf,
  type VoiceModel,
} from "../../lib/kinbot/voiceModels";
import { Pill } from "../ui";
import { Bone, Card, Chip, GradeRing, Inset, Loading, Meter, Note, SpeedTape } from "./finish";
import { DictationModels, DictationScene } from "./DictationModels";
import { languageWord, ModelButton, viewOf } from "./DictationModelParts";

const size = (bytes: number) => formatBytes(bytes, getLocale());

/** "Test": the Try it row above, focused. */
function focusTry() {
  const button = document.querySelector<HTMLElement>('[data-setting="voice.try"] [data-try="hold"]');
  button?.scrollIntoView({ block: "center", behavior: "smooth" });
  button?.focus({ preventScroll: true });
}

function Hero({
  model,
  now,
  language,
  onChange,
}: {
  model: VoiceModel;
  now: VoiceModelsState;
  language: string;
  onChange: () => void;
}) {
  const locale = getLocale();
  const score = scoreOf(model, language);
  const seconds = secondsOf(model, tierOf(now.status));
  const view = viewOf(model, now, language);
  return (
    <Card selected data-tape-play="" data-dm-hero={model.id} className="kin-dm-hero">
      <div className="kin-dm-hero-head">
        <GradeRing state={view.ring} label={view.ringLabel} size={64} />
        <div className="min-w-0 flex-1">
          <h3 className="kin-dm-hero-name">
            <span className="truncate">{model.name}</span>
            <Chip tone="ok" dot>
              {t("dm.inUse")}
            </Chip>
          </h3>
          <p className="kin-dm-hero-text">
            {score
              ? t("dm.heroText", {
                  grade: score.grade,
                  language: languageWord(language),
                  description: model.description ?? "",
                })
              : model.description}
          </p>
        </div>
        <SpeedTape seconds={seconds} bars={34} className="kin-dm-hero-tape" />
      </div>
      <Inset className="kin-dm-stats">
        <div>
          <span className="kin-dm-stat-label">
            <CircleCheckIcon size={12} aria-hidden="true" />
            {t("dm.stat.accuracy")}
          </span>
          <b>{score ? formatAccuracy(score, locale) : "–"}</b>
          <span className="kin-dm-wide">{t("dm.stat.accuracyOf")}</span>
          <span className="kin-dm-narrow">{t("dm.figure.accuracy")}</span>
        </div>
        <div>
          <span className="kin-dm-stat-label">
            <GaugeIcon size={12} aria-hidden="true" />
            {t("dm.stat.speed")}
          </span>
          <b>{seconds === null ? "–" : formatSeconds(seconds, locale)}</b>
          <span className="kin-dm-wide">{t("dm.stat.speedOf")}</span>
          <span className="kin-dm-narrow">{t("dm.stat.speedShort")}</span>
        </div>
        <div>
          <span className="kin-dm-stat-label">
            <HardDriveIcon size={12} aria-hidden="true" />
            {t("dm.stat.size")}
          </span>
          <b>{size(model.size)}</b>
          <span className="kin-dm-wide">
            {now.free !== null ? t("dm.stat.free", { size: size(now.free) }) : t("dm.figure.disk")}
          </span>
          <span className="kin-dm-narrow">{t("dm.figure.disk")}</span>
        </div>
      </Inset>
      <div className="kin-dm-hero-foot">
        <Pill variant="soft" onClick={onChange}>
          {t("dm.change")}
        </Pill>
        <Pill variant="soft" onClick={focusTry}>
          <MicIcon size={14} aria-hidden="true" />
          {t("dm.test")}
        </Pill>
        <span className="kin-dm-private">
          <ShieldCheckIcon size={15} aria-hidden="true" className="text-success-text" />
          {t("dm.private")}
        </span>
      </div>
    </Card>
  );
}

/** A download that runs, stopped or failed, as a bar under the model in use. */
function DownloadBar({ model, now, language }: { model: VoiceModel; now: VoiceModelsState; language: string }) {
  const view = viewOf(model, now, language);
  return (
    <Card data-dm-download={model.id} data-dm-state={view.action} className="kin-dm-bar">
      <GradeRing state={view.ring} label={view.ringLabel} size={44} />
      <div className="min-w-0 flex-1">
        <p className="kin-dm-bar-name">{model.name}</p>
        <p className="kin-dm-line" data-bad={view.bad ? "" : undefined}>
          {view.line}
        </p>
        {view.progress !== null && <Meter value={view.progress} name={t("dm.ringProgress", { pct: view.progress })} />}
      </div>
      <ModelButton model={model} view={view} />
    </Card>
  );
}

export function LocalModelPanel({ language }: { language: string }) {
  const now = useVoiceModels();
  const [open, setOpen] = useState(false);
  const models = now.models ?? [];
  const active = activeModel(now);
  const bars = models.filter((model) => now.downloads[model.id] && model.id !== active?.id);
  const tier = tierOf(now.status);
  const best = recommend(models, language, tier).best;
  const changing = () => setOpen(true);
  const seeModels = (
    <Pill variant="soft" onClick={changing}>
      {t("dm.seeModels")}
    </Pill>
  );
  let main: React.ReactNode = null;
  if (now.problem === "unsupported")
    main = (
      <Note tone="info" icon={<InfoIcon size={16} />}>
        {t("dm.unsupported")}
      </Note>
    );
  else if (now.problem === "down")
    main = (
      <DictationScene
        mood="sleeping"
        title={t("dm.down.title")}
        text={t("dm.down.text")}
        action={
          <Pill variant="soft" onClick={() => void refresh()}>
            {t("dm.retry")}
          </Pill>
        }
      />
    );
  else if (active) main = <Hero model={active} now={now} language={language} onChange={changing} />;
  else if (!bars.length) {
    const lost = now.lostActive;
    const again = lost && models.find((model) => model.id === lost.id);
    const offer = again ?? best;
    main = (
      <DictationScene
        title={lost ? t("dm.lost.title") : t("dm.first.title")}
        text={lost ? t("dm.lost.text") : t("dm.first.text")}
        action={
          <div className="flex flex-wrap justify-center gap-2">
            {offer && (
              <Pill
                onClick={() => {
                  forgetLost();
                  void download(offer.id);
                }}
              >
                {t(lost ? "dm.lost.download" : "dm.first.download", { size: size(offer.size) })}
              </Pill>
            )}
            {seeModels}
          </div>
        }
      />
    );
  }
  return (
    <div className="kin-dm-local" data-dm-local="">
      <Loading
        loading={now.loading}
        label={t("dm.loading")}
        skeleton={
          <Card className="kin-dm-hero">
            <div className="kin-dm-hero-head">
              <Bone width={64} height={64} radius={64} />
              <div className="flex flex-1 flex-col gap-2.5">
                <Bone width="38%" height={14} radius={7} />
                <Bone width="62%" height={10} radius={5} />
              </div>
            </div>
            <Bone width="100%" height={88} radius={14} />
            <div className="flex gap-2">
              <Bone width={116} height={36} radius={10} />
              <Bone width={88} height={36} radius={10} />
            </div>
          </Card>
        }
      >
        <div className="flex flex-col gap-3">
          {main}
          {now.problem === null &&
            bars.map((model) => <DownloadBar key={model.id} model={model} now={now} language={language} />)}
        </div>
      </Loading>
      {open && <DictationModels language={language} onClose={() => setOpen(false)} />}
    </div>
  );
}
