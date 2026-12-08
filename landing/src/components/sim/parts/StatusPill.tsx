import type { Status } from '../types';

const tone: Record<Status, string> = {
  working: 'green',
  thinking: 'green',
  waiting: 'amber',
  done: 'done',
  stuck: 'red',
  ready: 'muted',
  asleep: 'muted',
};

/** "Working", "Waiting for you", "Done": the one-word state of a bot. */
export function StatusPill({ status, label }: { status: Status; label: string }) {
  return (
    <span className="sim-pill" data-tone={tone[status]} key={`${status}-${label}`}>
      {status === 'working' || status === 'thinking' ? <i /> : null}
      {label}
    </span>
  );
}

/** A small coloured dot for the same state, when there is no room for the word. */
export function StatusDot({ status }: { status: Status }) {
  return <i className="sim-dot" data-tone={tone[status]} data-live={status === 'working' || status === 'thinking' ? 'true' : undefined} />;
}
