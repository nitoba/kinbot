// The `orchestration.*` RPC methods the real T3 Code answers, for the fake T3s the tests use: a fake that answers a method T3 doesn't
// have lets code that calls it pass its tests and then fail against T3 (#190: `orchestration.getShellSnapshot`).

/**
 * The `orchestration.*` methods the installed T3 Code (0.1.16-nightly.20261208) answers over its websocket, read from the method table
 * in its app.asar. A method that isn't here doesn't exist there (`orchestration.getShellSnapshot` is an internal service call, not an
 * RPC), so the fakes refuse it as T3 would.
 */
export const REAL_ORCHESTRATION_METHODS: ReadonlySet<string> = new Set(
  [
    "dispatchCommand",
    "forceStopThread",
    "getArchivedShellSnapshot",
    "getFullThreadDiff",
    "getNativeChildWork",
    "getOlderSettledThreads",
    "getThreadFamily",
    "getThreadLinkMetadata",
    "getThreadProjection",
    "getThreadTitles",
    "getTurnDiff",
    "getTurnItem",
    "getWorkflowScript",
    "getWorktreeThreadIds",
    "launchThread",
    "searchThread",
    "searchThreadStream",
    "searchThreads",
    "stopWorkflow",
    "subscribeCommandOutput",
    "subscribePromptSuggestion",
    "subscribeShell",
    "subscribeThread",
  ].map((name) => `orchestration.${name}`),
);

/** Why T3 would refuse `tag`, or null when it is a method T3 has (only `orchestration.*` is checked). */
export function unknownT3Method(tag: unknown): string | null {
  return typeof tag === "string" && tag.startsWith("orchestration.") && !REAL_ORCHESTRATION_METHODS.has(tag)
    ? `Unknown RPC method: ${tag}`
    : null;
}

/**
 * Makes a fake T3 client refuse what the real one would: its `call` rejects, and its `stream` throws, for an `orchestration.*` method
 * T3 doesn't have. The fake is changed in place and returned. `tagAt` is where the method name is in the arguments (1 for a pool, whose
 * first argument is the machine).
 */
export function realT3<T extends object>(fake: T, tagAt = 0): T {
  const target = fake as Record<string, unknown>;
  for (const key of ["call", "stream"] as const) {
    const inner = target[key];
    if (typeof inner !== "function") continue;
    target[key] = function (this: unknown, ...args: unknown[]) {
      const refusal = unknownT3Method(args[tagAt]);
      if (refusal) {
        if (key === "call") return Promise.reject(new Error(refusal));
        throw new Error(refusal);
      }
      return inner.apply(this, args);
    };
  }
  return fake;
}
