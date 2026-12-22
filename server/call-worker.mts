// The thread a call is read on for its approval card (call-reader.mts): it reads the calls it was given, says what it found, and ends.
import { isMainThread, parentPort, workerData } from "node:worker_threads";
import { CallRefused } from "./call-caps.mts";
import { toolSubject, type CallBase, type CallRead } from "./call-subject.mts";

export type ReadTask = { input: unknown; base: CallBase }[];
export type ReadAnswer = { ready: true } | { reads: CallRead[] } | { refused: string } | { failed: string };

/** Reads the calls here and now. */
export async function readTask(task: ReadTask): Promise<{ reads: CallRead[] } | { refused: string }> {
  const reads: CallRead[] = [];
  try {
    for (const { input, base } of task) reads.push(await toolSubject(input, base));
  } catch (error) {
    if (error instanceof CallRefused) return { refused: error.message };
    throw error;
  }
  return { reads };
}

if (!isMainThread && parentPort && (workerData as { readCalls?: unknown } | null)?.readCalls) {
  const port = parentPort;
  const say = (answer: ReadAnswer) => port.postMessage(answer);
  // Loading this file is not reading the call: the time it has starts here.
  say({ ready: true });
  readTask((workerData as { readCalls: ReadTask }).readCalls).then(say, (error: unknown) =>
    say({ failed: error instanceof Error ? error.message : String(error) }),
  );
}
