// fork: the part of the add dialog that says how the servers came out (issue #82, part 2; "MCP · verifying before save" and "MCP · failed
// or needs sign-in" in the state sheet): the line that shimmers while each one is started, then one row per server with what it said.
import { Check, KeyRound, X } from "lucide-react";
import type { ReactNode } from "react";
import { ShimmerText } from "./Shimmer";
import { Notice, StatusPill, type Tone } from "./ConnectorParts";
import type { AdderState, Outcome } from "./useAdder";

const TONE: Record<Outcome["status"], Tone> = {
  works: "good",
  "sign-in": "warn",
  failed: "bad",
  saved: "quiet",
  "not-saved": "bad",
};
const LABEL: Record<Outcome["status"], string> = {
  works: "Works",
  "sign-in": "Needs sign-in",
  failed: "Didn't start",
  saved: "Added",
  "not-saved": "Not added",
};

function Icon({ status }: { status: Outcome["status"] }) {
  const Glyph = status === "works" || status === "saved" ? Check : status === "sign-in" ? KeyRound : X;
  return (
    <span aria-hidden="true" className={status === "works" ? "kin-count" : undefined}>
      <Glyph size={15} strokeWidth={2.4} />
    </span>
  );
}

/** One row per server: what it is called, how it came out, and the words it gave. */
export function Outcomes({ outcomes }: { outcomes: readonly Outcome[] }) {
  return (
    <ul data-outcomes className="flex flex-col gap-2">
      {outcomes.map((outcome) => (
        <li
          key={outcome.name}
          data-outcome={outcome.status}
          className="kin-swap flex items-start gap-3 rounded-xl border border-line bg-fill-1 px-3.5 py-3"
        >
          <span className="mt-0.5 shrink-0 text-text-subtle">
            <Icon status={outcome.status} />
          </span>
          <span className="min-w-0 flex-1">
            <span className="block truncate text-[13.5px] font-semibold">{outcome.name}</span>
            <span className="block text-[12.5px] leading-[18px] text-text-subtle [overflow-wrap:anywhere]">
              {outcome.detail}
            </span>
          </span>
          <StatusPill tone={TONE[outcome.status]}>{LABEL[outcome.status]}</StatusPill>
        </li>
      ))}
    </ul>
  );
}

/** The body the dialog shows while a run is going, after it, or when it stopped on a failure. `actions` are the buttons for that moment. */
export function AdderView({ state, actions }: { state: Exclude<AdderState, { kind: "idle" }>; actions: ReactNode }) {
  if (state.kind === "working") {
    const word = state.step === "verifying" ? "Starting" : "Adding";
    return (
      <div role="status" data-adder="working" className="flex flex-col gap-3">
        <div className="kin-swap rounded-xl bg-fill-1 px-3.5 py-3 text-[13px] text-text-subtle">
          <ShimmerText>
            {word} {state.name}
            {state.step === "verifying" ? " and listing its tools…" : "…"}
            {state.total > 1 ? ` (${state.index + 1} of ${state.total})` : ""}
          </ShimmerText>
        </div>
      </div>
    );
  }
  const failed = state.outcomes.filter((outcome) => outcome.status === "failed");
  return (
    <div data-adder={state.kind} className="flex flex-col gap-3">
      {state.kind === "review" && (
        <Notice
          tone="bad"
          title={failed.length === 1 ? `${failed[0]!.name} didn't start` : `${failed.length} servers didn't start`}
        >
          Fix it and try again, or add {failed.length === 1 ? "it" : "them"} anyway and fix{" "}
          {failed.length === 1 ? "it" : "them"} later.
        </Notice>
      )}
      <Outcomes outcomes={state.outcomes} />
      <div className="flex flex-wrap justify-end gap-2">{actions}</div>
    </div>
  );
}
