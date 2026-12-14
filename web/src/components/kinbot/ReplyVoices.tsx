// (#304) Settings › Voice, "Reply voices" and "A voice for each bot" (Pencil section 42, board 03 and state sheet 8).
// The voices are T3 Code's local speech models (lib/kinbot/replyVoices.ts): each row is one voice, with a preview, its
// download (shared by every voice of its model), "In use" or "Use", and the browser's voice last as the fallback. The choice
// is the gateway's (settings.replyVoices), so every device hears a bot with the same voice.
import { useMemo, useState } from "react";
import {
  DownloadIcon,
  PlayIcon,
  RotateCcwIcon,
  SquareIcon,
  TrashIcon,
  Volume2Icon,
  XIcon,
  CheckIcon,
} from "../../icons";
import {
  NO_REPLY_VOICES,
  readReplyVoices,
  type ReplyVoices as Choice,
  type VoiceRef,
} from "../../../../shared/reply-voices.mts";
import { getLocale, t } from "../../lib/i18n";
import { listen, useListen } from "../../lib/kinbot/listen";
import {
  findVoice,
  installed,
  keyOf,
  preferredLanguages,
  speaks,
  voiceList,
  voicesFor,
  type ReplyVoice,
  type SynthesisModel,
} from "../../lib/kinbot/replyVoices";
import {
  downloadVoice,
  refreshVoices,
  removeVoiceModel,
  stopVoiceDownload,
  useReplyVoices,
  type ReplyVoicesState,
} from "../../lib/kinbot/useReplyVoices";
import { formatBytes, minutesLeft } from "../../lib/kinbot/voiceModels";
import { changeSettings, useApp } from "../../store";
import { Avatar } from "../Avatar";
import { Select } from "../SettingsParts";
import { useVoiceSettings } from "../VoiceDock";
import { Pill } from "../ui";
import { BoneRows, Chip, Loading, Meter, Note, Row, Rows, SectionHead } from "./finish";
import { DictationScene } from "./DictationModels";
import { useRowMatch } from "./SettingRows";
import { MoreMenu } from "./SettingsKit";

const size = (bytes: number) => formatBytes(bytes, getLocale());
/** Rows shown before "N more voices". */
const FIRST_ROWS = 4;

// i18n-ok: each sample is spoken in the voice's own language
const SAMPLES: Record<string, (name: string) => string> = {
  // i18n-ok: spoken in its own language
  pt: (name) => `Oi, meu nome é ${name}. É assim que eu leio as suas respostas, aqui neste computador.`,
  // i18n-ok: spoken in its own language
  en: (name) => `Hi, my name is ${name}. This is how I read your replies, right here on this computer.`,
  // i18n-ok: spoken in its own language
  es: (name) => `Hola, me llamo ${name}. Así leo tus respuestas, aquí en este ordenador.`,
  // i18n-ok: spoken in its own language
  fr: (name) => `Bonjour, je m'appelle ${name}. Voici comment je lis vos réponses, ici sur cet ordinateur.`,
  // i18n-ok: spoken in its own language
  it: (name) => `Ciao, mi chiamo ${name}. Ecco come leggo le tue risposte, qui su questo computer.`,
  // i18n-ok: spoken in its own language
  de: (name) => `Hallo, ich heiße ${name}. So lese ich deine Antworten vor, hier auf diesem Computer.`,
};
const BROWSER_SAMPLES: Record<string, string> = {
  // i18n-ok: spoken in its own language
  pt: "Oi! É assim que o navegador lê as suas respostas.",
  // i18n-ok: spoken in its own language
  en: "Hi! This is how the browser reads your replies.",
};
const baseOf = (tag: string) => tag.split(/[-_]/)[0]!.toLowerCase();
const sample = (language: string, name: string) => (SAMPLES[baseOf(language)] ?? SAMPLES.en!)(name);

/** "Português (Brasil)", in the app's language; `inSentence` keeps the language's own case ("português (Brasil)"). */
function languageLabel(tag: string, inSentence = false) {
  try {
    const name = new Intl.DisplayNames([getLocale()], { type: "language" }).of(tag) ?? tag;
    return inSentence ? name : name.charAt(0).toLocaleUpperCase(getLocale()) + name.slice(1);
  } catch {
    return tag;
  }
}

