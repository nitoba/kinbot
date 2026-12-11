// A whole turn, the way T3 streams one: a message that says "scripted turn" goes through getting ready, thinking, a command
// that runs and ends, the reply's empty first record (T3 writes it a moment before the first words), the words as they come,
// one more command and the end. Every moment the chat's one loading line has to survive. No model runs.
import type { FixtureItem, FixtureRun, FixtureThread } from "./fixture-scenarios.mts";

export const isScriptedTurn = (text: unknown) => typeof text === "string" && /\bscripted turn\b/i.test(text);
/** How long each moment lasts. */
export const TURN_STEP_MS = 1500;

const now = () => new Date().toISOString();
const end = (entry: FixtureItem, extra: object = {}) =>
  Object.assign(entry, { status: "completed", completedAt: now(), updatedAt: now(), ...extra });

export function playTurn(
  thread: FixtureThread,
  run: FixtureRun,
  entries: FixtureItem[],
  item: (threadId: string, ordinal: number, type: string, extra: Partial<FixtureItem>) => FixtureItem,
  publish: () => void,
  stepMs = TURN_STEP_MS,
) {
  const add = (type: string, extra: object) => {
    const made = item(thread.id, entries.length + 1, type, {
      runId: run.id,
      status: "running",
      startedAt: now(),
      completedAt: null,
      updatedAt: now(),
      ...extra,
    } as Partial<FixtureItem>);
    entries.push(made);
    return made;
  };
  let command: FixtureItem, reply: FixtureItem, thought: FixtureItem;
  const moments = [
    () => {
      run.status = "running";
      thought = add("reasoning", { text: "Where to look" });
    },
    () => {
      end(thought);
      command = add("command_execution", { title: "Command", input: "ls -la docs", output: "" });
    },
    () => end(command, { output: "README.md", exitCode: 0 }),
    () => (reply = add("assistant_message", { text: "", streaming: true })),
    () => Object.assign(reply, { text: "I found the folder. Let me", updatedAt: now() }),
    () => end(reply, { text: "I found the folder. Let me check one file.", streaming: false }),
    () => (command = add("command_execution", { title: "Command", input: "cat docs/README.md", output: "" })),
    () => end(command, { output: "# Docs", exitCode: 0 }),
    () => {
      const last = add("assistant_message", { text: "All set." });
      end(last);
      Object.assign(run, { status: "completed", completedAt: now() });
      Object.assign(thread, {
        status: "idle",
        activityRunStatus: null,
        activeRunId: null,
        latestRunCompletedAt: now(),
        updatedAt: now(),
      });
    },
  ];
  run.status = "preparing";
  const play = (index: number) =>
    setTimeout(() => {
      // Stopped meanwhile: the script stops too.
      if (run.status !== "running" && run.status !== "preparing") return;
      moments[index]!();
      publish();
      if (index + 1 < moments.length) play(index + 1);
    }, stepMs).unref();
  play(0);
}
