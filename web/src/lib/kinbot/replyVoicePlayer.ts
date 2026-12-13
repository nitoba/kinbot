// (#304) T3's local voices, played in the page: the bot's voice (Settings › Voice) reads a reply through the gateway's
// /t3 door to T3 on the same computer, as MP3 made while it plays. Used by Listen (lib/kinbot/listen.ts, set once at the
// app's start) and by the voice call (VoiceDock), which falls back to the browser's voice the same way.
import { readReplyVoices } from "../../../../shared/reply-voices.mts";
import { useApp } from "../../store";
import { browserSpeak, type VoiceSettings } from "../voiceChat";
import { replyLanguage, setLocalSpeech, type LocalSpeech, type LocalTrack } from "./listen";
import { audioUrl, findVoice, installed, pickVoice, replyVoicesApi, type ReplyVoice } from "./replyVoices";
import { replyVoicesNow } from "./useReplyVoices";

/** One reply as an <audio> that streams from T3. */
function audioTrack(url: string, name: string): LocalTrack {
  const audio = new Audio();
  audio.preload = "auto";
  let stopped = false;
  return {
    name,
    start(on) {
      let started = false;
      audio.addEventListener("playing", () => {
        if (!started && !stopped) {
          started = true;
          on("start");
        }
      });
      audio.addEventListener("ended", () => !stopped && on("end"));
      audio.addEventListener("error", () => !stopped && on("error"));
      audio.src = url;
      audio.play().catch(() => !stopped && on("error"));
    },
    position: () => audio.currentTime || 0,
    duration: () => (Number.isFinite(audio.duration) && audio.duration > 0 ? audio.duration : null),
    stop() {
      stopped = true;
      audio.pause();
      audio.removeAttribute("src");
      audio.load();
    },
  };
}

/** Asks T3 to read `text` with `voice`, and gives its track. */
export async function voiceTrack(voice: ReplyVoice, text: string, rate: number, language = voice.language) {
  const token = await replyVoicesApi.stream({ text, model: voice.model, voice: voice.voice, speed: rate, language });
  return audioTrack(audioUrl(token), voice.name);
}

export const localSpeech: LocalSpeech = {
  async open({ text, lang, bot, rate, voice }) {
    if (voice === "browser") return null;
    const now = await replyVoicesNow();
    if (now.problem || !now.models) return null;
    if (voice) {
      // A preview: that voice, in its own language.
      const found = findVoice(now.models, voice);
      return installed(found) ? voiceTrack(found, text, rate) : null;
    }
    const pick = pickVoice(now.models, readReplyVoices(useApp.getState().settings?.replyVoices), bot, lang);
    if (pick.kind !== "local") return null;
    return voiceTrack(pick.voice, text, rate, lang);
  },
};

/** Listen reads with the local voices from here on. */
export function installReplyVoices() {
  setLocalSpeech(localSpeech);
}

/** The voice call's speech: the bot's local voice, else the browser's. Returns a cancel. */
export function replySpeak(bot: string | null, settings: () => VoiceSettings, text: string, done: () => void) {
  let cancelled = false;
  let cancel: (() => void) | null = null;
  const browser = () => {
    if (!cancelled) cancel = browserSpeak(settings, text, done);
  };
  const spoken = text; // the call hands over speakable text already
  const current = settings();
  const lang = replyLanguage(spoken, current, typeof navigator !== "undefined" ? navigator.language : "en-US");
  void localSpeech
    .open({ text: spoken, lang, bot, rate: current.rate })
    .catch(() => null)
    .then((track) => {
      if (cancelled) return track?.stop();
      if (!track) return browser();
      let started = false;
      cancel = () => track.stop();
      track.start((event) => {
        if (cancelled) return;
        if (event === "start") started = true;
        else if (event === "end") done();
        else if (started) done();
        else {
          track.stop();
          browser();
        }
      });
    });
  return () => {
    cancelled = true;
    cancel?.();
  };
}
