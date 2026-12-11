// A speech model as the boards draw it (board "40 · Dictation", sections 1 and 2): what its ring says, the line under its
// name and the one action it offers, in every state (to download, downloading, checking, stopped, failed, no room, ready,
// switching, in use, deleting, couldn't delete). The card among the three picks, the row of the list, and the dialog that
// asks before deleting. The ring and the tape are the finish's (finish/Grade.tsx).
import { clsx } from "clsx";
import { useState } from "react";
import {
  CheckIcon,
  DownloadIcon,
  RefreshCwIcon,
  SparklesIcon,
  SquareIcon,
  TrashIcon,
} from "../../icons";
import { getLocale, t } from "../../lib/i18n";
import {
  formatAccuracy,
  formatBytes,
  formatSeconds,
  isHeavy,
  minutesLeft,
  progressOf,
  scoreOf,
  secondsOf,
  type PickKind,
  type Tier,
  type VoiceModel,
} from "../../lib/kinbot/voiceModels";
import {
  download,
  remove,
  select,
  stopDownload,
  type VoiceModelsState,
} from "../../lib/kinbot/useVoiceModels";
import { Modal, Pill } from "../ui";
import { useVoiceSettings } from "../VoiceDock";
import { dictationSetup } from "../../lib/kinbot/dictation";
import { useVoicePrefs } from "../../lib/kinbot/voicePrefs";
import { speechLanguage } from "../../lib/t3Speech";
import { Card, Chip, GradeRing, SpeedTape, type RingState } from "./finish";
import { ModalFooter } from "./ModalFooter";

export type ModelAction =
  | "download"
  | "stop"
  | "continue"
  | "retry"
  | "check-again"
  | "use"
  | "in-use"
  | "switching"
  | "removing"
  | "checking";

export type ModelView = {
  ring: RingState;
  ringLabel: string;
  line: string;
  /** The line says what went wrong. */
  bad: boolean;
  /** How far the download is, while it runs. */
  progress: number | null;
  action: ModelAction;
  /** It is on disk and nothing is happening to it: it can be deleted. */
  deletable: boolean;
  active: boolean;
};

/** What the microphone listens in, as T3's models name languages ("pt"). */
export function useDictationLanguage() {
  const { dictation } = useVoicePrefs();
  return speechLanguage(dictationSetup(dictation, useVoiceSettings().lang, navigator.language).lang);
}

/** The language's name as a sentence says it: "português", "Portuguese". */
export function languageWord(code: string) {
  try {
    return new Intl.DisplayNames([getLocale()], { type: "language" }).of(code) ?? code;
  } catch {
    return code;
  }
}

const size = (bytes: number) => formatBytes(bytes, getLocale());

/** "311 MB de 740 MB · faltam 2 min". */
export function progressWords(model: VoiceModel, rate: number | null) {
  const minutes = minutesLeft(model, rate);
  const done = size(model.downloaded ?? 0);
  return minutes === null
    ? t("dm.progressNoTime", { done, size: size(model.size) })
    : t("dm.progress", { done, size: size(model.size), left: t("dm.minutes", { n: minutes }) });
}

export function viewOf(model: VoiceModel, now: VoiceModelsState, language: string): ModelView {
  const score = scoreOf(model, language);
  const grade: RingState = { kind: "grade", grade: score?.grade ?? null };
  const gradeLabel = score ? t("dm.ringGrade", { grade: score.grade, language: languageWord(language) }) : model.name;
  const download = now.downloads[model.id];
  const pending = now.pending[model.id];
  const pct = Math.floor(progressOf(model));
  const base = { bad: false, progress: null, deletable: false, active: false, ringLabel: gradeLabel };
  const description = model.description ?? "";
  if (download?.phase === "downloading")
    return {
      ...base,
      ring: { kind: "progress", value: pct },
      ringLabel: t("dm.ringProgress", { pct }),
      line: progressWords(model, download.rate),
      progress: pct,
      action: "stop",
    };
  if (download?.phase === "verifying")
    return { ...base, ring: { kind: "verifying" }, line: t("dm.verifying"), action: "checking" };
  if (download?.phase === "paused")
    return {
      ...base,
      ring: { kind: "progress", value: pct, paused: true },
      ringLabel: t("dm.ringProgress", { pct }),
      line: t("dm.paused", { pct }),
      action: "continue",
    };
  if (download?.phase === "failed")
    return { ...base, ring: { kind: "error" }, line: t("dm.failed"), bad: true, action: "retry" };
  if (download?.phase === "no-space")
    return {
      ...base,
      ring: { kind: "error" },
      line: download.short ? t("dm.noSpace", { size: size(download.short) }) : t("dm.noSpaceUnknown"),
      bad: true,
      action: "check-again",
    };
  if (model.state !== "installed") return { ...base, ring: grade, line: description, action: "download" };
  const active = !!model.active;
  if (pending === "removing") return { ...base, ring: grade, line: description, active, action: "removing" };
  if (pending === "selecting") return { ...base, ring: grade, line: description, action: "switching" };
  return {
    ...base,
    ring: grade,
    line: pending === "remove-failed" ? t("dm.removeFailed") : description,
    bad: pending === "remove-failed",
    active,
    deletable: true,
    action: active ? "in-use" : "use",
  };
}

