// What a test sets up is undone in reverse. Node's and Bun's `t.after` run in the order they were added, so a helper's "remove the
// folder" ran before the test's "stop what writes in it", and a cleanup that threw skipped the ones after it, which left a server
// running and the run hanging.
type Hooks = { after(fn: () => unknown): void };

const stacks = new WeakMap<Hooks, (() => unknown)[]>();

/**
 * Runs `fn` when the test `t` ends, last added first, whoever adds it (the test or a helper given `t`); every one runs, and their
 * failures are reported together.
 */
export function later(t: Hooks, fn: () => unknown): void {
  let stack = stacks.get(t);
  if (!stack) {
    const own: (() => unknown)[] = (stack = []);
    stacks.set(t, own);
    t.after(async () => {
      const errors: unknown[] = [];
      for (const cleanup of own.toReversed())
        try {
          await cleanup();
        } catch (error) {
          errors.push(error);
        }
      if (errors.length === 1) throw errors[0];
      if (errors.length > 1) throw new AggregateError(errors, "cleanups failed");
    });
  }
  stack.push(fn);
}
