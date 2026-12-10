import { botMainThreadKey, sendMessage, threadTarget, uploadAttachment, type Attachment } from "../store";
import { shareMessage, type SharePayload } from "./shareTarget";
import { isVisionImage } from "./vision";
import type { Bot } from "./types";
import { t } from "./i18n.ts";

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
};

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
}: {
  bot: Bot;
  payload: SharePayload;
  note: string;
  messageId: string;
  progress: ShareProgress;
}): Promise<void> {
  // A Bot hosted on another machine is addressed through that machine.
  const threadId = botMainThreadKey(bot);
  if (!threadId) throw new Error(t("share.noThread"));
  const environmentId = threadTarget(threadId).environmentId;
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
  await sendMessage(bot.slug, shareMessage(payload, note), progress.uploaded, threadId, messageId);
}
