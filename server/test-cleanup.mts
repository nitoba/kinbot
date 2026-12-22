// What a test sets up is undone in reverse. Node's and Bun's `t.after` run in the order they were added, so a helper's "remove the
// folder" ran before the test's "stop what writes in it", and a cleanup that threw skipped the ones after it, which left a server
// running and the run hanging.
import { rmSync } from "node:fs";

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

/**
 * Removes a test's folder something may still be writing in for a moment (a worker on its way out). `rmSync`'s own `maxRetries` empties a
 * folder once and then only tries to remove it again, so one late file keeps it for good; and it holds this process still meanwhile.
 */
export async function removeFolder(dir: string): Promise<void> {
  for (let tries = 1; ; tries++)
    try {
      return rmSync(dir, { recursive: true, force: true });
    } catch (error) {
      if (tries === 50 || !["ENOTEMPTY", "EBUSY", "EPERM"].includes((error as NodeJS.ErrnoException).code ?? ""))
        throw error;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
}
