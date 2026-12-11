// Settings › Connectors (#174): an older Kinbot left Executor's token in places a bot can read. Says where, and that the old
// token should be revoked. Goes away when the person says they revoked it.
import { useEffect, useState } from "react";
import type { ExecutorCopies as Copies } from "../../../../shared/executor-copies.mts";
import { fmt, t } from "../../lib/i18n";
import { executorCopiesApi, type ExecutorSettings } from "../../lib/kinbot/connectors";
import { useApp } from "../../store";
import { Pill } from "../ui";
import { Notice } from "./ConnectorParts";

export function ExecutorCopies({ settings, onReplace }: { settings: ExecutorSettings; onReplace?: () => void }) {
  const bots = useApp((state) => state.bots);
  const [copies, setCopies] = useState<Copies | null>(null);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    const request = new AbortController();
    executorCopiesApi.get(request.signal).then(setCopies, () => {});
    return () => request.abort();
  }, []);
  if (!copies?.found) return null;
  const revoked = async () => {
    setBusy(true);
    setFailed(false);
    try {
      setCopies(await executorCopiesApi.revoked());
    } catch {
      setFailed(true);
    }
    setBusy(false);
  };
  const where = fmt.list([
    ...(copies.bots.length
      ? [t("connectors.copies.history", { bots: fmt.list(copies.bots.map((slug) => bots[slug]?.label ?? slug)) })]
      : []),
    ...(copies.worktrees ? [t("connectors.copies.worktrees", { count: copies.worktrees })] : []),
    ...(copies.env ? [t("connectors.copies.env")] : []),
  ]);
  const page =
    settings.backend === "cloud" ? "app.executor.sh/account/tokens" : t("connectors.manage.confirmSelfHosted");
  return (
    <div data-executor-copies className="mb-3">
      <Notice tone="warn" title={t("connectors.copies.title")}>
        <p>{t("connectors.copies.where", { where })}</p>
        <p className="mt-1.5">{t(copies.inUse ? "connectors.copies.inUse" : "connectors.copies.old", { page })}</p>
        <p className="mt-1.5">{t("connectors.copies.elsewhere")}</p>
        {failed && (
          <p role="alert" className="mt-1.5 font-semibold">
            {t("connectors.copies.failed")}
          </p>
        )}
        <span className="mt-2.5 flex flex-wrap gap-2">
          {copies.inUse
            ? onReplace && (
                <Pill variant="soft" onClick={onReplace} className="max-md:h-11">
                  {t("connectors.manage.replace")}
                </Pill>
              )
            : settings.backend === "cloud" && (
                <Pill
                  variant="soft"
                  onClick={() => window.open(settings.tokensUrl, "_blank", "noopener,noreferrer")}
                  className="max-md:h-11"
                >
                  {t("connectors.copies.open")}
                </Pill>
              )}
          {!copies.inUse && (
            <Pill variant="ghost" disabled={busy} onClick={() => void revoked()} className="max-md:h-11">
              {t("connectors.copies.done")}
            </Pill>
          )}
        </span>
      </Notice>
    </div>
  );
}
