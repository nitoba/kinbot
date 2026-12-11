import { useEffect, useState } from "react";
import { DownloadIcon, KeyRoundIcon, ShieldCheckIcon } from "../icons";
import { api, type AuditEntry } from "../lib/api";
import { exportBotBundle } from "../lib/botTemplates";
import { toast } from "../store";
import { Skeleton } from "./kinbot/Shimmer";
import { MaskedText } from "./kinbot/SecretMark";
import type { Bot } from "../lib/types";

import { fmt, t } from "../lib/i18n";
export function AuditTimeline({ bot }: { bot: Bot }) {
  const [entries, setEntries] = useState<AuditEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [rotating, setRotating] = useState(false);

  const load = () => {
    setLoading(true);
    void api
      .audit(bot.slug, 20)
      .then(setEntries)
      .catch(() => setEntries([]))
      .finally(() => setLoading(false));
  };

  useEffect(() => {
    load();
  }, [bot.slug]);

  const rotateToken = async () => {
    setRotating(true);
    try {
      await api.revokeMcpToken(bot.slug);
      toast(t("audit.rotated", { name: bot.name }));
      load();
    } catch (error) {
      toast(error instanceof Error ? error.message : t("audit.rotateFailed"));
    } finally {
      setRotating(false);
    }
  };

  const exportBot = () => {
    const bundle = exportBotBundle(bot);
    const blob = new Blob([JSON.stringify(bundle, null, 2) + "\n"], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${bot.slug}.kinbot.json`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  return (
    <div className="details-section">
      <div className="details-section-head gap-2">
        <ShieldCheckIcon size={13} />
        <span>{t("audit.title")}</span>
        <span className="ml-auto flex items-center gap-1.5">
          <button
            type="button"
            onClick={exportBot}
            className="details-section-act !m-0"
            title={t("audit.exportTitle")}
          >
            <DownloadIcon size={13} aria-hidden="true" />
            {t("audit.export")}
          </button>
          <button
            type="button"
            onClick={() => void rotateToken()}
            disabled={rotating}
            className="details-section-act !m-0"
            title={t("audit.rotateTitle")}
          >
            <KeyRoundIcon size={13} aria-hidden="true" />
            {rotating ? t("audit.rotating") : t("audit.rotate")}
          </button>
        </span>
      </div>
      <div className="kf-card overflow-hidden">
        {loading ? (
          <div role="status" aria-label={t("audit.loading")} className="shimmer-container flex flex-col gap-3 p-4">
            <Skeleton width="72%" height={11} radius={5} />
            <Skeleton width="54%" height={11} radius={5} />
          </div>
        ) : entries.length === 0 ? (
          <div className="px-4 py-3.5 text-[13px] text-muted">{t("audit.none")}</div>
        ) : (
          <div className="details-hairs">
            {entries.slice(0, 8).map((entry) => (
              <div key={entry.id} className="flex items-center gap-2 px-4 py-2.5 text-[12.5px]">
                <span className="min-w-0 flex-1 truncate font-mono text-fg" title={entry.target ?? entry.action}>
                  {entry.action}
                  {entry.target ? (
                    <>
                      {" "}
                      · <MaskedText text={entry.target} />
                    </>
                  ) : null}
                  {/* (#67) The audit holds a mark, never the secret */}
                </span>
                <span className="shrink-0 text-[11px] text-muted">{fmt.date(new Date(entry.at), "time")}</span>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
