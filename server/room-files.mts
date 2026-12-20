// Files in a room that a person reaches (organizations stage 2.7): what a person attaches to a message, and what the bots post in
// a reply. A person never reaches T3's attachment store, a bot's workspace or another chat's files: the gateway keeps a copy of each
// upload in the room's own folder (`<app>/room-uploads/<room>/`), gives T3 its own copy for the bots, and serves a file only by
// the room's opaque key (`fileKey`), only if that key names a file of this room: a person's upload, a file on one of the room's
// messages, or a file a member posted in a reply to one of the room's turns. Anything else is "not found".
import { createReadStream, type ReadStream } from "node:fs";
import { mkdir, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import type { Readable } from "node:stream";
import type { RoomFileView } from "../shared/room-people.mts";
import { fileKey, fileOf, plainName, type RoomReplies } from "./room-replies.mts";
import { MAX_ATTACHMENTS, type Room, type RoomAttachment } from "./rooms.mts";
import { replaceFile } from "./safe-write.mts";

/** One file a person may attach: 20 MiB (a message holds 25 MiB at most, `MAX_ATTACHMENTS_BYTES`). */
export const PERSON_FILE_MAX_BYTES = 20 * 1024 * 1024;
/** Files waiting for a message, per person and room. */
export const PERSON_PENDING_MAX = 20;
/** What a room's folder holds at most. */
export const ROOM_UPLOADS_MAX = 300;
export const ROOM_UPLOADS_BYTES = 500 * 1024 * 1024;
/**
 * What one person, and one room, may upload in a day (UTC), whatever the sweep removed since: a person who sends and deletes can't
 * churn the disk or T3's store. Kept in `<dir>/.usage.json`, so a restart doesn't start the day over.
 */
export const PERSON_DAY_BYTES = 200 * 1024 * 1024;
export const ROOM_DAY_BYTES = 1024 * 1024 * 1024;
/** How long an upload nobody sent is kept, and a sent one (T3 has its own copy by then; the page may still hold the first address). */
const UNSENT_KEPT_MS = 24 * 3_600_000;
const SENT_KEPT_MS = 3_600_000;

export class FileRefusal extends Error {
  code: string;
  status: number;
  constructor(code: string, message: string, status = 400, options?: { cause?: unknown }) {
    super(message, options);
    this.name = "FileRefusal";
    this.code = code;
    this.status = status;
  }
}

const starts = (bytes: Uint8Array, ...head: number[]) => head.every((byte, at) => bytes[at] === byte);
const ascii = (bytes: Uint8Array, from: number, text: string) =>
  [...text].every((char, at) => bytes[from + at] === char.charCodeAt(0));
/** UTF-8 text with no NUL: what a text file is. */
function isText(bytes: Uint8Array): boolean {
  if (bytes.subarray(0, 8192).includes(0)) return false;
  try {
    new TextDecoder("utf-8", { fatal: true }).decode(bytes.length > 1_000_000 ? bytes.subarray(0, 1_000_000) : bytes);
    return true;
  } catch {
    return false;
  }
}

type Kind = { mime: string; text?: boolean; sniff?: (bytes: Uint8Array) => boolean };
const OFFICE = "application/vnd.openxmlformats-officedocument";
/** What a person may attach, by extension. Nothing that runs (scripts, programs, pages, SVG) and no archives. */
const KINDS: Record<string, Kind> = {
  png: { mime: "image/png", sniff: (b) => starts(b, 0x89, 0x50, 0x4e, 0x47) },
  jpg: { mime: "image/jpeg", sniff: (b) => starts(b, 0xff, 0xd8, 0xff) },
  jpeg: { mime: "image/jpeg", sniff: (b) => starts(b, 0xff, 0xd8, 0xff) },
  gif: { mime: "image/gif", sniff: (b) => ascii(b, 0, "GIF8") },
  webp: { mime: "image/webp", sniff: (b) => ascii(b, 0, "RIFF") && ascii(b, 8, "WEBP") },
  pdf: { mime: "application/pdf", sniff: (b) => ascii(b, 0, "%PDF-") },
  txt: { mime: "text/plain", text: true },
  log: { mime: "text/plain", text: true },
  md: { mime: "text/markdown", text: true },
  csv: { mime: "text/csv", text: true },
  json: { mime: "application/json", text: true },
  docx: { mime: `${OFFICE}.wordprocessingml.document`, sniff: (b) => starts(b, 0x50, 0x4b) },
  xlsx: { mime: `${OFFICE}.spreadsheetml.sheet`, sniff: (b) => starts(b, 0x50, 0x4b) },
  pptx: { mime: `${OFFICE}.presentationml.presentation`, sniff: (b) => starts(b, 0x50, 0x4b) },
};
export const UPLOAD_EXTENSIONS = Object.keys(KINDS);
/** Shown in the page when it opens in the browser; everything else is downloaded. */
const INLINE = new Set(["image/png", "image/jpeg", "image/gif", "image/webp"]);

/** The kind of a file a person sends, from its name, what its type header says and what its first bytes are. Throws a refusal. */
export function classifyUpload(name: string, contentType: string | undefined, bytes: Uint8Array): { mime: string } {
  const extension = /\.([A-Za-z0-9]{1,5})$/.exec(name)?.[1]?.toLowerCase() ?? "";
  const kind = KINDS[extension];
  if (!kind) throw new FileRefusal("type-not-allowed", "That kind of file can't be attached to a room.", 415);
  const declared = (contentType ?? "").split(";")[0]!.trim().toLowerCase();
  const fine =
    !declared ||
    declared === "application/octet-stream" ||
    declared === kind.mime ||
    (kind.text && declared.startsWith("text/"));
  if (!fine) throw new FileRefusal("not-what-it-says", "The file is not what its name says it is.", 415);
  if (bytes.length === 0) throw new FileRefusal("empty", "The file is empty.");
  if (kind.sniff && !kind.sniff(bytes))
    throw new FileRefusal("not-what-it-says", "The file is not what its name says it is.", 415);
  if (kind.text && !isText(bytes))
    throw new FileRefusal("not-what-it-says", "The file is not what its name says it is.", 415);
  return { mime: kind.mime };
}

type Entry = {
  key: string;
  personId: string;
  name: string;
  mime: string;
  size: number;
  /** T3's pending upload id: what the bots' copies are claimed from. */
  t3Id: string;
  at: number;
  /** When a message took it. */
  claimedAt?: number;
};

/** T3, as this module needs it: made by the gateway with its own token. */
export type FilesT3 = {
  /** Gives T3 a copy for the bots (a pending upload). */
  upload(file: { name: string; mime: string; bytes: Buffer }, room: Room): Promise<{ id: string }>;
  /** The bytes of a file T3 holds, or null when it doesn't. */
  read(attachmentId: string, room: Room): Promise<{ body: Readable; size: number | null } | null>;
};

export type ServedFile = {
  name: string;
  mime: string;
  size: number | null;
  body: Readable | ReadStream;
  /** Open in the page (an image) or download. */
  inline: boolean;
};

const KEY_ONLY = /^[0-9a-f]{32}$/;

export function createRoomFiles({
  dir,
  t3,
  replies,
  now = () => Date.now(),
  dayBytes = { person: PERSON_DAY_BYTES, room: ROOM_DAY_BYTES },
}: {
  dir: string;
  t3: FilesT3;
  replies: Pick<RoomReplies, "botFile">;
  now?: () => number;
  /** What a person and a room may upload in a day (a test's smaller numbers). */
  dayBytes?: { person: number; room: number };
}) {
  const roomDir = (roomId: string) => path.join(dir, roomId);
  const metaOf = (roomId: string, key: string) => path.join(roomDir(roomId), `${key}.json`);
  const bytesOf = (roomId: string, key: string) => path.join(roomDir(roomId), `${key}.bin`);

  async function entries(roomId: string): Promise<Entry[]> {
    const names = await readdir(roomDir(roomId)).catch(() => [] as string[]);
    const out: Entry[] = [];
    for (const name of names) {
      if (!name.endsWith(".json")) continue;
      try {
        out.push(JSON.parse(await readFile(path.join(roomDir(roomId), name), "utf8")) as Entry);
      } catch {
        /* a half-written entry: swept with the rest */
      }
    }
    return out;
  }
  const entryOf = async (roomId: string, key: string): Promise<Entry | null> => {
    if (!KEY_ONLY.test(key)) return null;
    try {
      return JSON.parse(await readFile(metaOf(roomId, key), "utf8")) as Entry;
    } catch {
      return null;
    }
  };
  async function drop(roomId: string, key: string) {
    await rm(metaOf(roomId, key), { force: true });
    await rm(bytesOf(roomId, key), { force: true });
  }
  /** Removes what is too old to be kept. */
  async function sweep(roomId: string): Promise<Entry[]> {
    const live: Entry[] = [];
    for (const entry of await entries(roomId)) {
      const age = now() - (entry.claimedAt ?? entry.at);
      if (age > (entry.claimedAt ? SENT_KEPT_MS : UNSENT_KEPT_MS)) await drop(roomId, entry.key);
      else live.push(entry);
    }
    return live;
  }

  /** Today's bytes per person and per room: read once, then counted in memory (one check and add, never interleaved) and written. */
  type Usage = { day: string; people: Record<string, number>; rooms: Record<string, number> };
  const usageFile = path.join(dir, ".usage.json");
  const today = () => new Date(now()).toISOString().slice(0, 10);
  let usage: Usage | null = null;
  async function usageNow(): Promise<Usage> {
    if (!usage) {
      let read: Partial<Usage> | null = null;
      try {
        read = JSON.parse(await readFile(usageFile, "utf8")) as Partial<Usage>;
      } catch {
        /* none yet, or unreadable: the day starts at what this process counts */
      }
      usage ??= {
        day: typeof read?.day === "string" ? read.day : today(),
        people: read?.people && typeof read.people === "object" ? read.people : {},
        rooms: read?.rooms && typeof read.rooms === "object" ? read.rooms : {},
      };
    }
    if (usage.day !== today()) usage = { day: today(), people: {}, rooms: {} };
    return usage;
  }
  let saving: Promise<void> = Promise.resolve();
  const saveUsage = () => {
    saving = saving
      .then(async () => {
        await mkdir(dir, { recursive: true, mode: 0o700 });
        await replaceFile(usageFile, JSON.stringify(usage), 0o600);
      })
      .catch(() => {}); // a count that can't be written stays counted in memory
    return saving;
  };
  /** Counts `bytes` against today's allowance of the person and the room, or refuses; the answer gives them back. */
  async function spend(roomId: string, personId: string, bytes: number): Promise<() => Promise<void>> {
    const day = await usageNow(); // nothing awaits between the check and the add below
    const person = day.people[personId] ?? 0;
    const room = day.rooms[roomId] ?? 0;
    if (person + bytes > dayBytes.person)
      throw new FileRefusal("day-limit", "You've sent as many files as a day allows. Try again tomorrow.", 429);
    if (room + bytes > dayBytes.room) throw new FileRefusal("room-full", "This room can't take more files today.", 507);
    day.people[personId] = person + bytes;
    day.rooms[roomId] = room + bytes;
    await saveUsage();
    return async () => {
      if (usage?.day !== day.day) return;
      usage.people[personId] = Math.max(0, (usage.people[personId] ?? 0) - bytes);
      usage.rooms[roomId] = Math.max(0, (usage.rooms[roomId] ?? 0) - bytes);
      await saveUsage();
    };
  }
  /** Uploads of a room on their way to T3: counted with what the folder holds, so uploads at once can't all pass the same check. */
  const inFlight = new Map<string, { personId: string; size: number; key?: string }[]>();

  /** Claims of one room, one after another: two messages naming the same file can't both take it. */
  const claiming = new Map<string, Promise<unknown>>();
  const alone = <T,>(roomId: string, work: () => Promise<T>): Promise<T> => {
    const run = (claiming.get(roomId) ?? Promise.resolve()).then(work, work);
    const tail = run.catch(() => {});
    claiming.set(roomId, tail);
    void tail.then(() => claiming.get(roomId) === tail && claiming.delete(roomId));
    return run;
  };
  async function take(
    roomId: string,
    personId: string,
    requested: unknown,
  ): Promise<{ attachments: RoomAttachment[]; release(): Promise<void> }> {
    if (requested === undefined || requested === null) return { attachments: [], release: async () => {} };
    if (!Array.isArray(requested)) throw new FileRefusal("unknown-file", "attachments must be a list");
    if (requested.length > MAX_ATTACHMENTS)
      throw new FileRefusal("too-many", `a message holds at most ${MAX_ATTACHMENTS} files`);
    const keys = requested.map((one) =>
      typeof one === "string" ? one : one && typeof one === "object" ? String((one as { id?: unknown }).id ?? "") : "",
    );
    if (new Set(keys).size !== keys.length)
      throw new FileRefusal("unknown-file", "The same file is in the message twice.");
    const taken: Entry[] = [];
    const attachments: RoomAttachment[] = [];
    for (const key of keys) {
      const entry = await entryOf(roomId, key);
      if (!entry || entry.personId !== personId || entry.claimedAt)
        throw new FileRefusal("unknown-file", "A file of the message was not found. Attach it again.", 404);
      taken.push(entry);
      attachments.push({
        type: entry.mime.startsWith("image/") ? "image" : "file",
        id: entry.t3Id,
        name: entry.name,
        mimeType: entry.mime,
        sizeBytes: entry.size,
      });
    }
    for (const entry of taken)
      await writeFile(metaOf(roomId, entry.key), JSON.stringify({ ...entry, claimedAt: now() }));
    return {
      attachments,
      release: async () => {
        for (const entry of taken) await writeFile(metaOf(roomId, entry.key), JSON.stringify(entry)).catch(() => {});
      },
    };
  }

  return {
    /** (stage 3) A deleted private chat leaves no file of its own behind: every upload and every kept copy of the room's folder. */
    async forget(roomId: string): Promise<void> {
      if (!/^[A-Za-z0-9_-]{1,64}$/.test(roomId)) return;
      await rm(roomDir(roomId), { recursive: true, force: true });
    },
    /**
     * Takes a person's file for a room: checked (size, kind, first bytes), copied to T3 for the bots and kept in the room's folder.
     * The answer names it by the room's key, which a message's `attachments` then names.
     */
    async upload(
      room: Room,
      personId: string,
      file: { name: string; contentType?: string; bytes: Buffer },
    ): Promise<RoomFileView> {
      if (file.bytes.length > PERSON_FILE_MAX_BYTES)
        throw new FileRefusal("too-large", `A file can be ${PERSON_FILE_MAX_BYTES / 1024 / 1024} MB at most.`, 413);
      const name = plainName(file.name);
      const { mime } = classifyUpload(name, file.contentType, file.bytes);
      const size = file.bytes.length;
      // The room's limits are checked and this file's place reserved in one go, one upload of the room after another.
      const seat: { personId: string; size: number; key?: string } = { personId, size };
      const refund = await alone(room.id, async () => {
        // The uploads on their way are read before the folder: one that ends meanwhile is in one or the other (once, by its key).
        const before = inFlight.get(room.id) ?? [];
        const live = await sweep(room.id);
        const kept = new Set(live.map((entry) => entry.key));
        const going = before.filter((one) => !one.key || !kept.has(one.key));
        const mine =
          live.filter((entry) => entry.personId === personId && !entry.claimedAt).length +
          going.filter((one) => one.personId === personId).length;
        if (mine >= PERSON_PENDING_MAX)
          throw new FileRefusal("too-many", "Send the files you have attached before adding more.", 429);
        const held = [...live, ...going].reduce((sum, entry) => sum + entry.size, 0);
        if (live.length + going.length >= ROOM_UPLOADS_MAX || held + size > ROOM_UPLOADS_BYTES)
          throw new FileRefusal("room-full", "This room can't take more files right now.", 507);
        const giveBack = await spend(room.id, personId, size);
        inFlight.set(room.id, [...(inFlight.get(room.id) ?? []), seat]);
        return giveBack;
      });
      const leave = () => {
        const left = (inFlight.get(room.id) ?? []).filter((one) => one !== seat);
        if (left.length) inFlight.set(room.id, left);
        else inFlight.delete(room.id);
      };
      try {
        let pending: { id: string };
        try {
          pending = await t3.upload({ name, mime, bytes: file.bytes }, room);
        } catch (cause) {
          await refund(); // T3 took nothing: the day's allowance is the person's again
          throw new FileRefusal("t3-failed", "The file couldn't be handed to the bots. Try again.", 502, { cause });
        }
        const key = fileKey(room.id, pending.id);
        seat.key = key;
        await mkdir(roomDir(room.id), { recursive: true, mode: 0o700 });
        const entry: Entry = { key, personId, name, mime, size, t3Id: pending.id, at: now() };
        await writeFile(bytesOf(room.id, key), file.bytes, { mode: 0o600 });
        await writeFile(metaOf(room.id, key), JSON.stringify(entry), { mode: 0o600 });
        return fileOf(room.id, { id: pending.id, name, mimeType: mime, sizeBytes: size })!.view;
      } finally {
        leave();
      }
    },

    /**
     * The files a person's message names, as the room's attachments: only their own uploads of this room, each once. The body's
     * own name, type and size are never read, only the key. `release` gives them back when the message was not taken.
     */
    claim(
      roomId: string,
      personId: string,
      requested: unknown,
    ): Promise<{ attachments: RoomAttachment[]; release(): Promise<void> }> {
      return alone(roomId, () => take(roomId, personId, requested));
    },

    /**
     * A file of the room by its key, for `viewer`; null when the room has no such file for them. A file nobody sent yet is only its
     * uploader's. Never reads anything but the room's own folder, its messages' files and its members' replies' files.
     */
    async serve(
      room: Room,
      viewer: { personId: string; serverOwner: boolean },
      key: string,
    ): Promise<ServedFile | null> {
      if (!KEY_ONLY.test(key)) return null;
      const entry = await entryOf(room.id, key);
      if (entry && (entry.claimedAt || entry.personId === viewer.personId || viewer.serverOwner)) {
        try {
          if ((await stat(bytesOf(room.id, key))).isFile())
            return {
              name: entry.name,
              mime: entry.mime,
              size: entry.size,
              body: createReadStream(bytesOf(room.id, key)),
              inline: INLINE.has(entry.mime),
            };
        } catch {
          /* swept while it was asked for: T3's copy below, if a message has it */
        }
      }
      for (const turn of room.turns)
        for (const raw of turn.attachments ?? []) {
          const file = fileOf(room.id, raw);
          if (file?.view.id !== key) continue;
          const read = await t3.read(file.id, room).catch(() => null);
          return (
            read && {
              name: file.view.name,
              mime: file.view.mimeType,
              size: read.size ?? file.view.sizeBytes,
              body: read.body,
              inline: INLINE.has(file.view.mimeType),
            }
          );
        }
      const bot = await replies.botFile(room, key);
      if (!bot) return null;
      const read = await t3.read(bot.id, room).catch(() => null);
      if (!read) return null;
      return {
        name: bot.view.name,
        mime: bot.view.mimeType,
        size: read.size ?? bot.view.sizeBytes,
        body: read.body,
        inline: INLINE.has(bot.view.mimeType),
      };
    },
  };
}
export type RoomFiles = ReturnType<typeof createRoomFiles>;
