// "Go on" of an answer that was cut and the buttons of what waits in line stand together (section 54), and each makes something begin
// in the same conversation: while one is being answered the others wait, or the second would pass the first.
import { create } from "zustand";

const usePressed = create<{ in: Record<string, true> }>(() => ({ in: {} }));
export const usePressing = (threadId: string) => usePressed((state) => !!state.in[threadId]);

/** Does `work` unless another one is still going in this conversation; whether it was done. */
export async function oneAtATime(threadId: string, work: () => Promise<unknown>): Promise<boolean> {
  if (usePressed.getState().in[threadId]) return false;
  usePressed.setState((state) => ({ in: { ...state.in, [threadId]: true } }));
  try {
    await work();
  } finally {
    usePressed.setState((state) => {
      const { [threadId]: _done, ...rest } = state.in;
      return { in: rest };
    });
  }
  return true;
}
