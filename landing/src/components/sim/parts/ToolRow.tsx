import { Check, LoaderCircle } from 'lucide-react';
import type { ToolRun } from '../types';

/** A tool call the bot is making: a spinner while it runs, a check and the result when it is done. */
export function ToolRow({ run }: { run: ToolRun }) {
  const done = run.doneAt !== undefined;
  return (
    <div className="sim-tool" data-done={done ? 'true' : undefined}>
      <span className="sim-tool__i">
        {done ? <Check size={12} strokeWidth={2.8} key="ok" className="sim-tool__ok" /> : <LoaderCircle size={12} strokeWidth={2.4} className="sim-spin" key="spin" />}
      </span>
      <span className={`sim-tool__l${done ? '' : ' sim-shimmer'}`}>{run.label}</span>
      {done && run.doneLabel ? <span className="sim-tool__r sim-mono">{run.doneLabel}</span> : null}
    </div>
  );
}
