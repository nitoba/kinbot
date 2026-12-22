// ("Acesso fino") Said before an app is connected, never after: which bots of before lose Executor's programs with it (a bot with a
// limited app calls one tool at a time), or, when it is the first app there, which get it with no limit, with the way to limit it.
// Nothing is drawn when it means nothing to any bot; when that couldn't be asked, that much is said.
import { useCallback, useEffect, useState } from "react";
import { t } from "../../lib/i18n";
import { connectingMeans, limitFirstApp } from "../../lib/kinbot/toolAccess";
import { toast } from "../../store";
import { Pill } from "../ui";
import { Note } from "./finish";

export function ProgramsNote({ app, className }: { app: readonly string[]; className?: string }) {
  const key = app.join("\n");
  const [answer, setAnswer] = useState<{ key: string; bots: string[]; free: string[] } | null>(null);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);
  const load = useCallback(
    (signal?: AbortSignal) =>
      connectingMeans(key.split("\n"), signal).then(
        (means) => {
          if (signal?.aborted) return;
          setFailed(null);
          setAnswer({ key, ...means });
        },
        () => {
          if (!signal?.aborted) setFailed(key);
        },
      ),
    [key],
  );
  useEffect(() => {
    const cut = new AbortController();
    void load(cut.signal);
    return () => cut.abort();
  }, [load]);
  const again = () => {
    setBusy(true);
    void load().finally(() => setBusy(false));
  };
  if (failed === key)
    return (
      <Note
        tone="warn"
        className={className}
        data-programs="unknown"
        action={
          <Pill variant="soft" loading={busy} onClick={again}>
            {t("tools.retry")}
          </Pill>
        }
      >
        {t("tools.connect.unknown")}
      </Note>
    );
  // What was said of another app is nothing about this one.
  const { bots, free } = answer?.key === key ? answer : { bots: [], free: [] };
  const names = bots.length ? bots : free;
  if (!names.length) return null;
  const said = { bots: names.slice(0, 3).join(", "), count: names.length > 3 ? names.length - 3 : names.length };
  const many = names.length > 3;
  if (bots.length)
    return (
      <Note tone="warn" className={className} data-programs="limits">
        {t(many ? "tools.connect.programsMany" : "tools.connect.programs", said)}
      </Note>
    );
  const limit = () => {
    setBusy(true);
    limitFirstApp()
      .then(() => load())
      .catch(() => toast(t("tools.saveFailed")))
      .finally(() => setBusy(false));
  };
  return (
    <Note
      tone="warn"
      className={className}
      data-programs="free"
      action={
        <Pill variant="soft" loading={busy} onClick={limit}>
          {t("tools.connect.limitFirst")}
        </Pill>
      }
    >
      {t(many ? "tools.connect.freeMany" : "tools.connect.free", said)}
    </Note>
  );
}
