// T3's shell as it is now. T3 Code has no `getShellSnapshot` RPC (it is an internal service call there; checked against the method
// list in the installed app.asar), so the shell is read the way T3's own app reads it: the first `snapshot` item of
// `orchestration.subscribeShell`, after which the stream is cancelled.

type ShellStream = { done: Promise<unknown>; cancel: () => void };

/** Opens `orchestration.subscribeShell` with the given payload on some T3 (a client, an adapter or a machine in the pool). */
export type OpenShellStream = (payload: object, onItem: (item: any) => void) => ShellStream | Promise<ShellStream>;

/**
 * The first shell snapshot T3 sends. Sent with no options it is complete: idle subagents and older settled threads are left out
 * only when asked to (`omitIdleSubagents`, `omitOlderSettled`), and the archived threads come as `archivedThreads`. Rejects when T3
 * ends the stream first, refuses it, or sends nothing within `timeoutMs` (which counts the connection too).
 */
export async function firstShellSnapshot<T extends object>(open: OpenShellStream, timeoutMs = 15_000): Promise<T> {
  let handle: ShellStream | undefined;
  let over = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const stop = (stream: ShellStream | undefined) => {
    try {
      stream?.cancel();
    } catch {
      /* already over */
    }
  };
  try {
    return await new Promise<T>((resolve, reject) => {
      timer = setTimeout(() => reject(new Error("T3 Code didn't send its shell snapshot in time.")), timeoutMs);
      (timer as { unref?: () => void }).unref?.();
      Promise.resolve()
        .then(() =>
          open({}, (item) => {
            if (item?.kind === "snapshot" && item.snapshot) resolve(item.snapshot as T);
          }),
        )
        .then((stream) => {
          if (over) return stop(stream);
          handle = stream;
          stream.done.then(() => reject(new Error("T3 Code ended the shell stream before its snapshot.")), reject);
        }, reject);
    });
  } finally {
    over = true;
    clearTimeout(timer);
    stop(handle);
  }
}
