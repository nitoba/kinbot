// fork: the first-run guide's state and its routes (docs/design/ROUND-APP.md, R6; shared/fork-onboarding.mts is the model).
// One small JSON file, <appDir>/onboarding.json, kept the way auto-update.json is: it works with no browser open and
// survives a restart. A new install is seeded `active` at its first start and an install that already ran `done`, so the
// guide never turns up on someone who has been using Kinbot.
//   GET  /api/onboarding  -> { state }
//   POST /api/onboarding  { op, … } (an action of shared/fork-onboarding.mts) -> { state }; 400 for anything else
// A change is broadcast to `onChange` (the gateway sends it on its /api/events stream as `onboarding`), so another tab or
// device follows at once: "finished on another device" comes from this.
import { existsSync, promises as fs } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import path from "node:path";
import {
  applyOnboarding,
  parseAction,
  parseState,
  seedState,
  type OnboardingState,
} from "../shared/fork-onboarding.mts";
import { replaceFile } from "./fork-safe-write.mts";

export type OnboardingStore = ReturnType<typeof createOnboardingStore>;

export function createOnboardingStore({
  file,
  now = Date.now,
  onChange = () => {},
}: {
  file: string;
  now?: () => number;
  /** Called with the new state after every change that was saved. */
  onChange?: (state: OnboardingState) => void;
}) {
  let state: OnboardingState | null = null;
  let chain: Promise<unknown> = Promise.resolve();

  async function save(next: OnboardingState) {
    await fs.mkdir(path.dirname(file), { recursive: true });
    await replaceFile(file, JSON.stringify(next, null, 2) + "\n");
    state = next;
    return next;
  }

  /** The file's state; a file that can't be read as one is "done", because the guide must never surprise anybody. */
  async function read(): Promise<OnboardingState> {
    if (state) return state;
    let raw: unknown;
    try {
      raw = JSON.parse(await fs.readFile(file, "utf8"));
    } catch {
      raw = null;
    }
    const parsed = parseState(raw);
    return (state = parsed.ok ? parsed.value : seedState("existing", now()));
  }

  const queued = <T,>(job: () => Promise<T>): Promise<T> => {
    const next = chain.then(job);
    chain = next.catch(() => {});
    return next;
  };

  return {
    get: () => queued(read),
    /**
     * Called once at the gateway's start: no file means the person hasn't been through it, so a first start ever begins the
     * guide and an install that already ran has it done. A file that is there is left alone.
     */
    seed: (firstStart: boolean) =>
      queued(async () => (existsSync(file) ? read() : save(seedState(firstStart ? "new" : "existing", now())))),
    apply: (action: Parameters<typeof applyOnboarding>[1]) =>
      queued(async () => {
        const before = await read();
        const next = applyOnboarding(before, action, now());
        if (next === before) return before;
        await save(next);
        onChange(next);
        return next;
      }),
  };
}

const ROUTE = "/api/onboarding";

export function createOnboardingRoutes({
  store,
  send,
  readBody,
  requireJson,
  checkOrigin,
}: {
  store: OnboardingStore;
  send: (res: ServerResponse, status: number, body: unknown, headers?: Record<string, string>) => void;
  readBody: (req: IncomingMessage, limit?: number) => Promise<any>;
  requireJson: (req: IncomingMessage) => void;
  checkOrigin: (req: IncomingMessage) => boolean;
}) {
  const noStore = { "cache-control": "no-store" };
  return {
    async handle(req: IncomingMessage, res: ServerResponse, url: URL): Promise<boolean> {
      if (url.pathname !== ROUTE) return false;
      if (req.method === "GET") return (send(res, 200, { state: await store.get() }, noStore), true);
      if (req.method !== "POST") return false;
      if (!checkOrigin(req)) return (send(res, 403, { error: "forbidden origin" }), true);
      requireJson(req);
      const action = parseAction(await readBody(req, 4 << 10));
      if (!action.ok) return (send(res, 400, { error: action.error, code: "bad-action" }, noStore), true);
      return (send(res, 200, { state: await store.apply(action.value) }, noStore), true);
    },
  };
}
