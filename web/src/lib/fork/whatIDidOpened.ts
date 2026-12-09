// fork: which "What I did" blocks already opened by themselves on this device (issue #64). A block that finds something opens
// once, for the latest turn only; this remembers that per run, so an old turn does not open again on every visit or reload and
// push the chat down. Per device on purpose: it is about what this screen already showed. Kept small: the newest runs only.
const KEY = "kinbot.whatIDid.opened";
const MAX = 400;

const store = () => {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
};

let memory: string[] | null = null;

function load(): string[] {
  if (memory) return memory;
  try {
    const saved: unknown = JSON.parse(store()?.getItem(KEY) ?? "[]");
    memory = Array.isArray(saved) ? saved.filter((id): id is string => typeof id === "string").slice(-MAX) : [];
  } catch {
    memory = [];
  }
  return memory;
}

/** Whether this run's block already opened by itself here. */
export const openedBefore = (runId: string) => load().includes(runId);

/** Remembers that this run's block opened by itself (or that the person opened or closed it: then it never opens again). */
export function markOpened(runId: string) {
  const list = load();
  if (list.includes(runId)) return;
  memory = [...list, runId].slice(-MAX);
  try {
    store()?.setItem(KEY, JSON.stringify(memory));
  } catch {
    /* storage full or off: this session still remembers */
  }
}

/** For tests: forget what this session read. */
export const forgetOpened = () => {
  memory = null;
};
