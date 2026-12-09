// Settings › Connectors (issue #82, part 1; "11 · Connectors", redrawn as "32 · Connectors" in #210): what needs the person
// first, then the apps Executor connects as tiles, then the tools (MCP servers). Each part loads on its own, so a slow
// Executor never holds the tools back, and each one tells the box on top what is waiting for the person. On a phone a round
// "+" at the top opens the two things that can be added; on a wide screen each part has its own button.
import { clsx } from "clsx";
import { PlugIcon, PlusIcon, TerminalIcon } from "../../icons";
import { useCallback, useState } from "react";
import { t } from "../../lib/i18n";
import { ConnectorsApps } from "./ConnectorsApps";
import { ConnectorsMcp } from "./ConnectorsMcp";
import { NeedsBox, type NeedItem } from "./ConnectorsNeeds";

type Kind = "app" | "mcp";

/** The phone's round "+": it opens the two things that can be added. Part 2 has the ways in behind the same button. */
function AddMenu({ onAdd }: { onAdd: (kind: Kind) => void }) {
  const [open, setOpen] = useState(false);
  const pick = (kind: Kind) => {
    setOpen(false);
    onAdd(kind);
  };
  return (
    <div data-add-connector className="kin-cx-add">
      <button
        type="button"
        aria-expanded={open}
        aria-haspopup="menu"
        aria-label={t("connectors.add.label")}
        onClick={() => setOpen(!open)}
        className="kin-cx-add-button"
      >
        <PlusIcon size={22} aria-hidden="true" className={clsx("transition-transform", open && "rotate-45")} />
      </button>
      {open && (
        <div role="menu" aria-label={t("connectors.add.label")} className="kin-swap kin-cx-add-menu">
          <button type="button" role="menuitem" onClick={() => pick("app")}>
            <PlugIcon size={17} aria-hidden="true" className="text-text-subtle" /> {t("connectors.add.app")}
          </button>
          <button type="button" role="menuitem" onClick={() => pick("mcp")}>
            <TerminalIcon size={17} aria-hidden="true" className="text-text-subtle" /> {t("connectors.add.tool")}
          </button>
        </div>
      )}
    </div>
  );
}

export function ConnectorsSection() {
  const [ask, setAsk] = useState<{ kind: Kind | null; n: number }>({ kind: null, n: 0 });
  const [needs, setNeeds] = useState<{ apps: NeedItem[]; tools: NeedItem[] }>({ apps: [], tools: [] });
  const fromApps = useCallback((apps: NeedItem[]) => setNeeds((now) => ({ ...now, apps })), []);
  const fromTools = useCallback((tools: NeedItem[]) => setNeeds((now) => ({ ...now, tools })), []);
  return (
    <div className="kin-cx">
      <AddMenu onAdd={(kind) => setAsk((now) => ({ kind, n: now.n + 1 }))} />
      <NeedsBox items={[...needs.apps, ...needs.tools]} />
      <ConnectorsApps addAsk={ask.kind === "app" ? ask.n : 0} onNeeds={fromApps} />
      <ConnectorsMcp addAsk={ask.kind === "mcp" ? ask.n : 0} onNeeds={fromTools} />
    </div>
  );
}
