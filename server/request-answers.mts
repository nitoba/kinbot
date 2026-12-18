// Who answered what a bot waited on (organizations stage 2.9): "Already answered by Ana at 14:05". One small JSON file, written
// whole by one writer at a time. The first to claim a request wins; the claim is taken before T3 is asked and given back when
// T3 refuses, so two people acting at once never both answer, and a failed answer can be tried again.
import { promises as fs } from "node:fs";
import path from "node:path";
import type { RequestAnswer } from "../shared/room-people.mts";
import { replaceFile } from "./safe-write.mts";

export type AnswerRecord = RequestAnswer & { roomId: string };
export type AnswerStore = ReturnType<typeof createAnswerStore>;

const KEEP_MS = 7 * 24 * 3600_000;
const MAX_KEPT = 500;

export function createAnswerStore({ file, now = Date.now }: { file?: string; now?: () => number } = {}) {
  let state: Record<string, AnswerRecord> | null = null;
  let chain: Promise<unknown> = Promise.resolve();
  const queued = <T,>(job: () => Promise<T>): Promise<T> => {
    const next = chain.then(job);
    chain = next.catch(() => {});
    return next;
  };

  const read = async (): Promise<Record<string, AnswerRecord>> => {
    if (state) return state;
    let raw: unknown = null;
    if (file)
      raw = await fs.readFile(file, "utf8").then(
        (text) => JSON.parse(text) as unknown,
        () => null,
      );
    const kept: Record<string, AnswerRecord> = {};
    if (raw && typeof raw === "object" && !Array.isArray(raw))
      for (const [key, value] of Object.entries(raw)) {
        const one = value as Partial<AnswerRecord> | null;
        if (
          one &&
          typeof one.at === "string" &&
          Number.isFinite(Date.parse(one.at)) &&
          typeof one.roomId === "string" &&
          typeof one.by?.personId === "string" &&
          typeof one.by.name === "string"
        )
          kept[key] = {
            roomId: one.roomId,
            at: one.at,
            by: { personId: one.by.personId, name: one.by.name, serverOwner: one.by.serverOwner === true },
            ...(one.decision === "accept" || one.decision === "decline" ? { decision: one.decision } : {}),
          };
      }
    return (state = kept);
  };

  const write = async (next: Record<string, AnswerRecord>) => {
    const fresh = Object.entries(next)
      .filter(([, one]) => Date.parse(one.at) >= now() - KEEP_MS)
      .toSorted((a, b) => Date.parse(b[1].at) - Date.parse(a[1].at))
      .slice(0, MAX_KEPT);
    state = Object.fromEntries(fresh);
    if (!file) return;
    await fs.mkdir(path.dirname(file), { recursive: true });
    await replaceFile(file, `${JSON.stringify(state, null, 2)}\n`, 0o600);
  };

  return {
    /**
     * Takes the request for `by`, unless somebody did already: then who. `outdated` says a record answers an earlier request
     * that had the same id (T3 reuses them): that one is no answer to this, and is replaced.
     */
    claim: (key: string, record: AnswerRecord, outdated: (existing: AnswerRecord) => boolean = () => false) =>
      queued(async (): Promise<{ won: true } | { won: false; existing: AnswerRecord }> => {
        const before = await read();
        const existing = before[key];
        if (existing && !outdated(existing)) return { won: false, existing };
        await write({ ...before, [key]: record });
        return { won: true };
      }),
    /** Gives a claim back (T3 refused the answer): somebody may try again. Only the claim of `personId` goes. */
    release: (key: string, personId: string) =>
      queued(async () => {
        const before = await read();
        if (before[key]?.by.personId !== personId) return;
        const { [key]: _gone, ...rest } = before;
        await write(rest);
      }),
    get: (key: string) => queued(async () => (await read())[key] ?? null),
    /** What was answered in a room within `withinMs` (the "answered by" the second person sees). */
    recent: (roomId: string, withinMs: number) =>
      queued(async () =>
        Object.entries(await read()).filter(
          ([, one]) => one.roomId === roomId && Date.parse(one.at) >= now() - withinMs,
        ),
      ),
  };
}
