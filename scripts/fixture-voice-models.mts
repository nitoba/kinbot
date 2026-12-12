// The fake T3's speech models (scenario "dictation"): the routes T3 0.1.16 serves under /api/voice, with downloads that
// move, stop and go on from where they stopped, and the states the boards draw ("40 · Dictation") within reach:
//   POST /fixture/voice/preset {name}        fresh (nothing on disk) | in-use (Parakeet Ultra in use) | board (in use, one
//                                            more ready, one downloading at 42% and held there)
//   POST /fixture/voice/next {fail}          the next download stops at 40%: "network" | "no-space"
//   POST /fixture/voice/t3-remove {modelId}  T3's own window deleted it
//   POST /fixture/voice/down {down}          T3 stops answering these routes (503)
//   POST /fixture/voice/speed {perSecond}    bytes a download gains per second (0 holds it)
// Invented figures, in the shape T3 returns them.
import type http from "node:http";

type Score = { grade: string; errorPercent: number };
type Model = {
  id: string;
  name: string;
  description: string;
  size: number;
  languages: string[];
  recommended: boolean;
  supportsStreaming: boolean;
  supportsLanguageDetection: boolean;
  supportsTranslation: boolean;
  active: boolean;
  state: "downloadable" | "downloading" | "verifying" | "installed";
  downloaded?: number;
  benchmark: { accuracy: Record<string, Score>; secondsPer30s: { cpu: number | null; accelerated: number | null } };
};

const MB = 1_000_000;
const EUROPE = "bg cs da de el en es et fi fr hr hu it lt lv mt nl pl pt ro ru sk sl sv uk".split(" ");
const MANY = (count: number) =>
  [
    ...EUROPE,
    ..."ja zh ko ar hi tr vi th id ms he fa ur bn ta te mr gu kn ml pa sw af sq hy az eu be bs ca cy eo gl is ka kk km lo mk mn ne no oc sr si so tl tg tk tt uz yi yo".split(
      " ",
    ),
  ].slice(0, count);
const grade = (errorPercent: number): Score => ({
  errorPercent,
  grade:
    errorPercent < 3
      ? "A+"
      : errorPercent < 4
        ? "A"
        : errorPercent < 5
          ? "A-"
          : errorPercent < 6.5
            ? "B+"
            : errorPercent < 8
              ? "B"
              : errorPercent < 10
                ? "B-"
                : errorPercent < 14
                  ? "C"
                  : "D",
});
/** The same model scores a little worse away from English. */
const accuracy = (languages: string[], pt: number) =>
  Object.fromEntries(
    ["en", "pt", "es", "fr", "de", "ja"]
      .filter((code) => languages.includes(code))
      .map((code) => [code, grade(Math.round((code === "en" ? pt * 0.8 : code === "ja" ? pt * 1.5 : pt) * 10) / 10)]),
  );

/** What T3 says about each model, in English (the showcase scenario's English screens; the board's own words are Portuguese). */
const ENGLISH: Record<string, string> = {
  "parakeet-ultra": "Very accurate and answers right away.",
  "whisper-small": "Takes little space and speaks almost everything.",
  "whisper-large-v3": "Accurate in almost every language.",
  "whisper-large-v3-turbo": "Accurate in many languages.",
  "canary-1b-v2": "Small and accurate, for European languages.",
  "nemotron-streaming-3.5": "Shows the text while you talk.",
  "voxtral-mini-3b": "Very accurate, but wants a powerful computer.",
  "whisper-medium": "A middle ground between Small and Large.",
  "whisper-base": "Light, for an older computer.",
  "whisper-tiny": "The smallest of all; makes many mistakes.",
  "moonshine-base": "English only, very fast.",
  "granite-speech-8b": "Large; not measured on this kind of computer.",
};

function catalog(english = false): Model[] {
  return catalogInPortuguese().map((model) =>
    english ? { ...model, description: ENGLISH[model.id] ?? model.description } : model,
  );
}

