// fork: a field's save state as a hook. `run(write)` shows Saving…, then Saved or the error; `retry()` repeats the write.
import { useEffect, useMemo, useState } from "react";
import { fieldSaver, IDLE, type FieldState } from "../../lib/fork/fieldSave";

export function useFieldSave() {
  const [state, setState] = useState<FieldState>(IDLE);
  const saver = useMemo(() => fieldSaver(setState), []);
  useEffect(() => saver.dispose, [saver]);
  return { state, run: saver.run, retry: saver.retry };
}

export type FieldSave = ReturnType<typeof useFieldSave>;
