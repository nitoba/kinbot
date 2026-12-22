// ("Acesso fino") Said before an app is connected, never after: which bots of before lose Executor's programs with it (a bot with a
// limited app calls one tool at a time). Nothing is drawn when no bot would.
import { useEffect, useState } from "react";
import { t } from "../../lib/i18n";
import { botsAnAppLimits } from "../../lib/kinbot/toolAccess";
import { Note } from "./finish";

export function ProgramsNote({ app, className }: { app: readonly string[]; className?: string }) {
  const key = app.join("\n");
  const [answer, setAnswer] = useState<{ key: string; bots: string[] } | null>(null);
  // What was said of another app is nothing about this one.
  const bots = answer?.key === key ? answer.bots : [];
  useEffect(() => {
    const cut = new AbortController();
    botsAnAppLimits(key.split("\n"), cut.signal).then(
      (names) => !cut.signal.aborted && setAnswer({ key, bots: names }),
      () => {}, // Not known: the bot's own page still says it
    );
    return () => cut.abort();
  }, [key]);
  if (!bots.length) return null;
  const shown = bots.slice(0, 3).join(", ");
  return (
    <Note tone="warn" className={className} data-programs="">
      {bots.length > 3
        ? t("tools.connect.programsMany", { bots: shown, count: bots.length - 3 })
        : t("tools.connect.programs", { bots: shown, count: bots.length })}
    </Note>
  );
}
