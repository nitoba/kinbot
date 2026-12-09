// fork (#75): the routes behind Settings › Voice › Transcription (the OpenAI-compatible service). The caller has already
// checked the user is signed in; no bot has a tool for these, and the key never leaves the gateway.
//   GET    /api/voice/service              the setup as the page reads it: address, model, the key's last four, on or off
//   POST   /api/voice/service/test         { url, model, apiKey? } -> { result }: a short silent recording sent to it
//   PUT    /api/voice/service              { url, model, apiKey? } -> { result, saved, service }: tests first, saves only on a pass
//   PATCH  /api/voice/service              { enabled } dictation uses the service, or goes back to this device
//   DELETE /api/voice/service              removes the setup and its key
//   POST   /api/voice/service/transcribe   audio/wav body, ?mode=mixed|en|pt&hint=words&lang=es-ES -> { text }
import type { IncomingMessage, ServerResponse } from "node:http";
import { isDictationMode } from "../shared/fork-voice.mts";
import { MAX_AUDIO_BYTES } from "./cloud-transcription.mts";
import { parseDraft, type VoiceService } from "./fork-voice-service.mts";

/** The words of the bot's recent replies a dictation may carry: names, never a sentence. */
export function parseHint(raw: string | null): string[] {
  const words: string[] = [];
  for (const word of (raw ?? "").slice(0, 600).split(",")) {
    const clean = word.trim();
    if (/^[\p{L}\p{N}_][\p{L}\p{N}_.-]{1,39}$/u.test(clean) && !words.includes(clean)) words.push(clean);
    if (words.length >= 40) break;
  }
  return words;
}

export function createVoiceRoutes({
  service,
  send,
  readBody,
  readRaw,
  requireJson,
  checkOrigin,
}: {
  service: VoiceService;
  send: (res: ServerResponse, status: number, body: unknown, headers?: Record<string, string>) => void;
  readBody: (req: IncomingMessage, limit?: number) => Promise<any>;
  readRaw: (req: IncomingMessage, limit: number) => Promise<Buffer>;
  requireJson: (req: IncomingMessage) => void;
  checkOrigin: (req: IncomingMessage) => boolean;
}) {
  const noStore = { "cache-control": "no-store" };
  return {
    async handle(req: IncomingMessage, res: ServerResponse, url: URL): Promise<boolean> {
      const path = url.pathname;
      if (path !== "/api/voice/service" && !path.startsWith("/api/voice/service/")) return false;
      const method = req.method ?? "GET";
      if (method === "GET" && path === "/api/voice/service") return (send(res, 200, service.view(), noStore), true);
      if (!checkOrigin(req)) return (send(res, 403, { error: "forbidden origin" }), true);
      try {
        if (method === "POST" && path === "/api/voice/service/test") {
          requireJson(req);
          return (send(res, 200, { result: await service.test(parseDraft(await readBody(req, 4096))) }, noStore), true);
        }
        if (method === "PUT" && path === "/api/voice/service") {
          requireJson(req);
          return (send(res, 200, await service.save(parseDraft(await readBody(req, 4096))), noStore), true);
        }
        if (method === "PATCH" && path === "/api/voice/service") {
          requireJson(req);
          return (send(res, 200, await service.setEnabled(((await readBody(req, 1024)) ?? {}).enabled), noStore), true);
        }
        if (method === "DELETE" && path === "/api/voice/service")
          return (send(res, 200, await service.remove(), noStore), true);
        if (method === "POST" && path === "/api/voice/service/transcribe") {
          // A non-form content type means a cross-site page can't send this without a CORS preflight.
          if (!/^audio\/wav\b/i.test(String(req.headers["content-type"] ?? "")))
            throw Object.assign(new Error("content-type must be audio/wav"), { status: 415 });
          const mode = url.searchParams.get("mode") ?? "mixed";
          if (!isDictationMode(mode)) throw Object.assign(new Error("Unknown dictation mode."), { status: 400 });
          const text = await service.transcribe(await readRaw(req, MAX_AUDIO_BYTES), {
            mode,
            hint: parseHint(url.searchParams.get("hint")),
            lang: url.searchParams.get("lang") ?? undefined,
          });
          return (send(res, 200, { text }, noStore), true);
        }
      } catch (error) {
        const status = (error as { status?: number }).status;
        if (typeof status === "number" && status >= 400 && status < 600)
          return (send(res, status, { error: (error as Error).message }, noStore), true);
        throw error;
      }
      return (send(res, 404, { error: "not found" }), true);
    },
  };
}
