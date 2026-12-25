// A conversation from T3 for what the reserve model (#423) has to tell of it: all of it, or as much as T3 gives, said to be so (`cut`),
// where `whole-thread.mts` takes nothing less than all. `orchestration.getThreadProjection` answers with a
// window of the newest 75 or so items and doesn't say that it cut anything; `orchestration.subscribeThread` opens with all of it, or says
// it has more (`hasMoreHistory`). Read in T3's server bundle, nightly 0.1.17 of 2026-12-17.
import type { StoppedProjection } from "./reserve-continue.mts";

type Client = {
  stream: (
    tag: string,
    payload: unknown,
    onItem: (item: any) => void,
  ) => { done: Promise<unknown>; cancel: () => void };
};

export async function threadToTell(client: Client, threadId: string, timeoutMs = 20_000): Promise<StoppedProjection> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let stream: ReturnType<Client["stream"]> | undefined;
  try {
    return await new Promise<StoppedProjection>((resolve, reject) => {
      timer = setTimeout(() => reject(new Error("T3 didn't give the conversation in time")), timeoutMs);
      stream = client.stream(
        "orchestration.subscribeThread",
        { threadId, acceptBoundedSnapshot: false },
        (frame: { kind?: string; hasMoreHistory?: unknown; projection?: StoppedProjection | null } | null) => {
          if (frame?.kind !== "snapshot") return;
          const { projection } = frame;
          if (!Array.isArray(projection?.runs) || !Array.isArray(projection.turnItems))
            return reject(new Error("T3 gave no conversation"));
          resolve(frame.hasMoreHistory === true ? { ...projection, cut: true } : projection);
        },
      );
      stream.done.then(() => reject(new Error("T3 ended before the conversation came")), reject);
    });
  } finally {
    clearTimeout(timer);
    try {
      stream?.cancel();
    } catch {
      // The connection is gone, and what it was reading with it.
    }
  }
}
