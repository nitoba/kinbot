// The small note under a photo Kinbot made smaller to fit the model (issue #305): in the composer and under the sent photo.
import { fmt, t } from "../../lib/i18n";
import { reducedFrom } from "../../lib/photoReduce";

const megabytes = (bytes: number) =>
  `${fmt.number(bytes / (1024 * 1024), { maximumFractionDigits: bytes >= 10 * 1024 * 1024 ? 0 : 1 })} MB`;

/** Nothing when the photo went as it was (or this device did not make it smaller). */
export function ReducedNote({ name, sizeBytes }: { name: string; sizeBytes: number | null }) {
  const from = reducedFrom(name, sizeBytes);
  if (from === null || sizeBytes === null) return null;
  return (
    <p className="kin-photo-note" data-reduced-note>
      {t("attach.reduced", { from: megabytes(from), to: megabytes(sizeBytes) })}
    </p>
  );
}
