// (#298) Who writes down a voice message, or an audio the phone shared: the same ways dictation records with
// (lib/kinbot/useDictation.ts), in its order. The person's own service when it is on and answering; a hosted model chosen
// in Settings; T3 Code's speech model on this computer (the audio never leaves it). The browser's recogniser listens only
// live, so it can't write down a recording: with none of the others the message says how to get one.
import { fixTerms } from "../../../../shared/voice.mts";
import { cloudTranscription, transcribeInCloud } from "../cloudSpeech";
import { speechLanguage, speechProblem, speechStatus, SPEECH_SAMPLE_RATE, toSpeechPcm, transcribe } from "../t3Speech";
import { readVoiceSettings } from "../voiceChat";
import { useApp } from "../../store";
import { t } from "../i18n";
import { dictationSetup } from "./dictation";
import { replyTerms } from "./replyContext";
import { speechHints } from "./useDictation";
import { activeModel, prepare, refresh, voiceModelsNow } from "./useVoiceModels";
import { speaks } from "./voiceModels";
import { readVoicePrefs } from "./voicePrefs";
import {
  clearServiceFailure,
  noteServiceFailure,
  serviceFailureNow,
  transcribeWithService,
  voiceServiceApi,
} from "./voiceService";
import type { VoiceVia } from "./voiceNote";

export type Transcriber = { via: VoiceVia; run: (pcm: Float32Array) => Promise<string> };

/** Nothing on this device can write down a recording, and what to do about it. */
export class NoTranscriber extends Error {}
/** The recording had no words in it. */
export class NothingHeard extends Error {}

export async function recordingTranscriber(threadId?: string | null): Promise<Transcriber> {
  const setup = dictationSetup(readVoicePrefs().dictation, readVoiceSettings().lang, navigator.language);
  const { mode, lang } = setup;
  const context = replyTerms(threadId);
  const keep = (text: string) => (mode === "mixed" ? fixTerms(text, context) : text);

  const service = await voiceServiceApi.get().catch(() => null);
  if (service?.enabled && navigator.onLine !== false && !serviceFailureNow())
    return {
      via: "service",
      run: async (pcm) => {
        try {
          const text = await transcribeWithService(pcm, mode, context, setup.other ? lang : undefined);
          clearServiceFailure();
          return text;
        } catch (error) {
          noteServiceFailure(error instanceof Error ? error.message : String(error));
          throw error;
        }
      },
    };

  const cloud = await cloudTranscription().catch(() => null);
  if (cloud?.provider) return { via: "cloud", run: async (pcm) => keep(await transcribeInCloud(pcm, lang)) };

  if (!useApp.getState().runtimeFeatures.voiceTranscription) throw new NoTranscriber(t("vn.noWay"));
  const language = speechLanguage(lang);
  await refresh();
  const local = await voiceModelsNow();
  if (local.problem === null && local.models) {
    const model = activeModel(local);
    if (!model) throw new NoTranscriber(t("vn.noModel"));
    if (!speaks(model, language)) throw new NoTranscriber(t("vn.noLanguage", { name: model.name }));
    if (local.status?.modelLoadState === "unloaded") void prepare();
    const hints = speechHints(context);
    return { via: "local", run: async (pcm) => keep(await transcribe(pcm, language, hints)) };
  }
  // T3 older than 0.1.16: one model, no list.
  const problem = await speechStatus().then(
    (status) => speechProblem(status, language),
    () => t("dict.t3Unreachable"),
  );
  if (problem) throw new NoTranscriber(problem);
  return { via: "local", run: async (pcm) => keep(await transcribe(pcm, language)) };
}

/** The words of a recording or an audio file, and how long it is. A quarter of a second or less is nothing. */
export async function writeDown(audio: Blob, transcriber: Transcriber): Promise<{ text: string; seconds: number }> {
  const pcm = await toSpeechPcm(audio).catch(() => {
    throw new Error(t("vn.unreadable"));
  });
  if (pcm.length < SPEECH_SAMPLE_RATE / 4) throw new NothingHeard(t("vn.nothingHeard"));
  const text = (await transcriber.run(pcm)).trim();
  if (!text) throw new NothingHeard(t("vn.nothingHeard"));
  return { text, seconds: Math.round(pcm.length / SPEECH_SAMPLE_RATE) };
}
