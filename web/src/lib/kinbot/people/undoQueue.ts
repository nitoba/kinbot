// Dismissing a failure in a person's Needs you takes a few seconds to count (stage 2 leftover, board 46): the failure leaves the list at
// once and a line says "Failure dismissed · Undo"; only when the time passes is the dismissal sent to the gateway. Undo in
// that time sends nothing at all, and leaving the page sends what is waiting (nothing is lost by closing it). Pure, so a test
// can run it with its own clock.

/** How long Undo stays. */
export const UNDO_MS = 6_000;

export type UndoQueue<T extends { id: string }> = ReturnType<typeof createUndoQueue<T>>;

export function createUndoQueue<T extends { id: string }>({
  delayMs = UNDO_MS,
  commit,
  onChange = () => {},
  after = (run: () => void, ms: number) => setTimeout(run, ms) as unknown as number,
  cancel = (handle: number) => clearTimeout(handle),
}: {
  delayMs?: number;
  /** Sends the dismissal. Resolves false when the gateway didn't take it: the item comes back. `leaving`: the page is closing. */
  commit: (item: T, leaving?: boolean) => Promise<boolean>;
  /** The items waiting for Undo changed. */
  onChange?: (items: readonly T[]) => void;
  after?: (run: () => void, ms: number) => number;
  cancel?: (handle: number) => void;
}) {
  const waiting = new Map<string, { item: T; handle: number }>();
  const changed = () => onChange([...waiting.values()].map((entry) => entry.item));

  async function send(item: T, leaving = false): Promise<boolean> {
    const taken = await commit(item, leaving).catch(() => false);
    if (!taken) onFailed?.(item);
    return taken;
  }
  let onFailed: ((item: T) => void) | undefined;

  return {
    /** Hides `item` and starts the clock. The same item again restarts nothing. */
    start(item: T) {
      if (waiting.has(item.id)) return;
      const handle = after(() => {
        waiting.delete(item.id);
        changed();
        void send(item);
      }, delayMs);
      waiting.set(item.id, { item, handle });
      changed();
    },
    /** Takes the dismissal back: nothing was sent. False when it was already sent. */
    undo(id: string): boolean {
      const entry = waiting.get(id);
      if (!entry) return false;
      cancel(entry.handle);
      waiting.delete(id);
      changed();
      return true;
    },
    /** Sends what is waiting now. `leaving`: the tab is closing, and each request must outlive it. */
    async flush({ leaving = false }: { leaving?: boolean } = {}): Promise<void> {
      const entries = [...waiting.values()];
      for (const { handle } of entries) cancel(handle);
      waiting.clear();
      changed();
      await Promise.all(entries.map((entry) => send(entry.item, leaving)));
    },
    /** Called with an item the gateway refused, so the page can say so and show it again. */
    failed(handler: (item: T) => void) {
      onFailed = handler;
    },
    waiting: () => [...waiting.values()].map((entry) => entry.item),
  };
}
