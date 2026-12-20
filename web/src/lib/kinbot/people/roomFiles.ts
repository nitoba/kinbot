// Attaching a file in a person's room (organizations stage 2 leftover; docs/internals.md, "People in rooms"): the file goes to the
// room's own route, `POST /api/rooms/:id/files?name=`, with the progress a person watches, and every refusal has a code the
// composer has words for. A message then names the files by the id the route gave. Nothing here asks T3.
import type { RoomFileView, RoomFileRefusal } from "../../../../../shared/room-people.mts";
import { keyHeaders } from "../../pageKey.ts";

/** What the person is told a file couldn't be sent for. `busy` is 429 with that code; the other 429 is `too-many`. */
export type AttachFailure = RoomFileRefusal | "busy" | "network" | "other";

/** The most a file may be: the gateway's own (`PERSON_FILE_MAX_BYTES`), so a file past it isn't sent at all. */
export const MAX_FILE_BYTES = 20 * 1024 * 1024;

export class AttachError extends Error {
  constructor(readonly code: AttachFailure) {
    super(code);
    this.name = "AttachError";
  }
}

const CODES: ReadonlySet<string> = new Set<AttachFailure>([
  "too-large",
  "type-not-allowed",
  "not-what-it-says",
  "empty",
  "too-many",
  "busy",
  "room-full",
  "unknown-file",
  "t3-failed",
]);

/** What can be known before sending: an empty file, one past the limit. The type is the gateway's to judge (it reads the first bytes). */
export function precheck(file: Pick<File, "size">): AttachFailure | null {
  if (file.size === 0) return "empty";
  if (file.size > MAX_FILE_BYTES) return "too-large";
  return null;
}

const parse = (text: string): { file?: RoomFileView; code?: unknown } | null => {
  try {
    const value: unknown = JSON.parse(text);
    return value && typeof value === "object" ? (value as { file?: RoomFileView; code?: unknown }) : null;
  } catch {
    return null;
  }
};

/** Sends one file to the room and reports the fraction gone (0 to 1). Rejects with an `AttachError`. */
export function uploadRoomFile(
  roomId: string,
  file: File,
  onProgress: (fraction: number) => void,
  /** Aborts the upload (the X on its row, or leaving the room): the promise rejects with an `AbortError`. */
  signal?: AbortSignal,
): Promise<RoomFileView> {
  const refused = precheck(file);
  if (refused) return Promise.reject(new AttachError(refused));
  const url = `/api/rooms/${encodeURIComponent(roomId)}/files?name=${encodeURIComponent(file.name)}`;
  if (signal?.aborted) return Promise.reject(new DOMException("aborted", "AbortError"));
  return new Promise((resolve, reject) => {
    const request = new XMLHttpRequest();
    signal?.addEventListener("abort", () => request.abort(), { once: true });
    request.open("POST", url);
    request.setRequestHeader("content-type", file.type || "application/octet-stream");
    for (const [name, value] of Object.entries(keyHeaders(url))) request.setRequestHeader(name, value);
    request.upload.addEventListener("progress", (event) => {
      if (event.lengthComputable && event.total > 0) onProgress(Math.min(1, event.loaded / event.total));
    });
    request.addEventListener("load", () => {
      const body = parse(request.responseText);
      if (request.status >= 200 && request.status < 300 && body?.file) {
        onProgress(1);
        resolve(body.file);
      } else
        reject(
          new AttachError(
            typeof body?.code === "string" && CODES.has(body.code) ? (body.code as AttachFailure) : "other",
          ),
        );
    });
    request.addEventListener("error", () => reject(new AttachError("network")));
    request.addEventListener("abort", () =>
      reject(signal?.aborted ? new DOMException("aborted", "AbortError") : new AttachError("network")),
    );
    request.send(file);
  });
}

/** The key of the sentence a refusal is told in. */
export const attachWords = (code: AttachFailure) =>
  `people.attach.error.${code === "unknown-file" ? "other" : code}` as
    | "people.attach.error.too-large"
    | "people.attach.error.type-not-allowed"
    | "people.attach.error.not-what-it-says"
    | "people.attach.error.empty"
    | "people.attach.error.too-many"
    | "people.attach.error.busy"
    | "people.attach.error.room-full"
    | "people.attach.error.t3-failed"
    | "people.attach.error.network"
    | "people.attach.error.other";

/** A message names its files by the id the route gave each. */
export const attachmentsOf = (files: readonly RoomFileView[]) =>
  files.map(({ id, type, name, mimeType, sizeBytes }) => ({ id, type, name, mimeType, sizeBytes }));
