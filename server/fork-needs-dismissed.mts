// fork: the failures dismissed from Needs you, and their routes. One small JSON file, <appDir>/needs-dismissed.json, written whole
// (replaceFile) by one writer at a time like the onboarding file, so a dismiss on the phone empties the list on the desktop too.
// The model (a dismissal is a thread plus the time of its failed run; a newer failure of the same chat comes back; old entries
// are pruned) is shared/fork-needs-dismissed.mts.
//   GET  /api/needs/dismissed  -> { dismissed: { [threadId]: failedAt } }
//   POST /api/needs/dismissed  { id, at } -> { dismissed }; 400 for anything else
// A change is sent to `onChange` (the gateway puts it on /api/events as `needs-dismissed`), so another tab or device follows at once.
import { promises as fs } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import path from "node:path";
import {
  dismiss,
  parseDismissal,
  parseDismissed,
  pruneDismissed,
  type Dismissal,
  type Dismissed,
} from "../shared/fork-needs-dismissed.mts";
import { replaceFile } from "./fork-safe-write.mts";

export type DismissedStore = ReturnType<typeof createDismissedStore>;

export function createDismissedStore({
  file,
  now = Date.now,
  onChange = () => {},
}: {
  file: string;
  now?: () => number;
  /** Called with the new list after every change that was saved. */
  onChange?: (dismissed: Dismissed) => void;
}) {
  let state: Dismissed | null = null;
  let chain: Promise<unknown> = Promise.resolve();

  /** The file's list, pruned; a file that can't be read is an empty list (nothing is hidden by mistake). */
  async function read(): Promise<Dismissed> {
    if (state) return state;
    let raw: unknown;
    try {
      raw = JSON.parse(await fs.readFile(file, "utf8"));
    } catch {
      raw = null;
    }
    return (state = pruneDismissed(parseDismissed(raw), now()));
  }

  const queued = <T,>(job: () => Promise<T>): Promise<T> => {
    const next = chain.then(job);
    chain = next.catch(() => {});
    return next;
  };

  return {
    /** The list now: an entry that aged out since it was read is gone. */
    get: () => queued(async () => (state = pruneDismissed(await read(), now()))),
    dismiss: ({ id, at }: Dismissal) =>
      queued(async () => {
        const before = await read();
        const next = dismiss(before, id, at, now());
        if (next === before) return before;
        await fs.mkdir(path.dirname(file), { recursive: true });
        await replaceFile(file, JSON.stringify(next, null, 2) + "\n");
        state = next;
        onChange(next);
        return next;
      }),
  };
}

const ROUTE = "/api/needs/dismissed";

export function createDismissedRoutes({
  store,
  send,
  readBody,
  requireJson,
  checkOrigin,
  now = Date.now,
}: {
  store: DismissedStore;
  send: (res: ServerResponse, status: number, body: unknown, headers?: Record<string, string>) => void;
  readBody: (req: IncomingMessage, limit?: number) => Promise<any>;
  requireJson: (req: IncomingMessage) => void;
  checkOrigin: (req: IncomingMessage) => boolean;
  now?: () => number;
}) {
  const noStore = { "cache-control": "no-store" };
  return {
    async handle(req: IncomingMessage, res: ServerResponse, url: URL): Promise<boolean> {
      if (url.pathname !== ROUTE) return false;
      if (req.method === "GET") return (send(res, 200, { dismissed: await store.get() }, noStore), true);
      if (req.method !== "POST") return false;
      if (!checkOrigin(req)) return (send(res, 403, { error: "forbidden origin" }), true);
      requireJson(req);
      const dismissal = parseDismissal(await readBody(req, 4 << 10), now());
      // `in`, not `.ok`: the web tests type-check this file without strictNullChecks, where `.ok` doesn't narrow.
      if ("error" in dismissal)
        return (send(res, 400, { error: dismissal.error, code: "bad-dismissal" }, noStore), true);
      return (send(res, 200, { dismissed: await store.dismiss(dismissal.value) }, noStore), true);
    },
  };
}