/** The one button of a model. `main`: it is THE action of the view (nothing downloaded yet: download the best). */
export function ModelButton({
  model,
  view,
  main,
  icon,
  className,
}: {
  model: VoiceModel;
  view: ModelView;
  main?: boolean;
  /** Only the icon (a row on a phone); the words stay its name. */
  icon?: boolean;
  className?: string;
}) {
  const spec: Record<ModelAction, { label: string; Icon?: typeof DownloadIcon; run?: () => void }> = {
    download: { label: t("dm.download"), Icon: DownloadIcon, run: () => void download(model.id) },
    stop: { label: t("dm.stop"), Icon: SquareIcon, run: () => void stopDownload(model.id) },
    continue: { label: t("dm.continue"), Icon: DownloadIcon, run: () => void download(model.id) },
    retry: { label: t("dm.retry"), Icon: RefreshCwIcon, run: () => void download(model.id) },
    "check-again": { label: t("dm.checkAgain"), Icon: RefreshCwIcon, run: () => void download(model.id) },
    use: { label: t("dm.use"), Icon: CheckIcon, run: () => void select(model.id) },
    "in-use": { label: t("dm.inUse"), Icon: CheckIcon },
    switching: { label: t("dm.switching") },
    removing: { label: t("dm.removing") },
    checking: { label: t("dm.checking") },
  };
  const { label, Icon, run } = spec[view.action];
  const busy = view.action === "switching" || view.action === "removing" || view.action === "checking";
  if (icon && Icon && run)
    return (
      <button
        type="button"
        className={clsx("kf-icon-btn kin-dm-iconbtn", className)}
        aria-label={label}
        title={label}
        data-dm-action={view.action}
        onClick={run}
      >
        <Icon size={16} aria-hidden="true" />
      </button>
    );
  return (
    <Pill
      variant={main && view.action === "download" ? "primary" : "soft"}
      onClick={run}
      disabled={!run && !busy}
      aria-busy={busy || undefined}
      data-dm-action={view.action}
      className={clsx("kin-dm-btn", className)}
    >
      {Icon && <Icon size={15} aria-hidden="true" />}
      {label}
    </Pill>
  );
}

/** The bin beside "Use this" / "In use": it asks first. */
export function TrashButton({ model, onAsk }: { model: VoiceModel; onAsk: () => void }) {
  return (
    <button
      type="button"
      className="kf-icon-btn kin-dm-trash"
      data-danger=""
      aria-label={t("dm.deleteNamed", { name: model.name })}
      title={t("dm.deleteNamed", { name: model.name })}
      onClick={onAsk}
    >
      <TrashIcon size={15} aria-hidden="true" />
    </button>
  );
}

const PICK_WORDS: Record<PickKind, () => string> = {
  best: () => t("dm.pick.best"),
  lightest: () => t("dm.pick.lightest"),
  precise: () => t("dm.pick.precise"),
};

