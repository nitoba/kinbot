// (#298) A voice message on its way. It shows in the conversation at once, the audio playable, while it is written down on
// this computer and sent; T3's own copy of the message takes its place when it arrives. If it can't be written down it
// stays, unsent, with what went wrong and Try again: the bot never gets an audio it can't read. Kept in memory only: a
// recording that never went out is gone with the page, as a draft's recording would be.
import { useSyncExternalStore } from "react";
import { botMainThreadKey, sendMessage, threadTarget, uploadAttachment, useApp, type Attachment } from "../../store";
import type { Bot } from "../types";
import { t } from "../i18n";
import { readVoicePrefs, type SendAs } from "./voicePrefs";
import { recordingTranscriber, writeDown } from "./voiceTranscribe";
import { withVoiceNote, type VoiceVia } from "./voiceNote";

export type VoicePhase = "writing" | "sending" | "sent" | "failed";
export type PendingVoice = {
  /** Also the message's id in T3. */
  id: string;
  threadId: string;
  slug: string;
  blob: Blob;
  /** The recording, to play before T3 has it. */
  url: string;
  seconds: number;
  sendAs: SendAs;
  phase: VoicePhase;
  problem?: string;
  transcript?: string;
  via?: VoiceVia;
  uploaded?: Attachment;
};

let pending: readonly PendingVoice[] = [];
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((listener) => listener());
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};
const update = (id: string, patch: Partial<PendingVoice>) => {
  pending = pending.map((voice) => (voice.id === id ? { ...voice, ...patch } : voice));
  emit();
};
const find = (id: string) => pending.find((voice) => voice.id === id);

/** The audio's file name in the chat and in T3: "Voice message 14-32.webm". */
export function voiceFileName(type: string, at = new Date()) {
  const extension = type.includes("mp4") ? "m4a" : type.includes("ogg") ? "ogg" : "webm";
  const time = `${String(at.getHours()).padStart(2, "0")}-${String(at.getMinutes()).padStart(2, "0")}`;
  return `${t("vn.fileName")} ${time}.${extension}`;
}

async function deliver(id: string) {
  const voice = find(id);
  if (!voice) return;
  try {
    let { transcript, via } = voice;
    if (!transcript) {
      update(id, { phase: "writing", problem: undefined });
      const transcriber = await recordingTranscriber(voice.threadId);
      via = transcriber.via;
      transcript = (await writeDown(voice.blob, transcriber)).text;
      update(id, { transcript, via });
    }
    update(id, { phase: "sending", problem: undefined });
    let uploaded = voice.uploaded;
    if (voice.sendAs === "audio" && !uploaded) {
      const file = new File([voice.blob], voiceFileName(voice.blob.type), { type: voice.blob.type || "audio/webm" });
      uploaded = await uploadAttachment(file, threadTarget(voice.threadId).environmentId);
      update(id, { uploaded });
    }
    const text =
      voice.sendAs === "audio"
        ? withVoiceNote({ seconds: voice.seconds, from: "recorded", via: via ?? "local", transcript })
        : transcript;
    await sendMessage(voice.slug, text, uploaded ? [uploaded] : [], voice.threadId, id);
    update(id, { phase: "sent" });
    // T3's copy normally takes its place at once (`usePendingVoices`); this is only the floor.
    setTimeout(() => forget(id), 15_000);
  } catch (error) {
    if (!find(id)) return;
    update(id, { phase: "failed", problem: error instanceof Error && error.message ? error.message : t("vn.failed") });
  }
}

/** A recording, to the bot's conversation: written down, then sent as the audio with its words, or as the words. */
export function sendVoiceMessage(bot: Bot, threadId: string | null, take: { blob: Blob; seconds: number }) {
  const target = threadId ?? botMainThreadKey(bot);
  if (!target) throw new Error(t("share.noThread"));
  const id = crypto.randomUUID();
  pending = [
    ...pending,
    {
      id,
      threadId: target,
      slug: bot.slug,
      blob: take.blob,
      url: URL.createObjectURL(take.blob),
      seconds: take.seconds,
      sendAs: readVoicePrefs().sendAs,
      phase: "writing",
    },
  ];
  emit();
  void deliver(id);
  return id;
}

export const retryVoice = (id: string) => void deliver(id);

export function forget(id: string) {
  const voice = find(id);
  if (!voice) return;
  URL.revokeObjectURL(voice.url);
  pending = pending.filter((entry) => entry.id !== id);
  emit();
}

/** This conversation's voice messages on their way, less those T3 already shows. */
export function usePendingVoices(threadId: string | null): PendingVoice[] {
  const all = useSyncExternalStore(subscribe, () => pending);
  const arrived = useApp((state) => {
    if (!threadId) return "";
    const items = state.threadData[threadId]?.items;
    if (!items) return "";
    const ids = all.filter((voice) => voice.threadId === threadId && voice.phase === "sent").map((voice) => voice.id);
    if (!ids.length) return "";
    return Object.values(items)
      .flatMap((item) => (item.type === "user_message" && ids.includes(item.messageId) ? [item.messageId] : []))
      .join(",");
  });
  if (!threadId) return [];
  const shown = new Set(arrived ? arrived.split(",") : []);
  return all.filter((voice) => voice.threadId === threadId && !shown.has(voice.id));
}

/** For tests and the fixture's look: start over. */
export function resetPendingVoices(next: readonly PendingVoice[] = []) {
  for (const voice of pending) URL.revokeObjectURL(voice.url);
  pending = next;
  emit();
}
