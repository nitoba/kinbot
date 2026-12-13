// The fake T3's local voices (#304; scenarios "dictation" and the showcase): the routes T3 0.1.16 serves under
// /api/voice/synthesis, with downloads that move, stop and go on, and speech that plays (a soft tone, not a voice).
//   POST /fixture/reply-voices/preset {name}   fresh (nothing on disk) | board (Kokoro on disk, Pocket TTS downloading at
//                                              40% and held there; the default) | ready (Kokoro and Pocket TTS on disk)
//   POST /fixture/reply-voices/next {fail}     the next download stops at 40% with a network error
//   POST /fixture/reply-voices/t3-remove {modelId}  T3's own window deleted it
//   POST /fixture/reply-voices/down {down}     T3 stops answering these routes (503)
//   POST /fixture/reply-voices/speed {perSecond}  bytes a download gains per second (0 holds it)
// The catalog is a part of T3's own (names, voices, languages and sizes as T3 0.1.16 lists them).
import type http from "node:http";

type Install = { state: "downloadable" | "downloading" | "verifying" | "installed"; size: number; downloaded?: number };
type Model = {
  id: string;
  name: string;
  description: string;
  voices: string[];
  voiceNames?: Record<string, string>;
  languages: string[];
  recommended?: boolean;
  install: Install;
};

const MB = 1_000_000;
const KOKORO_VOICES = [
  ..."heart alloy aoede bella jessica kore nicole nova river sarah sky".split(" ").map((name) => `af_${name}`),
  ..."adam echo eric fenrir liam michael onyx puck santa".split(" ").map((name) => `am_${name}`),
  ..."bf_alice bf_emma bf_isabella bf_lily bm_daniel bm_fable bm_george bm_lewis".split(" "),
  ..."ef_dora em_alex em_santa ff_siwis hf_alpha hf_beta hm_omega hm_psi if_sara im_nicola".split(" "),
  ..."pf_dora pm_alex pm_santa".split(" "),
];
const POCKET_VOICES = "Alba Anna Eve Jane Charles George Michael Paul".split(" ");

const at = (size: number): Install => ({ state: "downloadable", size });

function catalog(): Model[] {
  return [
    {
      id: "kokoro-82m",
      name: "Kokoro",
      description: "Natural voices, most of them English.",
      voices: KOKORO_VOICES,
      languages: ["en", "es", "fr", "hi", "it", "pt"],
      recommended: true,
      install: at(189.6 * MB + 18 * MB),
    },
    {
      id: "qwen3-tts-1.7b",
      name: "Qwen3-TTS 1.7B",
      description: "The most natural voices, and the most accurate. Needs a GPU and about 7 GB of memory.",
      voices: ["Ryan", "Aiden", "Vivian", "Serena", "Dylan", "Eric", "Sohee"],
      languages: ["en", "zh", "ja", "ko", "de", "fr", "ru", "pt", "es", "it"],
      recommended: true,
      install: at(2817 * MB),
    },
    {
      id: "pocket-tts-portuguese",
      name: "Pocket TTS Português",
      description: "Small, and fast without a GPU.",
      voices: POCKET_VOICES,
      languages: ["pt"],
      install: at(127.9 * MB + 54 * MB),
    },
    {
      id: "pocket-tts-english",
      name: "Pocket TTS English",
      description: "Small, and fast without a GPU.",
      voices: POCKET_VOICES,
      languages: ["en"],
      install: at(127.9 * MB + 54 * MB),
    },
    {
      id: "piper-lessac",
      name: "Piper",
      description: "One English voice. Tiny, and fast on any computer.",
      voices: ["lessac"],
      voiceNames: { lessac: "Lessac" },
      languages: ["en"],
      install: at(62.7 * MB),
    },
  ];
}

/** A short soft tone as a WAV: the fixture's "speech", so a page plays something and its clock moves. */
function tone(seconds: number) {
  const rate = 16_000;
  const samples = Math.round(seconds * rate);
  const wav = Buffer.alloc(44 + samples * 2);
  wav.write("RIFF", 0);
  wav.writeUInt32LE(36 + samples * 2, 4);
  wav.write("WAVEfmt ", 8);
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20);
  wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(rate, 24);
  wav.writeUInt32LE(rate * 2, 28);
  wav.writeUInt16LE(2, 32);
  wav.writeUInt16LE(16, 34);
  wav.write("data", 36);
  wav.writeUInt32LE(samples * 2, 40);
  for (let index = 0; index < samples; index++) {
    const fade = Math.min(1, index / 800, (samples - index) / 800);
    const value = Math.sin((2 * Math.PI * 220 * index) / rate) * 0.08 * fade;
    wav.writeInt16LE(Math.round(value * 32767), 44 + index * 2);
  }
  return wav;
}

async function readJson(req: http.IncomingMessage) {
  let text = "";
  for await (const chunk of req) text += chunk;
  try {
    return JSON.parse(text || "{}") as Record<string, unknown>;
  } catch {
    return {};
  }
}

