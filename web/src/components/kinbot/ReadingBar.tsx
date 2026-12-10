// (#75) "Read new replies aloud · on": a small bar above the composer while a reply the setting started is being
// read, with Stop. Only while that chat is open (the chat stops it when it closes). A reply started by a tap on Listen has
// its own pill and shows no bar.
import { SquareIcon, Volume2Icon } from "../../icons";
import { listen, useListening, type ListenState } from "../../lib/kinbot/listen";
import { useExit } from "../../lib/kinbot/useExit";
import { t } from "../../lib/i18n";

export function ReadingBar() {
  const now = useListening();
  const active: ListenState | null = now.auto && (now.phase === "playing" || now.phase === "loading") ? now : null;
  const { shown: state, leaving } = useExit(active);
  if (!state) return null;
  return (
    <div className="kin-reading" role="status" data-leaving={leaving || undefined} aria-hidden={leaving || undefined}>
      <Volume2Icon size={15} aria-hidden="true" className="shrink-0 text-text-subtle" />
      <span className="min-w-0 flex-1 truncate">
        {state.label ? t("reading.of", { name: state.label }) : t("reading.plain")}
      </span>
      <button
        type="button"
        disabled={leaving}
        onClick={() => listen().stop()}
        className="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-lg bg-fill-2 px-2.5 text-[12.5px] font-medium max-md:h-11"
      >
        <SquareIcon size={11} aria-hidden="true" className="kin-icon-solid" />
        {t("words.stop")}
      </button>
    </div>
  );
}
