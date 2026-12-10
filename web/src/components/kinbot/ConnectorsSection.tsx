// Settings › Connectors (issue #82, part 1; "11 · Connectors", redrawn as "32 · Connectors" in #210): what needs the person
// first, then the apps Executor connects as tiles, then the tools (MCP servers). Each part loads on its own, so a slow
// Executor never holds the tools back, and each one tells the box on top what is waiting for the person. On a phone the page's
// head says how many things wait, with a round "+" beside it that opens the two things that can be added; on a wide screen
// each part has its own button.
import { clsx } from "clsx";
import { PlugIcon, PlusIcon, TerminalIcon } from "../../icons";
import { useCallback, useContext, useEffect, useId, useRef, useState, type KeyboardEvent } from "react";
import { createPortal } from "react-dom";
import { t } from "../../lib/i18n";
import { useApp } from "../../store";
import { ConnectorsApps } from "./ConnectorsApps";
import { ConnectorsMcp } from "./ConnectorsMcp";
import { NeedsBox, type NeedItem } from "./ConnectorsNeeds";
import { SettingsHeadSlots } from "./SettingRows";

type Kind = "app" | "mcp";

/** The phone's round "+". The arrows move in its menu; Escape, Tab and a tap outside close it. */
function AddMenu({ onAdd, disabled }: { onAdd: (kind: Kind) => void; disabled?: boolean }) {
  const [open, setOpen] = useState(false);
  const menuId = useId();
  const box = useRef<HTMLDivElement>(null);
  const items = () => [...(box.current?.querySelectorAll<HTMLElement>('[role="menuitem"]') ?? [])];
  useEffect(() => {
    if (!open) return;
    box.current?.querySelector<HTMLElement>('[role="menuitem"]')?.focus();
    const outside = (event: Event) => {
      if (!box.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener("pointerdown", outside);
    return () => document.removeEventListener("pointerdown", outside);
  }, [open]);
  const onKeyDown = (event: KeyboardEvent) => {
    if (!open) return;
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      setOpen(false);
      box.current?.querySelector<HTMLElement>("[aria-haspopup]")?.focus();
    } else if (event.key === "Tab") setOpen(false);
    else if (["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) {
      event.preventDefault();
      const list = items();
      const at = list.indexOf(document.activeElement as HTMLElement);
      const next =
        event.key === "Home"
          ? 0
          : event.key === "End"
            ? list.length - 1
            : (at + (event.key === "ArrowDown" ? 1 : -1) + list.length) % list.length;
      list[next]?.focus();
    }
  };
  const pick = (kind: Kind) => {
    setOpen(false);
    onAdd(kind);
  };
  return (
    <div ref={box} data-add-connector className="kin-cx-add" onKeyDown={onKeyDown}>
      <button
        type="button"
        disabled={disabled}
        aria-expanded={open}
        aria-haspopup="menu"
        aria-controls={open ? menuId : undefined}
        aria-label={t("connectors.add.label")}
        onClick={() => setOpen(!open)}
        className="kin-cx-add-button"
      >
        <PlusIcon size={22} aria-hidden="true" className={clsx("transition-transform", open && "rotate-45")} />
      </button>
      {open && (
        <div id={menuId} role="menu" aria-label={t("connectors.add.label")} className="kin-swap kin-cx-add-menu">
          <button type="button" role="menuitem" tabIndex={-1} onClick={() => pick("app")}>
            <PlugIcon size={17} aria-hidden="true" className="text-text-subtle" /> {t("connectors.add.app")}
          </button>
          <button type="button" role="menuitem" tabIndex={-1} onClick={() => pick("mcp")}>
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
  const slots = useContext(SettingsHeadSlots);
  const offline = useApp((state) => state.connection) !== "open";
  const waiting = needs.apps.length + needs.tools.length;
  const onAdd = (kind: Kind) => setAsk((now) => ({ kind, n: now.n + 1 }));
  return (
    <div className="kin-cx">
      {slots ? (
        <>
          {/* The head is outside the page's own fieldset, which is what turns its controls off with no connection. */}
          {slots.aside && createPortal(<AddMenu onAdd={onAdd} disabled={offline} />, slots.aside)}
          {slots.note &&
            createPortal(
              waiting ? t("connectors.needs.head", { count: waiting }) : t("connectors.section.subtitle"),
              slots.note,
            )}
        </>
      ) : (
        <AddMenu onAdd={onAdd} />
      )}
      <NeedsBox items={[...needs.apps, ...needs.tools]} />
      <ConnectorsApps addAsk={ask.kind === "app" ? ask.n : 0} onNeeds={fromApps} />
      <ConnectorsMcp addAsk={ask.kind === "mcp" ? ask.n : 0} onNeeds={fromTools} />
    </div>
  );
}
