import { botMainThreadKey, sendMessage, threadTarget, uploadAttachment, type Attachment } from "../store";
import { shareMessage, type SharePayload } from "./shareTarget";
import { isVisionImage } from "./vision";
import type { Bot } from "./types";
import { t } from "./i18n.ts";
import { isAudioFile, withVoiceNote, type VoiceNote } from "./kinbot/voiceNote";
import { recordingTranscriber, writeDown } from "./kinbot/voiceTranscribe";

/**
 * Uploads done by an earlier attempt of the same share. A retry resumes here instead of sending
 * a big file again; a new share gets a new state object.
 * `onProgress` (#73): which file is going up (its position in `files`) and how much of it is.
 */
export type ShareProgress = {
  files: File[];
  uploaded: Attachment[];
  next: number;
  onProgress?: (index: number, fraction: number) => void;
  /** (#298) The words of the shared audio, once written down: a retry doesn't write them down again. */
  voice?: VoiceNote | null;
  /** The audio is being written down. */
  onTranscribing?: (busy: boolean) => void;
};

/** (#298) An audio that couldn't be written down: the sheet says why, with Try again and Send without the words. */
export class ShareTranscribeError extends Error {
  constructor(
    readonly fileName: string,
    readonly index: number,
    readonly reason: string,
  ) {
    super(t("vn.shareFailed", { name: fileName, reason }));
    this.name = "ShareTranscribeError";
  }
}

/** The shared audio, written down on this computer, as one voice note (the words of each, in order). */
async function shareVoice(files: readonly File[], threadId: string): Promise<VoiceNote | null> {
  const audio = files.flatMap((file, index) => (isAudioFile(file.name, file.type) ? [{ file, index }] : []));
  if (!audio.length) return null;
  let transcriber;
  try {
    transcriber = await recordingTranscriber(threadId);
  } catch (error) {
    throw new ShareTranscribeError(audio[0]!.file.name, audio[0]!.index, (error as Error).message);
  }
  const words: string[] = [];
  let seconds = 0;
  for (const { file, index } of audio) {
    try {
      const said = await writeDown(file, transcriber);
      words.push(said.text);
      seconds += said.seconds;
    } catch (error) {
      throw new ShareTranscribeError(file.name, index, (error as Error).message);
    }
  }
  return {
    seconds: audio.length === 1 ? seconds : null,
    from: "shared",
    via: transcriber.via,
    transcript: words.join("\n\n"),
  };
}

/** One file that would not go up: the sheet points at it and offers Try again, which resumes at this file. */
export class ShareUploadError extends Error {
  constructor(
    readonly fileName: string,
    readonly index: number,
  ) {
    super(t("share.uploadFailed", { name: fileName }));
    this.name = "ShareUploadError";
  }
}

/** An image T3 doesn't hand a provider as a picture (HEIC, SVG...) goes as the plain file the person agreed to send. */
function plainUnlessPicture(file: File): File {
  return file.type.startsWith("image/") && !isVisionImage(file.type)
    ? new File([file], file.name, { type: "application/octet-stream" })
    : file;
}

/**
 * Send a share straight to a Bot's conversation. The Bot's own composer draft is not read,
 * changed or cleared: this is a separate message, with the share's id as its command nonce so a
 * retry after a lost reply cannot deliver it twice.
 */
export async function sendShare({
  bot,
  payload,
  note,
  messageId,
  progress,
  words = true,
}: {
  bot: Bot;
  payload: SharePayload;
  note: string;
  messageId: string;
  progress: ShareProgress;
  /** False: the audio goes as a plain file, with no words (the person chose to, after they couldn't be written down). */
  words?: boolean;
}): Promise<void> {
  // A Bot hosted on another machine is addressed through that machine.
  const threadId = botMainThreadKey(bot);
  if (!threadId) throw new Error(t("share.noThread"));
  const environmentId = threadTarget(threadId).environmentId;
  if (words && progress.voice === undefined) {
    progress.onTranscribing?.(true);
    try {
      progress.voice = await shareVoice(progress.files, threadId);
    } finally {
      progress.onTranscribing?.(false);
    }
  }
  if (progress.next > progress.files.length) progress.next = progress.files.length;
  while (progress.next < progress.files.length) {
    const index = progress.next;
    const file = progress.files[index];
    try {
      progress.uploaded.push(
        await uploadAttachment(
          plainUnlessPicture(file),
          environmentId,
          progress.onProgress ? (fraction) => progress.onProgress?.(index, fraction) : undefined,
        ),
      );
    } catch {
      throw new ShareUploadError(file.name, index);
    }
    progress.next++;
  }
  const text = shareMessage(payload, note);
  await sendMessage(
    bot.slug,
    words && progress.voice ? withVoiceNote(progress.voice, text) : text,
    progress.uploaded,
    threadId,
    messageId,
  );
}
