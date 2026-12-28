// A choice kept in THIS browser, one of a few words (the text size, the width of a conversation), live in every tab of it.
import { useSyncExternalStore } from "react";

export function deviceChoice<T extends string>(key: string, values: readonly T[]) {
  let memory: T | null = null; // when storage can't be written, the choice still holds until the page closes
  const listeners = new Set<() => void>();

  /** What this device chose, or null when it has not. Storage that cannot be read is "not chosen". */
  const get = (): T | null => {
    try {
      const value = localStorage.getItem(key);
      return values.find((one) => one === value) ?? memory;
    } catch {
      return memory;
    }
  };
  const subscribe = (listener: () => void) => {
    listeners.add(listener);
    window.addEventListener("storage", listener); // another tab of this browser changed it
    return () => {
      listeners.delete(listener);
      window.removeEventListener("storage", listener);
    };
  };
  /** Keeps the choice on this device and tells the page at once. */
  const set = (value: T) => {
    memory = value;
    try {
      localStorage.setItem(key, value);
    } catch {
      /* A browser that won't store it still shows the choice until the page closes. */
    }
    for (const listener of listeners) listener();
  };
  /** This device's choice, live; null until it has chosen. */
  const use = (): T | null => useSyncExternalStore(subscribe, get, () => null);
  return { get, set, subscribe, use };
}
