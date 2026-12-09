// Settings › Connectors (issue #82, part 1; "11 · Connectors" in docs/design): the apps Executor connects, then the
// MCP servers. Each part loads on its own, so a slow Executor never holds the servers back. On a phone one bar at the
// bottom, "Add a connector", opens the two things that can be added; on a wide screen each part has its own button.
import { clsx } from "clsx";
import { PlugIcon, PlusIcon, TerminalIcon } from "../../icons";
import { useState } from "react";
import { Pill } from "../ui";
import { ConnectorsApps } from "./ConnectorsApps";
import { ConnectorsMcp } from "./ConnectorsMcp";

type Kind = "app" | "mcp";

/** The phone's fixed bar. Part 2 adds the way in by import, popular, pasted JSON and by hand behind the same button. */
function AddBar({ onAdd }: { onAdd: (kind: Kind) => void }) {
  const [open, setOpen] = useState(false);
  const pick = (kind: Kind) => {
    setOpen(false);
    onAdd(kind);
  };
  return (
    <div
      data-add-connector
      className="sticky bottom-0 z-10 -mx-4 mt-2 bg-gradient-to-t from-chat from-70% to-transparent px-4 pt-6 pb-4 md:hidden"
    >
      {open && (
        <div
          role="menu"
          aria-label="Add a connector"
          className="kin-swap mb-2 overflow-hidden rounded-2xl border border-line bg-elevated shadow-lg"
        >
          <button
            type="button"
            role="menuitem"
            onClick={() => pick("app")}
            className="flex min-h-12 w-full items-center gap-3 border-b border-line px-4 text-left text-[14.5px] active:bg-active"
          >
            <PlugIcon size={17} aria-hidden="true" className="text-text-subtle" /> Connect an app
          </button>
          <button
            type="button"
            role="menuitem"
            onClick={() => pick("mcp")}
            className="flex min-h-12 w-full items-center gap-3 px-4 text-left text-[14.5px] active:bg-active"
          >
            <TerminalIcon size={17} aria-hidden="true" className="text-text-subtle" /> Add MCP server
          </button>
        </div>
      )}
      <Pill aria-expanded={open} onClick={() => setOpen(!open)} className="h-12 w-full text-[15px]">
        <PlusIcon size={16} aria-hidden="true" className={clsx("transition-transform", open && "rotate-45")} /> Add a
        connector
      </Pill>
    </div>
  );
}

export function ConnectorsSection() {
  const [ask, setAsk] = useState<{ kind: Kind | null; n: number }>({ kind: null, n: 0 });
  return (
    <>
      <ConnectorsApps addAsk={ask.kind === "app" ? ask.n : 0} />
      <ConnectorsMcp addAsk={ask.kind === "mcp" ? ask.n : 0} />
      <AddBar onAdd={(kind) => setAsk((now) => ({ kind, n: now.n + 1 }))} />
    </>
  );
}