/** The language the replies are read in: the voice settings', else the app's. */
function useReplyLanguage() {
  const { lang } = useVoiceSettings();
  return lang || getLocale();
}

/** The languages listed first, the owner's own: the reply language, then the browser's (Portuguese, then English, after). */
function usePreferredLanguages() {
  const language = useReplyLanguage();
  const browser = typeof navigator !== "undefined" ? (navigator.languages ?? [navigator.language]) : [];
  return preferredLanguages([language, ...browser]);
}

/** Saves a change to the choice, worked out from the settings as they are once earlier saves have landed. */
const saveChoice = (change: (current: Choice) => Choice) =>
  changeSettings((settings) => ({ replyVoices: change(readReplyVoices(settings?.replyVoices)) }));

function useChoice(): Choice {
  const saved = useApp((state) => state.settings?.replyVoices);
  return useMemo(() => readReplyVoices(saved ?? NO_REPLY_VOICES), [saved]);
}

/** Makes it the voice for every bot without its own. */
const chooseDefault = (ref: VoiceRef) => void saveChoice((current) => ({ ...current, voice: ref }));

const DEFAULT = "";
const valueOf = (ref: VoiceRef | undefined) => (!ref ? DEFAULT : ref === "browser" ? "browser" : keyOf(ref));

/** What reads the replies when a bot has no voice of its own: the chosen one, else the first downloaded. */
export function defaultVoice(models: readonly SynthesisModel[], choice: Choice, language: string) {
  if (choice.voice === "browser") return { inUse: "browser" as const, lost: null };
  if (choice.voice) {
    const found = findVoice(models, choice.voice);
    return installed(found) ? { inUse: found, lost: null } : { inUse: "browser" as const, lost: found };
  }
  const first = voicesFor(models, language).find(installed);
  return { inUse: first ?? ("browser" as const), lost: null };
}

/** The round play button at a row's left: a preview of that voice, and Stop while it plays. */
function PreviewButton({
  id,
  name,
  text,
  preview,
  bot,
  disabled,
  lit,
}: {
  id: string;
  name: string;
  text: string;
  preview?: VoiceRef;
  bot?: string;
  disabled?: boolean;
  lit?: boolean;
}) {
  const state = useListen(id);
  const playing = state?.phase === "playing" || state?.phase === "loading";
  return (
    <button
      type="button"
      className="kin-rv-play"
      data-lit={lit ? "" : undefined}
      data-playing={playing ? "" : undefined}
      data-waiting={state?.phase === "loading" ? "" : undefined}
      disabled={disabled}
      aria-label={playing ? t("rv.stopPreview", { name }) : t("rv.play", { name })}
      onClick={() => (playing ? listen().stop() : void listen().play({ id, text, preview, bot, label: name }))}
    >
      {playing ? (
        <SquareIcon size={12} aria-hidden="true" className="kin-icon-solid" />
      ) : (
        <PlayIcon size={22} aria-hidden="true" />
      )}
    </button>
  );
}

