// Settings › Connectors › MCP servers with none yet (issue #82, part 2; `11 · Connectors · First time`): "We found 7 MCP servers you
// already use" when the other AI apps hold some, and the three ways in that need no command: Popular, a README's JSON, by hand.
import { ClipboardIcon, LayoutGridIcon, SparklesIcon, TerminalIcon } from "../../icons";
import { useEffect, useState } from "react";
import { importApi, importable } from "../../lib/kinbot/connectorsAdd";
import { Pill } from "../ui";
import type { AddTab } from "./AddMcpDialog";

const WAYS: { tab: AddTab; title: string; text: string; icon: typeof TerminalIcon }[] = [
  {
    tab: "popular",
    title: "Pick from popular tools",
    text: "GitHub, Playwright, Filesystem, Context7…",
    icon: LayoutGridIcon,
  },
  { tab: "paste", title: "Paste from a README", text: 'The "mcpServers" JSON most tools show', icon: ClipboardIcon },
  { tab: "hand", title: "Set it up by hand", text: "A command or a URL, with its keys", icon: TerminalIcon },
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
                where: withNew
                  .map((entry) => `${entry.label} (${entry.count})`)
                  .join(", ")
                  .replace(/, ([^,]*)$/, " and $1"),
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
        <p className="px-1 text-[13px] text-text-subtle">No MCP servers on {remote} yet.</p>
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
              <div className="text-[13.5px] font-semibold">
                We found {found.total === 1 ? "1 MCP server" : `${found.total} MCP servers`} you already use
              </div>
              <div className="text-[12.5px] text-text-subtle">
                In {found.where}. Pick the ones your bots should get.
              </div>
            </div>
            <Pill onClick={() => onOpen("import")} className="max-md:h-11">
              Review and import
            </Pill>
          </div>
        )
      )}
      <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-3">
        {WAYS.map(({ tab, title, text, icon: Icon }) => (
          <button
            key={tab}
            type="button"
            data-way={tab}
            onClick={() => onOpen(tab)}
            className="flex flex-col items-start gap-1 rounded-xl border border-line bg-fill-1 p-3.5 text-left transition-[background,transform] hover:bg-hover active:scale-[0.98]"
          >
            <Icon size={17} aria-hidden="true" className="text-text-subtle" />
            <span className="mt-1 text-[13.5px] font-semibold">{title}</span>
            <span className="text-[12px] leading-[17px] text-text-subtle">{text}</span>
          </button>
        ))}
      </div>
    </div>
  );
}
