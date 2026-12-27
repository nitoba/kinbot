// The project folder a room's bots work in together (server/room-folder.mts), as the room's view shows it.

/** Why a folder can't be used now, or can't be given to the room. */
export type RoomFolderReason =
  | "off" // the beta switch
  | "people" // somebody besides the server's owner reads the room
  | "isolated" // "Isolate bots" is on
  | "missing"
  | "not-folder"
  | "unreadable"
  | "bot" // a bot was made from it: its own instructions are there, and every member would take them for theirs
  | "refused"; // the home folder, the bots' folder: `message` says which

/** Why a member works in the room without the project's CLAUDE.md and skills. */
export type RoomFolderMemberReason =
  | "provider" // it doesn't run on Claude
  | "account" // its Claude account can't be copied (it has secret values, or its id is too long), or is off for the bot
  | "computer"; // it lives on another computer

export type RoomFolderView = {
  path: string;
  usable: boolean;
  reason?: RoomFolderReason;
  /** The reason in the owner's language. */
  message?: string;
  members: { slug: string; loads: boolean; reason?: RoomFolderMemberReason }[];
};

/** The most files one reply is looked up for. */
export const MAX_NAMED_FILES = 12;

export type RoomFolderFileKind = "text" | "image" | "audio" | "video";
/** A file of the folder that a reply named (server/room-folder-files.mts). */
export type RoomFolderFile = {
  /** As the reply wrote it. */
  asked: string;
  /** From the folder down. */
  path: string;
  kind: RoomFolderFileKind;
  size: number;
  /** Good for an hour. */
  url: string;
};

const TEXT = "text/plain; charset=utf-8";
/** What the app shows of a folder, and as what: text is always plain text, whatever it holds. */
const MIMES: Record<string, string> = {
  ...Object.fromEntries(
    "md markdown txt csv json yaml yml xml log srt vtt js mjs cjs jsx ts mts cts tsx css sh py sql"
      .split(" ")
      .map((extension) => [extension, TEXT]),
  ),
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  avif: "image/avif",
  bmp: "image/bmp",
  svg: "image/svg+xml",
  mp3: "audio/mpeg",
  wav: "audio/wav",
  ogg: "audio/ogg",
  oga: "audio/ogg",
  opus: "audio/ogg",
  m4a: "audio/mp4",
  aac: "audio/aac",
  flac: "audio/flac",
  mp4: "video/mp4",
  m4v: "video/mp4",
  mov: "video/quicktime",
  webm: "video/webm",
  ogv: "video/ogg",
};
export const FOLDER_FILE_EXTENSIONS = Object.keys(MIMES);
export const folderFileMime = (path: string): string | null => {
  const extension = /\.([a-z\d]+)$/i.exec(path)?.[1]?.toLowerCase() ?? "";
  return Object.hasOwn(MIMES, extension) ? MIMES[extension]! : null;
};
export const folderFileKind = (path: string): RoomFolderFileKind | null => {
  const mime = folderFileMime(path);
  return mime ? (mime.split("/")[0] as RoomFolderFileKind) : null;
};
