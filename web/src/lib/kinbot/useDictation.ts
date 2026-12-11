// The mic of a composer. The ways dictation can run, tried in this order:
//   1. an OpenAI-compatible service set up in Settings › Voice (#75): the page records, the gateway sends the recording
//      with a language and a prompt that keep the English terms. Until it works (offline, or it failed a moment ago)
//      dictation falls back to this device, with a note;
//   2. a hosted model chosen in Settings (OpenAI streams as you speak, Gemini transcribes the recording);
//   3. T3 Code's transcription of a recording;
//   4. the browser's own recognition, set up for the chosen mode (lib/kinbot/dictation.ts).
// Tapping again stops; typing or sending while it listens wins, so it never overwrites the draft. While it runs the hook
// reports `live` (the words heard so far, the terms marked, the clock) and `notice` (no microphone, a fallback, an error)
// for DictationPanel to draw above the composer.
import { useEffect, useRef, useState } from "react";
import type { DictationMode, Segment } from "../../../../shared/voice.mts";
import { cloudTranscription, PROVIDER_LABELS, transcribeInCloud } from "../cloudSpeech";
import { startLiveDictation, type LiveDictation } from "../cloudLive";
import {
  appendDictation,
  dictationEngine,
  speechLanguage,
  speechProblem,
  speechStatus,
  SPEECH_SAMPLE_RATE,
  startRecording,
  transcribe,
  type Recording,
} from "../t3Speech";
import { readVoiceSettings, requestMicrophone } from "../voiceChat";
import { toast, useApp } from "../../store";
import { useVoiceSettings } from "../../components/VoiceDock";
import {
  heardFrom,
  liveSegments,
  microphonePermission,
  micNotice,
  NO_MIC,
  dictationSetup,
  onRecognition,
  setupRecognition,
  type DictationNotice,
} from "./dictation";
import { hearBesideRecognition } from "./micLevel";
import { replyTerms } from "./replyContext";
import { readVoicePrefs, useVoicePrefs } from "./voicePrefs";
import { fixTerms } from "../../../../shared/voice.mts";
import {
  clearServiceFailure,
  noteServiceFailure,
  serviceFailureNow,
  transcribeWithService,
  voiceServiceApi,
} from "./voiceService";
import { t } from "../i18n.ts";

/** `undo`: the draft as it was before the words that were dictated. `close`: what else the microphone opened. */
type Handle = { stop: () => void; abort: () => void; undo?: () => void; close?: () => void };
type Setup = ReturnType<typeof dictationSetup>;
export type DictationLive = {
  engine: "device" | "service" | "cloud" | "t3";
  seconds: number;
  text: string;
  segments: Segment[];
  label: string;
};

/** The service, when it is on and answering; otherwise why not (a note), or nothing when it isn't set up. */
async function serviceOrNote(): Promise<"use" | DictationNotice | null> {
  const status = await voiceServiceApi.get().catch(() => null);
  if (!status?.enabled) return null;
  if (typeof navigator !== "undefined" && navigator.onLine === false)
    return {
      kind: "fallback",
      text: t("dict.offlineService"),
    };
  const broken = serviceFailureNow();
  if (broken)
    return {
      kind: "fallback",
      text: t("dict.serviceBroken", { reason: broken }),
    };
  return "use";
}