/** One of the three picks: the ring, why it's picked, its tape, three figures and its action. */
export function ModelCard({
  model,
  pick,
  now,
  language,
  tier,
  main,
  onDelete,
}: {
  model: VoiceModel;
  pick: PickKind;
  now: VoiceModelsState;
  language: string;
  tier: Tier;
  main: boolean;
  onDelete: (model: VoiceModel) => void;
}) {
  const view = viewOf(model, now, language);
  const score = scoreOf(model, language);
  const seconds = secondsOf(model, tier);
  const locale = getLocale();
  return (
    <Card
      selected={view.active}
      data-tape-play=""
      data-dm-card={model.id}
      data-dm-state={view.action}
      className="kin-dm-card"
    >
      <div className="kin-dm-card-head">
        <GradeRing state={view.ring} label={view.ringLabel} />
        <div className="min-w-0">
          <p className="kin-dm-pick">
            <SparklesIcon size={12} aria-hidden="true" />
            {PICK_WORDS[pick]()}
          </p>
          <h4 className="kin-dm-name">{model.name}</h4>
        </div>
      </div>
      <p className="kin-dm-line" data-bad={view.bad ? "" : undefined}>
        {view.line}
      </p>
      <div className="kin-dm-tape kf-inset">
        <SpeedTape seconds={seconds} bars={30} />
        <b>{seconds === null ? "–" : formatSeconds(seconds, locale)}</b>
        <span>{t("dm.tape")}</span>
      </div>
      <dl className="kin-dm-figures">
        <div>
          <dt>{score ? formatAccuracy(score, locale) : "–"}</dt>
          <dd>{t("dm.figure.accuracy")}</dd>
        </div>
        <div>
          <dt>{size(model.size)}</dt>
          <dd>{t("dm.figure.disk")}</dd>
        </div>
        <div>
          <dt>{model.languages.length}</dt>
          <dd>{t("dm.figure.languages")}</dd>
        </div>
      </dl>
      <div className="kin-dm-card-foot">
        <ModelButton model={model} view={view} main={main} />
        {view.deletable && <TrashButton model={model} onAsk={() => onDelete(model)} />}
      </div>
    </Card>
  );
}

/** A model in the list: the row never changes height, whatever its state. */
export function ModelRow({
  model,
  now,
  language,
  tier,
  onDelete,
}: {
  model: VoiceModel;
  now: VoiceModelsState;
  language: string;
  tier: Tier;
  onDelete: (model: VoiceModel) => void;
}) {
  const view = viewOf(model, now, language);
  const seconds = secondsOf(model, tier);
  const locale = getLocale();
  const heavy = isHeavy(model, tier);
  const time = seconds === null ? "–" : formatSeconds(seconds, locale);
  return (
    <div
      className="kin-dm-row"
      data-tape-play=""
      data-dm-row={model.id}
      data-dm-state={view.action}
      data-active={view.active ? "" : undefined}
    >
      <GradeRing state={view.ring} label={view.ringLabel} size={40} />
      <div className="kin-dm-row-copy">
        <p className="kin-dm-row-name">
          <span className="truncate">{model.name}</span>
          {model.supportsStreaming && <Chip tone="bot">{t("dm.streaming")}</Chip>}
          {heavy && <Chip tone="warn">{t("dm.heavy")}</Chip>}
        </p>
        <p className="kin-dm-line kin-dm-row-line" data-bad={view.bad ? "" : undefined}>
          {view.line}
        </p>
        <p className="kin-dm-row-phone">
          {view.progress !== null || view.bad ? view.line : `${time} · ${size(model.size)}`}
        </p>
      </div>
      <div className="kin-dm-row-speed">
        <b>{time}</b>
        <SpeedTape seconds={seconds} bars={16} />
      </div>
      <span className="kin-dm-row-size">{size(model.size)}</span>
      <div className="kin-dm-row-end">
        <ModelButton model={model} view={view} className="kin-dm-wide" />
        <ModelButton model={model} view={view} icon className="kin-dm-narrow" />
        {view.deletable && <TrashButton model={model} onAsk={() => onDelete(model)} />}
      </div>
    </div>
  );
}

/** "Delete Parakeet Ultra?": what it frees, and what happens to dictation if it is the one in use. */
export function DeleteModel({ model, onClose }: { model: VoiceModel; onClose: () => void }) {
  const [busy, setBusy] = useState(false);
  const heading = t("dm.del.title", { name: model.name });
  const text = t(model.active ? "dm.del.active" : "dm.del.other", { size: size(model.size) });
  return (
    <Modal label={heading} onClose={onClose} className="kin-dm-delete w-[min(460px,94vw)]">
      <div className="kin-dm-delete-body">
        <span aria-hidden="true" className="kin-dm-delete-icon">
          <TrashIcon size={18} />
        </span>
        <div className="min-w-0">
          <h2 className="kin-dm-delete-title">{heading}</h2>
          <p className="kin-dm-delete-text">{text}</p>
        </div>
      </div>
      <ModalFooter>
        <Pill variant="soft" onClick={onClose} disabled={busy}>
          {t("dm.del.cancel")}
        </Pill>
        <Pill
          variant="danger"
          loading={busy}
          onClick={() => {
            setBusy(true);
            onClose();
            void remove(model.id);
          }}
        >
          {t("dm.del.confirm")}
        </Pill>
      </ModalFooter>
    </Modal>
  );
}
