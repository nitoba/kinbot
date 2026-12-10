// Settings › Connectors › Tools with none yet (issue #82, part 2; `11 · Connectors · First time`, "Add a tool" in the state sheet of
// `32 · Connectors`): "We found 7 tools you already use" when the other AI apps hold some, and the four ways in, the easiest first:
// bring them from another app, pick a popular one, paste a configuration, fill it in by hand.
import { ChevronRightIcon, ClipboardIcon, DownloadIcon, LayoutGridIcon, PencilIcon, SparklesIcon } from "../../icons";
import { useEffect, useState } from "react";
import { fmt, t } from "../../lib/i18n";
import { importApi, importable } from "../../lib/kinbot/connectorsAdd";
import { Pill } from "../ui";
import type { AddTab } from "./AddMcpDialog";

const ways = (): { tab: AddTab; title: string; text: string; icon: typeof PencilIcon }[] => [
  {
    tab: "import",
    title: t("connectors.first.import.title"),
    text: t("connectors.first.import.text"),
    icon: DownloadIcon,
  },
  {
    tab: "popular",
    title: t("connectors.first.popular.title"),
    text: t("connectors.first.popular.text"),
    icon: LayoutGridIcon,
  },
  {
    tab: "paste",
    title: t("connectors.first.paste.title"),
    text: t("connectors.first.paste.text"),
    icon: ClipboardIcon,
  },
  { tab: "hand", title: t("connectors.first.hand.title"), text: t("connectors.first.hand.text"), icon: PencilIcon },
];

export function McpFirstTime({ remote, onOpen }: { remote?: string; onOpen: (tab: AddTab) => void }) {
  const [found, setFound] = useState<{ total: number; where: string } | null>(null);
  useEffect(() => {
    if (remote) return;
    const request = new AbortController();
    importApi.sources(request.signal).then(
      ({ sources, unavailable }) => {
        // A profile of its own never offers the owner's other apps' servers: Import is off there, with its reason in the dialog.
        const withNew = (unavailable ? [] : sources)
          .map((source) => ({ label: source.label, count: importable(source).length }))
          .filter((entry) => entry.count > 0);
        const total = withNew.reduce((sum, entry) => sum + entry.count, 0);
        setFound(
          total > 0
            ? {
                total,
                where: fmt.list(withNew.map((entry) => `${entry.label} (${entry.count})`)),
              }
            : null,
        );
      },
      () => {},
    );
    return () => request.abort();
  }, [remote]);
  return (
    <div data-mcp-empty className="flex flex-col gap-3 p-3.5">
      {remote ? (
        <p className="px-1 text-[13px] text-text-subtle">{t("connectors.first.remote", { machine: remote })}</p>
      ) : (
        found && (
          <div
            data-found
            className="kin-swap flex flex-wrap items-center gap-3 rounded-xl border border-line bg-fill-1 px-3.5 py-3"
          >
            <span aria-hidden="true" className="text-success-text">
              <SparklesIcon size={18} />
            </span>
            <div className="min-w-0 flex-1 basis-[220px]">
              <div className="text-[13.5px] font-semibold">{t("connectors.first.found", { count: found.total })}</div>
              <div className="text-[12.5px] text-text-subtle">
                {t("connectors.first.foundWhere", { where: found.where })}
              </div>
            </div>
            <Pill onClick={() => onOpen("import")} className="max-md:h-11">
              {t("connectors.first.review")}
            </Pill>
          </div>
        )
      )}
      <p className="px-1 text-[12.5px] text-text-subtle">{t("connectors.first.ways")}</p>
      <ul className="kin-cx-ways">
        {ways().map(({ tab, title, text, icon: Icon }) => (
          <li key={tab}>
            <button type="button" data-way={tab} onClick={() => onOpen(tab)} className="kin-cx-way">
              <span className="kin-cx-way-icon" aria-hidden="true">
                <Icon size={17} />
              </span>
              <span className="kin-cx-way-copy">
                <span className="kin-cx-way-title">{title}</span>
                <span className="kin-cx-way-text">{text}</span>
              </span>
              <ChevronRightIcon size={17} aria-hidden="true" className="shrink-0 text-text-subtle" />
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}
