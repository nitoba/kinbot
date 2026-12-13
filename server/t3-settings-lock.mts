// One read-change-write of a machine's T3 settings at a time. T3 replaces a project's whole
// `projectSettingsOverrides` entry, so when two writers (the MCP settings page and a Bot's own tools sync) both read
// before either writes, the second write undoes the first (#320). Every such writer goes through here.

const queues = new Map<string, Promise<unknown>>();

/** Runs `work` after every earlier settings write on the same machine has finished (or failed). */
export function withSettingsLock<T>(environmentId: string | null | undefined, work: () => Promise<T>): Promise<T> {
  const key = !environmentId || environmentId === "local" ? "local" : environmentId;
  const next = (queues.get(key) ?? Promise.resolve()).then(work, work);
  const tail = next.then(
    () => {},
    () => {},
  );
  queues.set(key, tail);
  void tail.then(() => {
    if (queues.get(key) === tail) queues.delete(key);
  });
  return next;
}
