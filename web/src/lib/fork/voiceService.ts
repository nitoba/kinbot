// fork (#75): the page's side of the OpenAI-compatible transcription service (Settings › Voice › Transcription). The
// gateway holds the key; this reads what it may show (the key's last four characters), tests and saves a setup, and
// sends a recording through it. A failure is `VoiceServiceFailure` with the plain words the gateway or this file chose.
import type { DictationMode, ServiceTestResult, VoiceServiceView } from "../../../../shared/fork-voice.mts";
import { encodeWav } from "../cloudSpeech";

export type { ServiceTestResult, VoiceServiceView };

export class VoiceServiceFailure extends Error {}

const record = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

async function call<T>(method: string, body?: unknown, path = "/api/voice/service"): Promise<T> {
  let response: Response;
  try {
    response = await fetch(path, {
      method,
      headers: body === undefined ? undefined : { "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch {
    throw new VoiceServiceFailure("Kinbot isn't answering. Check this device's connection and try again.");
  }
  const parsed: unknown = await response.json().catch(() => null);
  if (!response.ok || !record(parsed))
    throw new VoiceServiceFailure(
      record(parsed) && typeof parsed.error === "string" ? parsed.error : "Something went wrong. Try again.",
    );
  return parsed as T;
}

/** What the form sends: the key only when one was typed (blank keeps the saved one for the same address). */
export type ServiceInput = { url: string; model: string; apiKey?: string };
export type SaveAnswer = { result: ServiceTestResult; saved: boolean; service: VoiceServiceView };

export const voiceServiceApi = {
  get: () => call<VoiceServiceView>("GET"),
  test: (input: ServiceInput) =>
    call<{ result: ServiceTestResult }>("POST", input, "/api/voice/service/test").then((answer) => answer.result),
  save: (input: ServiceInput) => call<SaveAnswer>("PUT", input),
  setEnabled: (enabled: boolean) => call<VoiceServiceView>("PATCH", { enabled }),
  remove: () => call<VoiceServiceView>("DELETE"),
};

/** The key as the page shows it: dots and the last four characters. Nothing else of it ever reaches the page. */
export const keyMask = (last4: string | null) => (last4 ? `${"•".repeat(12)}${last4}` : "");

/** A recording, transcribed by the saved service. `hint` is words from the bot's recent replies. */
/** `lang` only for a language that is neither Portuguese nor English (General › Voice language): the service is told that one. */
export async function transcribeWithService(
  pcm: Float32Array,
  mode: DictationMode,
  hint: readonly string[],
  lang?: string,
  signal?: AbortSignal,
): Promise<string> {
  const query = new URLSearchParams({
    mode,
    ...(lang ? { lang } : {}),
    ...(hint.length ? { hint: hint.slice(0, 30).join(",") } : {}),
  });
  let response: Response;
  try {
    response = await fetch(`/api/voice/service/transcribe?${query}`, {
      method: "POST",
      headers: { "content-type": "audio/wav" },
      body: new Blob([encodeWav(pcm)], { type: "audio/wav" }),
      signal,
    });
  } catch (error) {
    if (signal?.aborted) throw error;
    throw new VoiceServiceFailure("Kinbot isn't answering, so the recording wasn't transcribed.");
  }
  const body: unknown = await response.json().catch(() => null);
  if (!response.ok)
    throw new VoiceServiceFailure(
      record(body) && typeof body.error === "string"
        ? body.error
        : `The service couldn't transcribe that (HTTP ${response.status}).`,
    );
  if (!record(body) || typeof body.text !== "string") throw new VoiceServiceFailure("No transcript came back.");
  return body.text.trim();
}

/**
 * Whether the service answered the last time it was used. After a failure dictation goes back to this device for a
 * minute (with a note) instead of failing again after every recording; a passing Test & save clears it.
 */
let brokenAt: { at: number; reason: string } | null = null;
export const SERVICE_PAUSE_MS = 60_000;
export const noteServiceFailure = (reason: string, now = Date.now()) => void (brokenAt = { at: now, reason });
export const clearServiceFailure = () => void (brokenAt = null);
export const serviceFailureNow = (now = Date.now()) =>
  brokenAt && now - brokenAt.at < SERVICE_PAUSE_MS ? brokenAt.reason : null;
