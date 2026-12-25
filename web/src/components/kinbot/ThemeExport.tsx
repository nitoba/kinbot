// "Export “name”" (issue #118, boards "Export" and "Export · Copied"): download the file, copy it as text, or share it
// on a phone. The file is T3 Code's theme format with Kinbot's extras in a block T3 keeps. "Copied" confirms for a moment
// and the dialog closes itself.
import { CheckIcon, ClipboardCopyIcon, DownloadIcon, Share2Icon } from "../../icons";
import { useEffect, useState } from "react";
import { themeFileName, type KinbotTheme } from "../../../../shared/theme.mts";
import { canShareTheme, copyTheme, downloadTheme, shareTheme } from "../../lib/kinbot/themeFiles";
import { toast } from "../../store";
import { Modal } from "../ui";
import { t } from "../../lib/i18n";

/** One way out: an icon, what it is and what it is for. */
const row = (icon: React.ReactNode, title: string, note: string, onClick: () => void, key: string) => (
  <button key={key} type="button" className="kin-export-row" onClick={onClick}>
    <span className="kin-export-icon" aria-hidden="true">
      {icon}
    </span>
    <span className="min-w-0 flex-1">
      <b>{title}</b>
      <span>{note}</span>
    </span>
  </button>
);

export function ThemeExport({ theme, onClose }: { theme: KinbotTheme; onClose: () => void }) {
  const [copied, setCopied] = useState(false);
  const file = themeFileName(theme);
  const share = canShareTheme(theme);
  useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(onClose, 1800);
    return () => window.clearTimeout(timer);
  }, [copied, onClose]);

  return (
    <Modal
      onClose={onClose}
      title={t("themeExport.title", { name: theme.name })}
      className="w-[min(480px,calc(var(--screen-w)*0.96))]"
    >
      <div className="kin-export">
        {copied ? (
          <div role="status" className="kin-export-copied kin-swap">
            <CheckIcon size={15} aria-hidden="true" />
            <span>{t("themeExport.copied")}</span>
          </div>
        ) : (
          <>
            {share &&
              row(
                <Share2Icon size={16} />,
                t("themeExport.share"),
                t("themeExport.shareSheet"),
                () => void shareTheme(theme).then((ok) => ok && onClose()),
                "share",
              )}
            {row(
              <DownloadIcon size={16} />,
              `${share ? t("themeExport.saveFiles") : t("themeExport.download", { file })}`,
              share ? t("themeExport.fileT3", { file }) : t("themeExport.t3Too"),
              () => {
                downloadTheme(theme);
                onClose();
              },
              "download",
            )}
            {row(
              <ClipboardCopyIcon size={16} />,
              t("themeExport.copyText"),
              t("themeExport.toPaste"),
              () => {
                void copyTheme(theme).then((ok) => (ok ? setCopied(true) : toast(t("themeExport.copyFailed"))));
              },
              "copy",
            )}
          </>
        )}
      </div>
    </Modal>
  );
}
