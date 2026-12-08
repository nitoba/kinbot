// fork: the mic of a room's composer (frame 03). The same three ways Chat.tsx dictates, in one hook that only needs the
// draft's text and a way to set it: a hosted model chosen in Settings (OpenAI streams as you speak, Gemini transcribes the
// recording), T3 Code's transcription of a recording, or the browser's own recognition. Tapping again stops; typing or
// sending while it listens wins, so it never overwrites the draft.
import { useEffect, useRef, useState } from "react";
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
import { readVoiceSettings, requestMicrophone, voiceLang } from "../voiceChat";
import { toast, useApp } from "../../store";

type Handle = { stop: () => void; abort: () => void };

export function useDictation({ getText, setText }: { getText: () => string; setText: (text: string) => void }) {
  const t3Voice = useApp((state) => state.runtimeFeatures.voiceTranscription);
  const [listening, setListening] = useState(false);
  const [transcribing, setTranscribing] = useState(false);
  const active = useRef<Handle | null>(null);
  const starting = useRef(false);
  const mounted = useRef(true);
  const latest = useRef({ getText, setText });
  useEffect(() => {
    latest.current = { getText, setText };
  });
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      active.current?.abort();
      active.current = null;
    };
  }, []);
  const done = (handle: Handle) => {
    if (active.current === handle) active.current = null;
    if (mounted.current) setListening(false);
  };

  /** Records until the second tap, then T3 Code or a hosted model transcribes it and the text joins the draft. */
  const recorded = async (lang: string, run: (pcm: Float32Array) => Promise<string>, failure: string) => {
    const problem = await requestMicrophone();
    if (problem) return toast(problem);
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
        if (!spoken) return toast(`Didn't hear anything (${lang})`);
        latest.current.setText(appendDictation(latest.current.getText(), spoken, lang));
      } catch (error) {
        toast(error instanceof Error && error.message ? error.message : failure);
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
      return toast(`Could not start voice input: ${error instanceof Error ? error.message : error}`);
    }
    if (!mounted.current) return recording.cancel();
    active.current = handle;
    setListening(true);
  };

  /** Streams to OpenAI through the gateway; the text lands in the draft while you speak. */
  const live = async (lang: string) => {
    const problem = await requestMicrophone();
    if (problem) return toast(problem);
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
    };
    try {
      session = await startLiveDictation({
        lang,
        onText: (spoken) => {
          if (latest.current.getText() !== written) return void session?.stop();
          written = appendDictation(base, spoken, lang);
          latest.current.setText(written);
        },
        onError: (message) => toast(message),
        onLimit: () => toast("Dictation stopped after 5 minutes."),
        onEnd: () => {
          done(handle);
          if (mounted.current) setTranscribing(false);
        },
      });
    } catch (error) {
      return toast(`Could not start voice input: ${error instanceof Error ? error.message : error}`);
    }
    if (!mounted.current) return session.cancel();
    active.current = handle;
    setListening(true);
  };

  const start = async () => {
    const Recognition = (window as any).SpeechRecognition ?? (window as any).webkitSpeechRecognition;
    const lang = voiceLang(readVoiceSettings());
    // A hosted model, when chosen in Settings, wins over the browser and T3.
    const cloud = globalThis.MediaRecorder ? await cloudTranscription().catch(() => null) : null;
    if (cloud?.provider === "openai") return live(lang);
    if (cloud?.provider)
      return recorded(
        lang,
        (pcm) => transcribeInCloud(pcm, lang),
        `${PROVIDER_LABELS[cloud.provider]} couldn't transcribe that.`,
      );
    const engine = dictationEngine({
      browser: !!Recognition,
      t3: t3Voice && !!globalThis.MediaRecorder,
      preferT3: readVoiceSettings().t3,
    });
    if (!engine) return toast("Voice input isn't available in this browser");
    if (engine === "t3") {
      const language = speechLanguage(lang);
      const problem = await speechStatus().then(
        (status) => speechProblem(status, language),
        () => "Couldn't reach T3 Code's transcription.",
      );
      if (!problem) return recorded(lang, (pcm) => transcribe(pcm, language), "T3 Code couldn't transcribe that.");
      if (!Recognition) return toast(problem);
      toast(`${problem} Using the browser's voice input.`);
    }
    const problem = await requestMicrophone();
    if (problem) return toast(problem);
    if (!mounted.current) return;
    const recognition = new Recognition();
    const handle: Handle = { stop: () => recognition.stop?.(), abort: () => recognition.abort?.() };
    active.current = handle;
    recognition.continuous = false;
    recognition.interimResults = true;
    recognition.lang = lang;
    const base = latest.current.getText();
    let written = base;
    let heard = "";
    recognition.addEventListener("result", (event: any) => {
      if (latest.current.getText() !== written) {
        done(handle);
        return recognition.abort?.();
      }
      heard = Array.from(event.results ?? [])
        .map((result: any) => result[0]?.transcript || "")
        .join(" ")
        .trim();
      if (heard) {
        written = appendDictation(base, heard, lang);
        latest.current.setText(written);
      }
    });
    recognition.addEventListener("error", (event: any) => {
      if (event.error !== "no-speech" && event.error !== "aborted") toast(`Voice input error: ${event.error}`);
      else if (event.error === "no-speech" && !heard) toast(`Didn't hear anything (${lang})`);
    });
    recognition.addEventListener("end", () => done(handle));
    setListening(true);
    try {
      recognition.start();
    } catch (error) {
      done(handle);
      toast(`Could not start voice input: ${error instanceof Error ? error.message : error}`);
    }
  };

  const toggle = async () => {
    if (transcribing || starting.current) return;
    if (listening && active.current) {
      active.current.stop();
      active.current = null;
      setListening(false);
      return;
    }
    // Checking T3 and the microphone takes a moment; a second tap then must not start another recording.
    starting.current = true;
    try {
      await start();
    } finally {
      starting.current = false;
    }
  };

  return { listening, transcribing, toggle };
}
