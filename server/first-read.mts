// A small store's file, read once and then held in memory (#387). The first read is shared by everyone who asks before it ends:
// with a read each, one that began before a save and ended after it put the old state back in memory, and the next save took it
// to the disk, over what had been saved.

/** `held`: what the store has in memory, if anything. `read` reads the file and sets it; one that fails is tried again by the next caller. */
export function firstRead<T>(held: () => T | null | undefined, read: () => Promise<T>): () => Promise<T> {
  let reading: Promise<T> | null = null;
  return async () =>
    held() ??
    (reading ??= read().finally(() => {
      reading = null;
    }));
}