function VoiceRow({
  voice,
  now,
  inUse,
  starter,
  onUse,
}: {
  voice: ReplyVoice;
  now: ReplyVoicesState;
  inUse: boolean;
  /** The voice whose download is running for the model, when it is another. */
  starter: string | null;
  onUse: () => void;
}) {
  const install = now.models?.find((model) => model.id === voice.model)?.install ?? voice.install;
  const download = now.downloads[voice.model];
  const removing = !!now.removing[voice.model];
  const ready = install.state === "installed";
  const done = install.downloaded ?? 0;
  const running =
    download?.phase === "downloading" || download?.phase === "verifying" || install.state === "downloading";
  const here = !starter || starter === voice.voice;
  const kind = voice.kind ? t("rv.kind", { kind: voice.kind }) : "";
  let detail: React.ReactNode = (
    <>
      <span className="kin-rv-part">{languageLabel(voice.language)}</span>
      {kind && (
        <>
          {" · "}
          <span className="kin-rv-part">{kind}</span>
        </>
      )}
      {/* The section already says it; a phone keeps the line short */}
      <span className="kin-rv-here"> · {t("rv.onComputer")}</span>
    </>
  );
  let tone: "warn" | "danger" | undefined;
  let end: React.ReactNode = null;
  let meter: React.ReactNode = null;
  if (removing) detail = t("rv.removing");
  else if (ready)
    end = inUse ? (
      <Chip tone="ok" dot>
        {t("rv.inUse")}
      </Chip>
    ) : (
      <span className="kin-rv-actions">
        <Pill variant="soft" onClick={onUse} aria-label={t("rv.useName", { name: voice.name })}>
          {t("rv.use")}
        </Pill>
        <MoreMenu
          label={t("rv.menu", { name: voice.name })}
          items={[
            {
              label: t("rv.remove"),
              icon: <TrashIcon size={15} />,
              danger: true,
              onSelect: () => void removeVoiceModel(voice.model),
            },
          ]}
        />
      </span>
    );
  else if (running && !here) detail = t("rv.comesWith", { name: starter ? nameOf(now, voice.model, starter) : "" });
  else if (running) {
    const verifying = download?.phase === "verifying" || install.state === "verifying";
    const minutes = minutesLeft({ size: install.size, downloaded: done }, download?.rate ?? null);
    detail = verifying
      ? t("rv.verifying")
      : minutes
        ? t("rv.progressLeft", { done: size(done), size: size(install.size), minutes })
        : t("rv.progress", { done: size(done), size: size(install.size) });
    meter = (
      <span className="kin-rv-meter">
        <Meter
          value={install.size ? (done / install.size) * 100 : 0}
          name={t("rv.progress", { done: size(done), size: size(install.size) })}
        />
      </span>
    );
    end = (
      <button
        type="button"
        className="kf-icon-btn"
        aria-label={t("rv.stop")}
        onClick={() => void stopVoiceDownload(voice.model)}
      >
        <XIcon size={15} aria-hidden="true" />
      </button>
    );
  } else if (download?.phase === "failed") {
    detail = t("rv.failed");
    tone = "danger";
    end = (
      <Pill variant="soft" onClick={() => void downloadVoice(voice.model, voice.voice)}>
        <RotateCcwIcon size={14} aria-hidden="true" />
        {t("rv.retry")}
      </Pill>
    );
  } else if (download?.phase === "paused" || done > 0) {
    detail = t("rv.paused", { done: size(done), size: size(install.size) });
    end = (
      <Pill variant="soft" onClick={() => void downloadVoice(voice.model, voice.voice)}>
        <DownloadIcon size={14} aria-hidden="true" />
        {t("rv.continue")}
      </Pill>
    );
  } else
    end = (
      <Pill
        variant="soft"
        aria-label={`${t("rv.download", { size: size(install.size) })} · ${voice.name}`}
        onClick={() => void downloadVoice(voice.model, voice.voice)}
      >
        <DownloadIcon size={14} aria-hidden="true" />
        {/* A phone keeps the size: the arrow says the rest */}
        <span className="kin-rv-word">{t("rv.downloadWord")} · </span>
        {size(install.size)}
      </Pill>
    );
  return (
    <Row
      data-rv-voice={voice.key}
      data-rv-state={
        removing
          ? "removing"
          : ready
            ? inUse
              ? "in-use"
              : "ready"
            : running
              ? "downloading"
              : (download?.phase ?? "downloadable")
      }
      className="kin-rv-row"
      data-in-use={inUse ? "" : undefined}
      lead={
        <PreviewButton
          id={`rv:${voice.key}`}
          name={voice.name}
          text={sample(voice.language, voice.name)}
          preview={{ model: voice.model, voice: voice.voice }}
          disabled={!ready}
          lit={inUse}
        />
      }
      title={voice.name}
      detail={detail}
      detailTone={tone}
      end={end}
    >
      {meter}
    </Row>
  );
}

function nameOf(now: ReplyVoicesState, model: string, voice: string) {
  const found = findVoice(now.models ?? [], { model, voice });
  return found?.name ?? voice;
}

