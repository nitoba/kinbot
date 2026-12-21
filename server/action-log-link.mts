// The organization's log, when this Kinbot has one (server/action-log.mts, built apart): roles say what happened to it through
// here. Without that module nothing is logged and nothing fails.

/** One thing that happened in an organization. Never a word, a title or a time of a conversation. */
export type ActionEvent = {
  orgId: string;
  actor: { personId: string | null; serverOwner: boolean };
  kind: string;
  subject: { type: string; id: string; name: string };
  details: Record<string, unknown>;
};
export type LogEvent = (event: ActionEvent) => void;

type ActionLog = { logEvent?: (event: ActionEvent) => unknown };

/** `logEvent` of the log's module, found when the first event comes; `load` is how it is looked for. */
export function createActionLogLink(
  load: () => Promise<ActionLog> = () => import(new URL("./action-log.mts", import.meta.url).href),
  report: (line: string) => void = (line) => console.warn(line),
): LogEvent {
  let found: Promise<ActionLog | null> | null = null;
  return (event) => {
    found ??= load().catch(() => null);
    void found
      .then((log) => log?.logEvent?.(event))
      .catch((error) => report(`[action-log] ${(error as Error).message}`));
  };
}