export function useDictation({
  getText,
  setText,
  threadId,
}: {
  getText: () => string;
  setText: (text: string) => void;
  /** The chat whose recent replies' words dictation should keep as the bot spelled them. */
  threadId?: string | null;
}) {
  const t3Voice = useApp((state) => state.runtimeFeatures.voiceTranscription);
  const prefs = useVoicePrefs();
  const voiceSettings = useVoiceSettings();
  const [listening, setListening] = useState(false);
  const [transcribing, setTranscribing] = useState(false);
  const [live, setLive] = useState<DictationLive | null>(null);
  const [notice, setNotice] = useState<DictationNotice | null>(null);
  const active = useRef<Handle | null>(null);
  const starting = useRef(false);
  const mounted = useRef(true);
  const clock = useRef<ReturnType<typeof setInterval> | null>(null);
  const latest = useRef({ getText, setText, threadId });
  useEffect(() => {
    latest.current = { getText, setText, threadId };
  });
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      if (clock.current) clearInterval(clock.current);
      active.current?.abort();
      active.current = null;
    };
  }, []);

  const stopClock = () => {
    if (clock.current) clearInterval(clock.current);
    clock.current = null;
  };
  /** The live bar opens with the clock running; `hear` puts the words in as they come. */
  const openLive = (engine: DictationLive["engine"], label: string) => {
    stopClock();
    if (!mounted.current) return;
    setLive({ engine, seconds: 0, text: "", segments: [], label });
    clock.current = setInterval(() => setLive((now) => (now ? { ...now, seconds: now.seconds + 1 } : now)), 1000);
  };
  const hear = (text: string, mode: DictationMode, context: readonly string[]) =>
    mounted.current && setLive((now) => (now ? { ...now, text, segments: liveSegments(text, mode, context) } : now));
  const done = (handle: Handle) => {
    handle.close?.();
    if (active.current === handle) active.current = null;
    stopClock();
    if (mounted.current) {
      setListening(false);
      setLive(null);
    }
  };
  const say = (next: DictationNotice | null) => mounted.current && setNotice(next);

  /** Records until the second tap, then a service, T3 Code or a hosted model transcribes it and the text joins the draft. */
  const recorded = async (
    { lang, label }: Setup,
    engine: DictationLive["engine"],
    run: (pcm: Float32Array) => Promise<string>,
    failure: string,
    onFail?: (message: string) => void,
  ) => {
    const problem = await requestMicrophone();
    if (problem) return say(micNotice(problem));
    let finished = false;
    let recording: Recording | null = null;
    const finish = async () => {
      if (finished) return;
      finished = true;
      done(handle);
      if (mounted.current) setTranscribing(true);
      try {
        const pcm = await recording!.stop();
        const spoken = pcm.length < SPEECH_SAMPLE_RATE / 4 ? "" : await run(pcm);
        if (!spoken) return toast(t("dict.heardNothing", { lang }));
        latest.current.setText(appendDictation(latest.current.getText(), spoken, lang));
      } catch (error) {
        const message = error instanceof Error && error.message ? error.message : failure;
        // A service that failed explains itself in its note; the others toast.
        if (onFail) onFail(message);
        else toast(message);
      } finally {
        if (mounted.current) setTranscribing(false);
      }
    };
    const handle: Handle = {
      stop: () => void finish(),
      abort: () => {
        finished = true;
        recording?.cancel();
      },
    };
    try {
      recording = await startRecording(() => void finish());
    } catch (error) {
      return toast(t("dict.startFailed", { reason: error instanceof Error ? error.message : String(error) }));
    }
    if (!mounted.current) return recording.cancel();
    active.current = handle;
    setListening(true);
    openLive(engine, label);
  };

  /** Streams to OpenAI through the gateway; the text lands in the draft while you speak. */
  const streamed = async ({ lang, mode, label }: Setup, context: readonly string[]) => {
    const problem = await requestMicrophone();
    if (problem) return say(micNotice(problem));
    if (!mounted.current) return;
    const base = latest.current.getText();
    let written = base;
    let session: LiveDictation | null = null;
    const handle: Handle = {
      stop: () => {
        setTranscribing(true);
        session?.stop();
      },
      abort: () => session?.cancel(),
      undo: () => latest.current.getText() === written && latest.current.setText(base),
    };
    try {
      session = await startLiveDictation({
        lang,
        onText: (spoken) => {
          if (latest.current.getText() !== written) return void session?.stop();
          const fixed = mode === "mixed" ? fixTerms(spoken, context) : spoken;
          written = appendDictation(base, fixed, lang);
          latest.current.setText(written);
          hear(fixed, mode, context);
        },
        onError: (message) => toast(message),
        onLimit: () => toast(t("dict.limit")),
        onEnd: () => {
          done(handle);
          if (mounted.current) setTranscribing(false);
        },
      });
    } catch (error) {
      return toast(t("dict.startFailed", { reason: error instanceof Error ? error.message : String(error) }));
    }
    if (!mounted.current) return session.cancel();
    active.current = handle;
    setListening(true);
    openLive("cloud", label);
  };

  const start = async () => {
    const Recognition = (window as any).SpeechRecognition ?? (window as any).webkitSpeechRecognition;
    const setup = dictationSetup(readVoicePrefs().dictation, readVoiceSettings().lang, navigator.language);
    const { mode, lang } = setup;
    const context = replyTerms(latest.current.threadId);
    say(null);
    if ((await microphonePermission()) === "denied") return say(NO_MIC);

    // 1. The service from Settings › Voice, when it works.
    const service = globalThis.MediaRecorder ? await serviceOrNote() : null;
    if (service === "use")
      return recorded(
        setup,
        "service",
        async (pcm) => {
          const text = await transcribeWithService(pcm, mode, context, setup.other ? lang : undefined);
          clearServiceFailure();
          return text;
        },
        t("dict.serviceFailed"),
        (message) => {
          noteServiceFailure(message);
          say({
            kind: "fallback",
            text: t("dict.serviceNext", { reason: message }),
          });
        },
      );
    if (service) say(service);

    // 2. A hosted model, when chosen in Settings, wins over the browser and T3.
    const cloud = globalThis.MediaRecorder ? await cloudTranscription().catch(() => null) : null;
    if (cloud?.provider === "openai") return streamed(setup, context);
    if (cloud?.provider)
      return recorded(
        setup,
        "cloud",
        async (pcm) => fixTerms(await transcribeInCloud(pcm, lang), mode === "mixed" ? context : []),
        t("dict.cloudFailed", { provider: PROVIDER_LABELS[cloud.provider] }),
      );

    // 3. T3 Code, then 4. the browser.
    const engine = dictationEngine({
      browser: !!Recognition,
      t3: t3Voice && !!globalThis.MediaRecorder,
      preferT3: readVoiceSettings().t3,
    });
    if (!engine) return say({ kind: "error", text: t("dict.noBrowser") });
    if (engine === "t3") {
      const language = speechLanguage(lang);
      const problem = await speechStatus().then(
        (status) => speechProblem(status, language),
        () => t("dict.t3Unreachable"),
      );
      if (!problem)
        return recorded(
          setup,
          "t3",
          async (pcm) =>
            mode === "mixed" ? fixTerms(await transcribe(pcm, language), context) : transcribe(pcm, language),
          t("dict.t3Failed"),
        );
      if (!Recognition) return toast(problem);
      toast(t("dict.usingBrowser", { problem }));
    }
    const problem = await requestMicrophone();
    if (problem) return say(micNotice(problem));
    if (!mounted.current) return;
    const recognition = new Recognition();
    let closed = false;
    let deaf: (() => void) | null = null;
    const handle: Handle = {
      stop: () => recognition.stop?.(),
      abort: () => recognition.abort?.(),
      undo: () => latest.current.getText() === written && latest.current.setText(base),
      close: () => {
        closed = true;
        deaf?.();
      },
    };
    active.current = handle;
    setupRecognition(recognition, { lang, mode, context });
    const base = latest.current.getText();
    let written = base;
    let heard = "";
    onRecognition(recognition, "result", (event: any) => {
      if (latest.current.getText() !== written) {
        done(handle);
        return recognition.abort?.();
      }
      heard = heardFrom(event.results, mode, context);
      if (heard) {
        written = appendDictation(base, heard, lang);
        latest.current.setText(written);
        hear(heard, mode, context);
      }
    });
    onRecognition(recognition, "error", (event: any) => {
      if (event.error === "not-allowed" || event.error === "service-not-allowed") say(NO_MIC);
      else if (event.error === "network")
        say({
          kind: "error",
          text: t("dict.needsNetwork"),
        });
      else if (event.error === "language-not-supported")
        say({
          kind: "error",
          text: t("dict.noLanguage", { lang }),
        });
      else if (event.error !== "no-speech" && event.error !== "aborted")
        toast(t("dict.voiceError", { error: event.error }));
      else if (event.error === "no-speech" && !heard) toast(t("dict.heardNothing", { lang }));
    });
    onRecognition(recognition, "end", () => done(handle));
    setListening(true);
    openLive("device", setup.label);
    void hearBesideRecognition().then((stop) => {
      deaf = stop;
      if (closed) stop();
    });
    try {
      recognition.start();
    } catch (error) {
      done(handle);
      toast(t("dict.startFailed", { reason: error instanceof Error ? error.message : String(error) }));
    }
  };

  const toggle = async () => {
    if (transcribing || starting.current) return;
    if (listening && active.current) {
      active.current.stop();
      active.current = null;
      setListening(false);
      stopClock();
      setLive(null);
      return;
    }
    // Checking the service, T3 and the microphone takes a moment; a second tap then must not start another recording.
    starting.current = true;
    try {
      await start();
    } finally {
      starting.current = false;
    }
  };

  /** Stop listening and take back what was dictated: the draft is as it was before. */
  const cancel = () => {
    const handle = active.current;
    if (!handle) return;
    handle.abort();
    handle.undo?.();
    done(handle);
  };

  /** What the microphone listens in, for the button's name: "Português + English". */
  const label = dictationSetup(prefs.dictation, voiceSettings.lang, navigator.language).label;
  return { listening, transcribing, toggle, cancel, live, notice, label, dismissNotice: () => say(null) };
}