export function createReplyVoicesFixture() {
  let models = catalog();
  let perSecond = 60 * MB;
  let down = false;
  let failNext = false;
  const pending = new Map<string, { resolve: (status: number, body: unknown) => void; failAt?: number }>();
  const timers = new Map<string, ReturnType<typeof setTimeout>>();
  /** Speech asked for, by token: the text, for the test that reads what reached T3. */
  const spoken = new Map<string, { text: string; model: string; voice: string; language: string; speed: number }>();
  const find = (id: unknown) => models.find((model) => model.id === id);
  const list = () => ({
    defaultModel: "kokoro-82m",
    apiKeyProvider: null,
    supportsModelSelection: true,
    supportsVoiceSelection: true,
    speedAppliedByProvider: true,
    models: models.map((model) => ({ ...model, install: { ...model.install } })),
  });

  const finish = (id: string, status: number, body: unknown) => {
    const wait = pending.get(id);
    pending.delete(id);
    clearTimeout(timers.get(id));
    timers.delete(id);
    wait?.resolve(status, body);
  };
  const step = (id: string) => {
    const model = find(id);
    if (!model || model.install.state !== "downloading") return;
    const wait = pending.get(id);
    const install = model.install;
    install.downloaded = Math.min(install.size, (install.downloaded ?? 0) + perSecond / 5);
    if (wait?.failAt !== undefined && install.downloaded >= wait.failAt) {
      install.downloaded = wait.failAt;
      install.state = "downloadable";
      return finish(id, 502, { error: "The connection dropped." });
    }
    if (install.downloaded >= install.size) {
      install.state = "verifying";
      timers.set(
        id,
        setTimeout(() => {
          model.install = { state: "installed", size: install.size };
          finish(id, 200, list());
        }, 900),
      );
      return;
    }
    timers.set(
      id,
      setTimeout(() => step(id), 200),
    );
  };

  const preset = (name: string) => {
    for (const id of pending.keys()) finish(id, 200, list());
    models = catalog();
    perSecond = 60 * MB;
    down = false;
    failNext = false;
    if (name === "board" || name === "ready") find("kokoro-82m")!.install.state = "installed";
    if (name === "ready") find("pocket-tts-portuguese")!.install.state = "installed";
    if (name === "board") {
      const pocket = find("pocket-tts-portuguese")!;
      pocket.install = {
        state: "downloading",
        size: pocket.install.size,
        downloaded: Math.round(pocket.install.size * 0.4),
      };
      perSecond = 0;
    }
  };
  preset("board");

  return {
    spoken,
    /** Handles the request when it is one of these routes; false lets the fake T3 go on. */
    async http(
      req: http.IncomingMessage,
      url: URL,
      json: (status: number, body: unknown) => void,
      res: http.ServerResponse,
    ): Promise<boolean> {
      const route = url.pathname;
      if (route.startsWith("/fixture/reply-voices/") && req.method === "POST") {
        const body = await readJson(req);
        const action = route.slice("/fixture/reply-voices/".length);
        if (action === "preset") preset(String(body.name ?? "board"));
        else if (action === "next") failNext = body.fail === "network";
        else if (action === "t3-remove") {
          const model = find(body.modelId);
          if (model) model.install = { state: "downloadable", size: model.install.size };
        } else if (action === "down") down = body.down === true;
        else if (action === "speed") {
          perSecond = Math.max(0, Number(body.perSecond) || 0);
          for (const model of models)
            if (model.install.state === "downloading" && !timers.has(model.id)) step(model.id);
        } else return false;
        json(200, { ok: true });
        return true;
      }
      if (!route.startsWith("/api/voice/synthesis/")) return false;
      if (down) {
        json(503, { error: "T3 is restarting." });
        return true;
      }
      if (route === "/api/voice/synthesis/audio" && req.method === "GET") {
        const said = spoken.get(url.searchParams.get("token") ?? "");
        if (!said) {
          res.writeHead(404);
          res.end();
          return true;
        }
        const wav = tone(Math.min(12, Math.max(1.5, said.text.length / 15)));
        res.writeHead(200, { "content-type": "audio/wav", "content-length": wav.length, "cache-control": "no-store" });
        res.end(wav);
        return true;
      }
      if (route === "/api/voice/synthesis/local/models" && req.method === "GET") {
        json(200, list());
        return true;
      }
      if (req.method !== "POST") return false;
      const body = await readJson(req);
      if (route === "/api/voice/synthesis/local/prepare") {
        json(200, {});
        return true;
      }
      if (route === "/api/voice/synthesis/local/stream") {
        const model = find(body.model);
        if (!model || model.install.state !== "installed") {
          json(422, { _tag: "SpeechSynthesisError", provider: "local", reason: "missing-model" });
          return true;
        }
        if (typeof body.text !== "string" || !body.text || !model.voices.includes(String(body.voice))) {
          json(400, { error: "Invalid request." });
          return true;
        }
        const token = `fx-${spoken.size + 1}-${Date.now().toString(36)}`;
        spoken.set(token, {
          text: body.text,
          model: model.id,
          voice: String(body.voice),
          language: String(body.language),
          speed: Number(body.speed),
        });
        json(200, { token });
        return true;
      }
      const action = route.slice("/api/voice/synthesis/local/models/".length);
      const model = find(body.modelId);
      if (!model) {
        json(404, { error: "Unknown model." });
        return true;
      }
      if (action === "download") {
        if (model.install.state === "installed") {
          json(200, list());
          return true;
        }
        const fail = failNext;
        failNext = false;
        model.install.state = "downloading";
        model.install.downloaded ??= 0;
        await new Promise<void>((done) => {
          pending.set(model.id, {
            failAt: fail ? Math.max(model.install.downloaded ?? 0, model.install.size * 0.4) : undefined,
            resolve: (code, answer) => {
              json(code, answer);
              done();
            },
          });
          req.once("close", () => pending.get(model.id) && req.destroyed && done());
          step(model.id);
        });
        return true;
      }
      if (action === "cancel") {
        if (model.install.state === "downloading" || model.install.state === "verifying")
          model.install.state = "downloadable";
        finish(model.id, 200, list());
        json(200, list());
        return true;
      }
      if (action === "remove") {
        model.install = { state: "downloadable", size: model.install.size };
        setTimeout(() => json(200, list()), 300);
        return true;
      }
      return false;
    },
    close() {
      for (const id of pending.keys()) finish(id, 200, list());
      for (const timer of timers.values()) clearTimeout(timer);
    },
  };
}