function catalogInPortuguese(): Model[] {
  const model = (
    id: string,
    name: string,
    description: string,
    sizeMb: number,
    languages: string[],
    pt: number | null,
    cpu: number | null,
    extra: Partial<Model> = {},
  ): Model => ({
    id,
    name,
    description,
    size: sizeMb * MB,
    languages,
    recommended: false,
    supportsStreaming: false,
    supportsLanguageDetection: languages.length > 1,
    supportsTranslation: false,
    active: false,
    state: "downloadable",
    benchmark: {
      accuracy: pt === null ? { en: grade(4.1) } : accuracy(languages, pt),
      secondsPer30s: { cpu, accelerated: cpu === null ? null : Math.round(cpu * 4) / 10 },
    },
    ...extra,
  });
  return [
    model("parakeet-ultra", "Parakeet Ultra", "Acerta muito e responde na hora.", 740, EUROPE, 4.2, 1.3, {
      recommended: true,
    }),
    model("whisper-small", "Whisper Small", "Ocupa pouco espaço e fala quase tudo.", 270, MANY(99), 7.7, 2.6),
    model("whisper-large-v3", "Whisper Large v3", "Preciso em quase todos os idiomas.", 1700, MANY(100), 3.9, 15),
    model("whisper-large-v3-turbo", "Whisper Large v3 Turbo", "Preciso em muitos idiomas.", 886, MANY(99), 4.6, 9.7),
    model("canary-1b-v2", "Canary 1B v2", "Pequeno e preciso, para idiomas da Europa.", 1100, EUROPE, 4.8, 2.1),
    model(
      "nemotron-streaming-3.5",
      "Nemotron Streaming 3.5",
      "Mostra o texto enquanto você fala.",
      751,
      EUROPE,
      8.9,
      1.8,
      {
        supportsStreaming: true,
      },
    ),
    model(
      "voxtral-mini-3b",
      "Voxtral Mini 3B",
      "Muito preciso, mas pede um computador forte.",
      5000,
      MANY(8),
      3.5,
      27.6,
    ),
    model("whisper-medium", "Whisper Medium", "Um meio-termo entre o Small e o Large.", 1500, MANY(99), 5.6, 8.4),
    model("whisper-base", "Whisper Base", "Leve, para um computador antigo.", 142, MANY(99), 12.6, 0.9),
    model("whisper-tiny", "Whisper Tiny", "O menor de todos; erra bastante.", 75, MANY(99), 19.4, 0.5),
    model("moonshine-base", "Moonshine Base", "Só inglês, muito rápido.", 60, ["en"], null, 0.4),
    model(
      "granite-speech-8b",
      "Granite Speech 8B",
      "Grande; não foi medido neste tipo de computador.",
      8200,
      EUROPE,
      3.8,
      null,
    ),
  ];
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

type Pending = { resolve: (status: number, body: unknown) => void; failAt?: number; fail?: "network" | "no-space" };

export function createVoiceModelsFixture({ english = false }: { english?: boolean } = {}) {
  let models = catalog(english);
  let perSecond = 140 * MB;
  let down = false;
  let next: "network" | "no-space" | null = null;
  let loaded: "unloaded" | "loaded" | "busy" = "unloaded";
  const pending = new Map<string, Pending>();
  const timers = new Map<string, ReturnType<typeof setTimeout>>();
  const find = (id: unknown) => models.find((model) => model.id === id);
  const active = () => models.find((model) => model.active && model.state === "installed") ?? null;

  const finish = (id: string, status: number, body: unknown) => {
    const wait = pending.get(id);
    pending.delete(id);
    clearTimeout(timers.get(id));
    timers.delete(id);
    wait?.resolve(status, body);
  };

  const step = (id: string) => {
    const model = find(id);
    if (!model || model.state !== "downloading") return;
    const wait = pending.get(id);
    model.downloaded = Math.min(model.size, (model.downloaded ?? 0) + perSecond / 5);
    if (wait?.fail && wait.failAt !== undefined && model.downloaded >= wait.failAt) {
      model.downloaded = wait.failAt;
      model.state = "downloadable";
      return finish(
        id,
        wait.fail === "no-space" ? 507 : 502,
        wait.fail === "no-space"
          ? { error: "Not enough disk space.", reason: "insufficient_disk_space" }
          : { error: "A internet caiu no meio.", reason: "download_failed" },
      );
    }
    if (model.downloaded >= model.size) {
      model.state = "verifying";
      timers.set(
        id,
        setTimeout(() => {
          model.state = "installed";
          delete model.downloaded;
          finish(id, 200, { modelId: id });
        }, 1200),
      );
      return;
    }
    timers.set(
      id,
      setTimeout(() => step(id), 200),
    );
  };

  const preset = (name: string) => {
    for (const id of pending.keys()) finish(id, 200, { cancelled: true });
    models = catalog(english);
    perSecond = 140 * MB;
    next = null;
    down = false;
    loaded = "unloaded";
    if (name === "in-use" || name === "board") {
      Object.assign(find("parakeet-ultra")!, { state: "installed", active: true });
    }
    if (name === "board") {
      Object.assign(find("whisper-small")!, { state: "installed" });
      Object.assign(find("whisper-large-v3")!, { state: "downloading", downloaded: 714 * MB });
      perSecond = 0;
    }
  };

  const status = () => {
    const model = active();
    return {
      supported: true,
      state: model ? "ready" : "missing-model",
      modelId: model?.id ?? null,
      model: model?.name,
      size: model?.size,
      languages: model?.languages ?? [],
      supportsStreaming: model?.supportsStreaming ?? false,
      acceleration: "auto",
      benchmarkTier: "cpu",
      modelLoadState: model ? loaded : "unloaded",
      gpuDevices: [],
    };
  };

  return {
    /** Handles the request when it is one of these routes; false lets the fake T3 go on. */
    async http(req: http.IncomingMessage, url: URL, json: (status: number, body: unknown) => void): Promise<boolean> {
      const route = url.pathname;
      if (route.startsWith("/fixture/voice/") && req.method === "POST") {
        const body = await readJson(req);
        if (route === "/fixture/voice/preset") preset(String(body.name ?? "fresh"));
        else if (route === "/fixture/voice/next")
          next = body.fail === "no-space" || body.fail === "network" ? body.fail : null;
        else if (route === "/fixture/voice/t3-remove") {
          const model = find(body.modelId);
          if (model) Object.assign(model, { state: "downloadable", active: false, downloaded: undefined });
        } else if (route === "/fixture/voice/down") down = body.down === true;
        else if (route === "/fixture/voice/speed") {
          perSecond = Math.max(0, Number(body.perSecond) || 0);
          for (const model of models) if (model.state === "downloading" && !timers.has(model.id)) step(model.id);
        } else return false;
        json(200, { ok: true });
        return true;
      }
      const voice = route === "/api/voice/status" || route.startsWith("/api/voice/models");
      if (!voice) return false;
      if (down) {
        json(503, { error: "T3 is restarting." });
        return true;
      }
      if (route === "/api/voice/status" && req.method === "GET") {
        json(200, status());
        return true;
      }
      if (route === "/api/voice/models" && req.method === "GET") {
        json(200, { models: models.map((model) => ({ ...model })) });
        return true;
      }
      if (req.method !== "POST") return false;
      const body = await readJson(req);
      const model = find(body.modelId);
      const action = route.slice("/api/voice/models/".length);
      if (action === "prepare") {
        // T3 answers once the model is loaded.
        if (active() && loaded !== "loaded") {
          loaded = "busy";
          await new Promise((done) => setTimeout(done, 1500));
          loaded = "loaded";
        }
        json(200, status());
        return true;
      }
      if (action === "unload") {
        loaded = "unloaded";
        json(200, status());
        return true;
      }
      if (!model) {
        json(404, { error: "Unknown model.", reason: "unknown_model" });
        return true;
      }
      if (action === "download") {
        if (model.state === "installed") {
          json(200, { modelId: model.id });
          return true;
        }
        const fail = next ?? undefined;
        next = null;
        model.state = "downloading";
        model.downloaded ??= 0;
        await new Promise<void>((done) => {
          pending.set(model.id, {
            fail,
            failAt: fail ? Math.max(model.downloaded ?? 0, model.size * 0.4) : undefined,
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
        if (model.state === "downloading" || model.state === "verifying") model.state = "downloadable";
        finish(model.id, 200, { cancelled: true });
        json(200, { ok: true });
        return true;
      }
      if (action === "select") {
        if (model.state !== "installed") {
          json(409, { error: "Download it first.", reason: "not_installed" });
          return true;
        }
        for (const other of models) other.active = other.id === model.id;
        loaded = "unloaded";
        setTimeout(() => json(200, status()), 400);
        return true;
      }
      if (action === "remove") {
        Object.assign(model, { state: "downloadable", active: false, downloaded: undefined });
        setTimeout(() => json(200, { ok: true }), 400);
        return true;
      }
      return false;
    },
    close() {
      for (const id of pending.keys()) finish(id, 200, { cancelled: true });
      for (const timer of timers.values()) clearTimeout(timer);
    },
  };
}
