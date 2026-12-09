// Settings → Updates keeps saying what happened to the last update when it didn't stay, until the next one changes
// it: "Update undone: <why>. Kinbot is on v…" (rolled back), "v… is waiting" (held back until T3 Code changes or answers) or
// "v… wasn't installed" (stopped for good: download, backup, interrupted). The toast says it once; this is where the person finds it again.
import { ClockIcon, TriangleAlertIcon, Undo2Icon } from "../../icons";
import type { LastUpdate } from "../../lib/api";
import { updateOutcome } from "../../lib/kinbot/updateOutcome";

export function UpdateOutcome({ last, running }: { last: LastUpdate | null | undefined; running: string }) {
  const outcome = updateOutcome(last, running);
  if (!outcome) return null;
  const Icon = outcome.kind === "undone" ? Undo2Icon : outcome.kind === "failed" ? TriangleAlertIcon : ClockIcon;
  return (
    <div
      role="status"
      data-testid="update-outcome"
      data-kind={outcome.kind}
      className="pop-in mb-4 flex items-start gap-3 rounded-xl border border-warn bg-warn-bg px-3.5 py-3 text-warn-text"
    >
      <Icon size={16} aria-hidden="true" className="mt-0.5 shrink-0" />
      <p className="min-w-0 flex-1 text-[13px] leading-5">
        <strong className="font-semibold">{outcome.title}.</strong> {outcome.detail}
      </p>
    </div>
  );
}
