// (#66) Lines in the shared memory file that no one has checked yet (a Bot wrote them straight into the file). No Bot reads
// them until the person makes them theirs, so the editor says which ones they are, quietly, instead of letting a save carry them in.
import { CircleDashedIcon } from "../../icons";

export function MemoryUnjudged({ lines }: { lines: readonly string[] | undefined }) {
  if (!lines?.length) return null;
  return (
    <div
      role="note"
      aria-label="Not checked yet"
      className="kin-mr-unjudged mx-1 mt-2 flex gap-2 rounded-lg bg-fill-1 px-2.5 py-2 text-[12px] leading-[18px] text-muted"
    >
      <CircleDashedIcon size={13} aria-hidden="true" className="mt-0.5 shrink-0" />
      <div className="min-w-0">
        <p>
          Not checked yet: {lines.length === 1 ? "a line" : `${lines.length} lines`} a Bot wrote straight into this
          file. No Bot reads {lines.length === 1 ? "it" : "them"} until you edit {lines.length === 1 ? "it" : "them"}{" "}
          here and save.
        </p>
        <ul className="mt-1 list-none">
          {lines.slice(0, 5).map((line) => (
            <li key={line} className="truncate font-mono text-[11.5px]">
              {line}
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}
