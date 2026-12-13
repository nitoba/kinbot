// What the share sheet makes of each file that arrived (issue #73): which ones go as they are, which
// the bots can't read (the person decides: "Send anyway" as a plain file) and which will never go (too big,
// too many, unreadable). Pure: the dialog and the queue that sends later read the same answer.
import { isVisionImage } from "./vision.ts";
import { isAudioFile } from "./kinbot/voiceNote.ts";
import {
  formatShareSize,
  MAX_SHARE_FILE_BYTES,
  MAX_SHARE_FILES,
  type ShareFileMeta,
  type SharePayload,
} from "./shareTarget.ts";
import { t } from "./i18n.ts";

export type ShareFileProblem = "too-large" | "too-many" | "unreadable" | "unsupported";
export type ShareFileState = {
  index: number;
  meta: ShareFileMeta;
  file: File | null;
  /** A picture the model will see. */
  picture: boolean;
  problem: ShareFileProblem | null;
};

const READABLE_TYPES = new Set([
  "application/pdf",
  "application/json",
  "application/xml",
  "application/yaml",
  "application/x-yaml",
  "application/javascript",
  "application/msword",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  "application/vnd.ms-excel",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  "application/vnd.ms-powerpoint",
  "application/vnd.openxmlformats-officedocument.presentationml.presentation",
]);
/** Text that is not text to a bot: a contact card or a calendar invite. */
const NOT_TEXT = new Set(["text/vcard", "text/x-vcard", "text/directory", "text/calendar", "text/x-vcalendar"]);
const READABLE_EXTENSIONS =
  /\.(txt|md|markdown|csv|tsv|json|xml|ya?ml|html?|log|pdf|docx?|xlsx?|pptx?|png|jpe?g|gif|webp|[cm]?[jt]sx?|py|rb|go|rs|java|kt|swift|sh|sql|toml|ini|css|c|h|cpp|hpp)$/i;

/** True when a bot can open this kind of file. The type may be missing (Android often sends octet-stream): then the name decides. */
export function isReadableShareFile(name: string, mimeType: string): boolean {
  const type = mimeType.split(";", 1)[0].trim().toLowerCase();
  if (type.startsWith("image/")) return isVisionImage(type);
  if (isAudioFile(name, type)) return true; // (#298) written down on this computer before it goes
  if (NOT_TEXT.has(type)) return false;
  if (type.startsWith("text/") || READABLE_TYPES.has(type)) return true;
  if (!type || type === "application/octet-stream") return READABLE_EXTENSIONS.test(name);
  return false;
}

export function classifyShareFiles(payload: Pick<SharePayload, "files">, files: (File | null)[]): ShareFileState[] {
  return payload.files.map((meta, index) => {
    const file = files[index] ?? null;
    const problem: ShareFileProblem | null = !meta.stored
      ? (meta.reason ?? "unreadable")
      : !file
        ? "unreadable"
        : !isReadableShareFile(meta.name, meta.mimeType)
          ? "unsupported"
          : null;
    return { index, meta, file, picture: isVisionImage(meta.mimeType) && !problem, problem };
  });
}

/** The files that go: the clean ones, and the unsupported ones the person said to send anyway. */
export function filesToSend(states: ShareFileState[], plain: ReadonlySet<number>): File[] {
  return states.flatMap((state) =>
    state.file && (state.problem === null || (state.problem === "unsupported" && plain.has(state.index)))
      ? [state.file]
      : [],
  );
}

/** "12 photos", "1 file", "3 files": what the button and the toast say they send. */
export function describeShareCount(states: ShareFileState[], send: File[]): string {
  if (send.length === 0) return "";
  const pictures = states.filter((state) => state.file && send.includes(state.file));
  const only = pictures.length > 0 && pictures.every((state) => isVisionImage(state.meta.mimeType));
  return t("share.count", { kind: only ? "photo" : "file", n: send.length });
}

export function totalSize(files: File[]): string {
  return formatShareSize(files.reduce((sum, file) => sum + file.size, 0));
}

/** The row's words for a problem. `bot` is who would have received it. */
export function shareProblemText(state: ShareFileState, bot: string): string {
  const { name, size } = state.meta;
  if (state.problem === "too-large") {
    const shown = formatShareSize(size),
      limit = formatShareSize(MAX_SHARE_FILE_BYTES);
    return shown === limit ? t("share.justOver", { name, limit }) : t("share.tooLarge", { name, size: shown, limit });
  }
  if (state.problem === "too-many") return t("share.tooMany", { name, max: MAX_SHARE_FILES });
  if (state.problem === "unsupported") return t("share.unsupported", { name, bot: bot || t("share.theBot") });
  return t("share.unreadable", { name });
}