function BrowserRow({ inUse, onUse, language }: { inUse: boolean; onUse: () => void; language: string }) {
  const name = t("rv.browser");
  return (
    <Row
      data-rv-voice="browser"
      data-rv-state={inUse ? "in-use" : "ready"}
      className="kin-rv-row"
      data-in-use={inUse ? "" : undefined}
      lead={
        <PreviewButton
          id="rv:browser"
          name={name}
          text={BROWSER_SAMPLES[baseOf(language)] ?? BROWSER_SAMPLES.en!}
          preview="browser"
          lit={inUse}
        />
      }
      title={name}
      detail={t("rv.browserText")}
      end={
        inUse ? (
          <Chip tone="ok" dot>
            {t("rv.inUse")}
          </Chip>
        ) : (
          <Pill variant="soft" onClick={onUse} aria-label={t("rv.useName", { name })}>
            <CheckIcon size={14} aria-hidden="true" />
            {t("rv.use")}
          </Pill>
        )
      }
    />
  );
}

export function ReplyVoicesSection() {
  const now = useReplyVoices();
  const choice = useChoice();
  const language = useReplyLanguage();
  const preferred = usePreferredLanguages();
  const [all, setAll] = useState(false);
  const hit = useRowMatch("voice.reply-voices");
  const models = now.models ?? [];
  // Every language T3 reads, the owner's first: a Portuguese voice is never hidden behind an English app or browser
  const voices = voiceList(models, preferred);
  const { inUse, lost } = defaultVoice(models, choice, language);
  const anyDownload = Object.keys(now.downloads).length > 0;
  const empty = !now.problem && !voices.some(installed) && !anyDownload && !lost;
  const offer = voices.find((voice) => voice.small) ?? voices[0];
  // T3 has no voice in the owner's language: the browser's reads it, and the section says so
  const noLocal = !now.problem && !!now.models && !voices.some((voice) => speaks(voice, language));
  const inUseKey = inUse === "browser" ? null : inUse.key;
  const shown = all ? voices : voices.filter((voice, index) => index < FIRST_ROWS || voice.key === inUseKey);
  const hidden = voices.length - shown.length;
  const starterOf = (model: string) => now.downloads[model]?.voice ?? null;

  return (
    <section
      aria-label={t("rv.title")}
      data-setting="voice.reply-voices"
      data-match={hit || undefined}
      className="kf-section kin-rv"
    >
      <SectionHead title={t("rv.title")} hint={t("rv.subtitle")} />
      <Loading loading={now.loading} label={t("rv.loading")} skeleton={<BoneRows rows={4} lead="face" end={96} />}>
        <div className="flex flex-col gap-3">
          {now.problem === "unsupported" && (
            <Note tone="info" icon={<Volume2Icon size={16} />}>
              {t("rv.unsupported")}
            </Note>
          )}
          {now.problem === "down" && (
            <Note
              tone="warn"
              title={t("rv.down.title")}
              action={
                <Pill variant="soft" onClick={() => void refreshVoices()}>
                  {t("rv.retry")}
                </Pill>
              }
            >
              {t("rv.down.text")}
            </Note>
          )}
          {noLocal && (
            <Note tone="info" data-rv-no-language={language} icon={<Volume2Icon size={16} />}>
              {t("rv.noLanguage", { language: languageLabel(language, true) })}
            </Note>
          )}
          {lost && (
            <Note
              tone="warn"
              data-rv-lost={lost.key}
              title={t("rv.lost.title", { name: lost.name })}
              icon={<Volume2Icon size={16} />}
              action={
                <Pill variant="soft" onClick={() => void downloadVoice(lost.model, lost.voice)}>
                  {t("rv.lost.download")}
                </Pill>
              }
            >
              {t("rv.lost.text")}
            </Note>
          )}
          {empty && offer && (
            <DictationScene
              className="kin-rv-scene"
              title={t("rv.empty.title")}
              text={t("rv.empty.text")}
              action={
                <div className="flex flex-wrap justify-center gap-2">
                  <Pill onClick={() => void downloadVoice(offer.model, offer.voice)}>
                    <DownloadIcon size={14} aria-hidden="true" />
                    {t("rv.downloadName", { name: offer.name, size: size(offer.install.size) })}
                  </Pill>
                  <Pill
                    variant="soft"
                    onClick={() =>
                      void listen().play({
                        id: "rv:browser",
                        text: BROWSER_SAMPLES[baseOf(language)] ?? BROWSER_SAMPLES.en!,
                        preview: "browser",
                      })
                    }
                  >
                    {t("rv.empty.browser")}
                  </Pill>
                </div>
              }
            />
          )}
          <Rows className="kin-rv-list">
            {now.problem === null &&
              shown.map((voice) => (
                <VoiceRow
                  key={voice.key}
                  voice={voice}
                  now={now}
                  inUse={inUse !== "browser" && inUse.key === voice.key}
                  starter={starterOf(voice.model)}
                  onUse={() => chooseDefault({ model: voice.model, voice: voice.voice })}
                />
              ))}
            {now.problem === null && voices.length > FIRST_ROWS && (
              <button type="button" className="kin-rv-more" onClick={() => setAll((value) => !value)}>
                {all ? t("rv.fewer") : t("rv.more", { count: hidden })}
              </button>
            )}
            <BrowserRow inUse={inUse === "browser"} onUse={() => chooseDefault("browser")} language={language} />
          </Rows>
        </div>
      </Loading>
    </section>
  );
}

