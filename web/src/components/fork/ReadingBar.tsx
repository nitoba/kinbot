// fork (#75): "Read new replies aloud · on": a small bar above the composer while a reply the setting started is being
// read, with Stop. Only while that chat is open (the chat stops it when it closes). A reply started by a tap on Listen has
// its own pill and shows no bar.
import { Square, Volume2 } from "lucide-react";
import { listen, useListening, type ListenState } from "../../lib/fork/listen";
import { useExit } from "../../lib/fork/useExit";

export function ReadingBar() {
  const now = useListening();
  const active: ListenState | null = now.auto && (now.phase === "playing" || now.phase === "loading") ? now : null;
  const { shown: state, leaving } = useExit(active);
  if (!state) return null;
  return (
    <div className="kin-reading" role="status" data-leaving={leaving || undefined} aria-hidden={leaving || undefined}>
      <Volume2 size={15} aria-hidden="true" className="shrink-0 text-text-subtle" />
      <span className="min-w-0 flex-1 truncate">Reading {state.label ? `${state.label}'s` : "the"} reply aloud</span>
      <button
        type="button"
        disabled={leaving}
        onClick={() => listen().stop()}
        className="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-lg bg-fill-2 px-2.5 text-[12.5px] font-medium max-md:h-11"
      >
        <Square size={11} fill="currentColor" aria-hidden="true" />
        Stop
      </button>
    </div>
  );
}
