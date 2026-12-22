// (#74) A voice note from a chat app, written down on this computer by the same path as dictation (#277): T3 Code's own
// speech model, `POST /api/voice/transcribe`, which takes 16 kHz mono Float32 samples. A chat app's voice note is Opus in
// Ogg (Telegram) or similar, so `ffmpeg` turns it into those samples first; the audio never leaves the computer.
import { spawn } from "node:child_process";
import { startable } from "./binaries.mts";
import type { MessageKey, Params } from "../shared/i18n/index.mts";

type Say = (key: MessageKey, params?: Params) => string;

export const SPEECH_SAMPLE_RATE = 16_000;
/** What T3 takes in one request. */
export const MAX_SPEECH_SECONDS = 5 * 60;

/** T3's request body: the options' length (4 bytes, little-endian), the options as JSON, then the samples. */
export function encodeTranscription(pcm: Buffer, language: string, hints: readonly string[] = []): Buffer {
  const options = {
    speechLanguage: language,
    speechTranslateToEnglish: false,
    speechCustomWords: [],
    speechRemoveFillerWords: true,
    speechSilenceFiltering: true,
    ...(hints.length ? { speechHints: hints.slice(0, 8) } : null),
  };
  const metadata = Buffer.from(JSON.stringify(options), "utf8");
  const length = Buffer.alloc(4);
  length.writeUInt32LE(metadata.byteLength, 0);
  return Buffer.concat([length, metadata, pcm]);
}

/** T3's languages are base codes: "pt-BR" is "pt". */
export const speechLanguage = (locale: string) => {
  const base = locale.split(/[-_]/u)[0]!.toLowerCase();
  return /^[a-z]{2,3}$/u.test(base) ? base : "auto";
};

/**
 * The one container ffmpeg may read for an audio type a chat app gives: a voice note is Ogg, a sent audio file one of a
 * few common kinds. Null for anything else, which is never handed to ffmpeg (it would guess, from any of its formats).
 */
export function audioFormat(mime: string): string | null {
  const type = mime.split(";")[0]!.trim().toLowerCase();
  if (type === "audio/ogg" || type === "audio/opus" || type === "application/ogg") return "ogg";
  if (type === "audio/mpeg" || type === "audio/mp3") return "mp3";
  if (type === "audio/mp4" || type === "audio/x-m4a" || type === "audio/m4a" || type === "audio/aac") return "mov";
  if (type === "audio/wav" || type === "audio/x-wav" || type === "audio/wave") return "wav";
  if (type === "audio/flac" || type === "audio/x-flac") return "flac";
  if (type === "audio/webm") return "matroska";
  return null;
}

/**
 * Audio of the given container (`audioFormat`) as 16 kHz mono 32-bit float samples, cut at five minutes. ffmpeg reads only
 * the pipe (no file, no network, no other protocol a playlist could name) and only that container.
 */
export function decodeAudio(
  ffmpeg: string,
  audio: Buffer,
  format: string,
  { timeoutMs = 60_000 }: { timeoutMs?: number } = {},
) {
  return new Promise<Buffer>((resolve, reject) => {
    const { command, args, windowsVerbatimArguments } = startable(ffmpeg, [
      "-hide_banner",
      "-loglevel",
      "error",
      "-nostdin",
      "-protocol_whitelist",
      "pipe",
      "-f",
      format,
      "-i",
      "pipe:0",
      "-t",
      String(MAX_SPEECH_SECONDS),
      "-f",
      "f32le",
      "-ac",
      "1",
      "-ar",
      String(SPEECH_SAMPLE_RATE),
      "pipe:1",
    ]);
    const child = spawn(command, args, {
      stdio: ["pipe", "pipe", "pipe"],
      env: { PATH: process.env.PATH ?? "/usr/bin:/bin" },
      windowsVerbatimArguments,
    });
    const out: Buffer[] = [];
    let size = 0;
    const limit = MAX_SPEECH_SECONDS * SPEECH_SAMPLE_RATE * 4 + 4096;
    const timer = setTimeout(() => child.kill("SIGKILL"), timeoutMs);
    child.stdout.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size <= limit) out.push(chunk);
    });
    child.stderr.resume();
    child.on("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      if (code === 0 && size > 0) resolve(Buffer.concat(out));
      else reject(new Error("The voice note couldn't be read."));
    });
    child.stdin.on("error", () => {});
    child.stdin.end(audio);
  });
}

/** Plain words for T3's refusals (its own text can carry paths). */
function speechRefusal(status: number, body: unknown, t: Say): string {
  const reason = body && typeof body === "object" && "reason" in body ? (body as { reason: unknown }).reason : null;
  if (reason === "speech_busy") return t("channels.voice.busy");
  if (reason === "invalid_command" || reason === "speech_unavailable") return t("channels.voice.noModel");
  if (reason === "invalid_audio") return t("channels.voiceUnreadable");
  if (status === 404) return t("channels.voice.oldT3");
  return t("channels.voice.http", { status });
}

/** The words of a voice note, from T3 Code on this computer. */
export async function transcribeWithT3(
  target: { baseUrl: string; token: string },
  pcm: Buffer,
  language: string,
  { t, fetch: request = globalThis.fetch, hints = [] }: { t: Say; fetch?: typeof globalThis.fetch; hints?: string[] },
): Promise<string> {
  const res = await request(`${target.baseUrl}/api/voice/transcribe`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${target.token}`,
      "content-type": "application/octet-stream",
      "x-t3-orchestration-protocol": "2",
    },
    body: new Uint8Array(encodeTranscription(pcm, language, hints)),
    redirect: "error",
    signal: AbortSignal.timeout(120_000),
  });
  const body: unknown = await res.json().catch(() => null);
  if (!res.ok) throw new Error(speechRefusal(res.status, body, t));
  const text = body && typeof body === "object" && "text" in body ? (body as { text: unknown }).text : null;
  if (typeof text !== "string") throw new Error(t("channels.voice.noText"));
  return text.trim();
}