export function BotVoicesSection() {
  const now = useReplyVoices();
  const choice = useChoice();
  const language = useReplyLanguage();
  const preferred = usePreferredLanguages();
  const bots = useApp((state) => state.bots);
  const hit = useRowMatch("voice.bot-voices");
  const [picked, setPicked] = useState<Record<string, string>>({});
  const shown = useMemo(
    () =>
      Object.values(bots)
        .filter((bot) => !bot.hidden)
        .toSorted((a, b) => Number(b.primary) - Number(a.primary) || a.name.localeCompare(b.name)),
    [bots],
  );
  if (!shown.length) return null;
  const models = now.models ?? [];
  const ready = now.problem ? [] : voiceList(models, preferred).filter(installed);
  const refOf = (value: string): VoiceRef | null => {
    if (value === DEFAULT) return null;
    if (value === "browser") return "browser";
    const found = ready.find((voice) => voice.key === value);
    return found ? { model: found.model, voice: found.voice } : null;
  };
  const choose = (slug: string, value: string) => {
    setPicked((current) => ({ ...current, [slug]: value }));
    const ref = refOf(value);
    // What was picked shows until the save lands; then the saved choice does (a failed save puts it back).
    void saveChoice((current) => {
      const own = { ...current.bots };
      if (ref) own[slug] = ref;
      else delete own[slug];
      return { ...current, bots: own };
    }).finally(() =>
      setPicked((current) => {
        const next = { ...current };
        delete next[slug];
        return next;
      }),
    );
  };
  return (
    <section
      aria-label={t("rv.bots.title")}
      data-setting="voice.bot-voices"
      data-match={hit || undefined}
      className="kf-section kin-rv"
    >
      <SectionHead title={t("rv.bots.title")} />
      <Rows className="kin-rv-list">
        {shown.map((bot) => {
          const own = choice.bots[bot.slug];
          const ownVoice = own && own !== "browser" ? own : null;
          const lostVoice = ownVoice ? findVoice(models, ownVoice) : null;
          const lost = !!ownVoice && !now.loading && !installed(lostVoice);
          const options: (readonly [string, string])[] = [
            [DEFAULT, t("rv.bots.same")],
            ...ready.map((voice) => [voice.key, `${voice.name} · ${languageLabel(voice.language)}`] as const),
            ...(lost && ownVoice ? [[keyOf(ownVoice), lostVoice?.name ?? ownVoice.voice] as const] : []),
            ["browser", t("rv.browser")],
          ];
          const value = picked[bot.slug] ?? valueOf(own);
          return (
            <Row
              key={bot.slug}
              data-rv-bot={bot.slug}
              className="kin-rv-row"
              lead={<Avatar shape={bot.shape} color={bot.color} picture={bot.avatarImage} size={36} state="idle" />}
              title={bot.name}
              detail={lost ? t("rv.bots.lost", { voice: lostVoice?.name ?? ownVoice?.voice ?? "" }) : undefined}
              detailTone={lost ? "warn" : undefined}
              end={
                <span className="kin-rv-actions">
                  <PreviewButton
                    id={`rv-bot:${bot.slug}`}
                    name={bot.name}
                    text={sample(language, bot.name)}
                    bot={bot.slug}
                  />
                  <Select
                    label={t("rv.bots.label", { name: bot.name })}
                    value={value}
                    options={options}
                    onChange={(next) => choose(bot.slug, next)}
                  />
                </span>
              }
            />
          );
        })}
      </Rows>
    </section>
  );
}
