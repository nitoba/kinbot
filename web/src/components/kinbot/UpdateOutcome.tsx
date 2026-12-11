// Settings → Updates keeps saying what happened to the last update when it didn't stay, until the next one changes
// it: "Update undone: <why>. Kinbot is on v…" (rolled back), "v… is waiting" (held back until T3 Code changes or answers) or
// "v… wasn't installed" (stopped for good: download, backup, interrupted). The toast says it once; this is where the person finds it again.
import { ClockIcon, TriangleAlertIcon, Undo2Icon } from "../../icons";
import type { LastUpdate } from "../../lib/api";
import { updateOutcome } from "../../lib/kinbot/updateOutcome";
import { Note } from "./finish";

export function UpdateOutcome({ last, running }: { last: LastUpdate | null | undefined; running: string }) {
  const outcome = updateOutcome(last, running);
  if (!outcome) return null;
  const Icon = outcome.kind === "undone" ? Undo2Icon : outcome.kind === "failed" ? TriangleAlertIcon : ClockIcon;
  return (
    <Note
      tone="warn"
      icon={<Icon size={17} />}
      title={`${outcome.title}. `}
      className="mb-4"
      data-testid="update-outcome"
      data-kind={outcome.kind}
    >
      {outcome.detail}
    </Note>
  );
}
