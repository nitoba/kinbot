// fork: "What Atlas did" (#119): the Bot's browser actions, newest first, each with its icon, its time and its state; a tap
// opens the picture a snapshot took. It is built from the run's tool items (lib/fork/browserActions.ts), so what the Bot typed
// is a count here and never the characters. On a phone the same list is a bottom sheet.
import { clsx } from "clsx";
import {
  Code,
  Eye,
  Globe,
  Hand,
  Keyboard,
  LogIn,
  MousePointer2,
  Scroll,
  Video,
  Image as ImageIcon,
  List,
  X,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { clock, type BrowserAction, type BrowserActionKind } from "../../lib/fork/browserActions";
import { usePresence } from "../../lib/fork/presence";
import { ToolImage } from "../Cards";
import type { TurnItem } from "../../lib/types";

export function ActionIcon({ kind, size = 14 }: { kind: BrowserActionKind; size?: number }) {
  const props = { size, "aria-hidden": true } as const;
  switch (kind) {
    case "click":
    case "hover":
    case "drag":
      return <MousePointer2 {...props} />;
    case "type":
    case "press":
    case "select":
      return <Keyboard {...props} />;
    case "scroll":
      return <Scroll {...props} />;
    case "go":
    case "open":
    case "close":
      return <Globe {...props} />;
    case "look":
      return <Eye {...props} />;
    case "script":
      return <Code {...props} />;
    case "upload":
      return <LogIn {...props} />;
    case "record":
      return <Video {...props} />;
    case "dialog":
      return <Hand {...props} />;
    default:
      return <List {...props} />;
  }
}

export function BrowserTimeline({
  actions,
  name,
  threadId,
  showNote = true,
}: {
  actions: BrowserAction[];
  name: string;
  threadId: string;
  showNote?: boolean;
}) {
  const rows = actions.toReversed();
  const total = actions.reduce((sum, action) => sum + action.count, 0);
  const [open, setOpen] = useState<string | null>(null);
  return (
    <section className="kin-bv-timeline" aria-label={`What ${name} did`}>
      <header>
        <h3>What {name} did</h3>
        <span>
          {total} action{total === 1 ? "" : "s"}
        </span>
      </header>
      {rows.length === 0 && <p className="kin-bv-empty">Nothing yet. Each click and keystroke shows up here.</p>}
      <ol>
        {rows.map((action, index) => {
          const now = index === 0 && action.state === "running";
          const picture = action.picture;
          const expanded = open === action.id;
          return (
            <li key={action.id} data-state={action.state} data-now={now ? "" : undefined}>
              <button
                type="button"
                disabled={!picture}
                aria-expanded={picture ? expanded : undefined}
                onClick={() => setOpen(expanded ? null : action.id)}
              >
                <span className="kin-bv-row-icon">
                  {picture ? <ImageIcon size={14} aria-hidden="true" /> : <ActionIcon kind={action.kind} />}
                </span>
                <span className="kin-bv-row-text">{action.text}</span>
                <time dateTime={action.at ?? undefined}>{now ? "now" : clock(action.at)}</time>
              </button>
              {picture && expanded && <ShotRow item={picture} threadId={threadId} name={name} />}
            </li>
          );
        })}
      </ol>
      {showNote && (
        <aside className="kin-bv-note">
          <p>
            <Eye size={13} aria-hidden="true" />
            What you see is what {name} sees
          </p>
          <p>Including pages it’s signed in to. Text it types shows as a count, never the characters.</p>
        </aside>
      )}
    </section>
  );
}

function ShotRow({ item, threadId, name }: { item: TurnItem; threadId: string; name: string }) {
  return (
    <div className="kin-bv-shot">
      <ToolImage entry={{ kind: "image", id: item.id, item, index: 0 }} threadId={threadId} botName={name} />
    </div>
  );
}

/** The timeline as a bottom sheet (a phone): it slides up over the picture and leaves with Esc, the backdrop or the handle. */
export function TimelineSheet({
  open,
  onClose,
  children,
}: {
  open: boolean;
  onClose: () => void;
  children: React.ReactNode;
}) {
  const presence = usePresence(open, 190);
  const sheet = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.stopPropagation();
        onClose();
      }
    };
    window.addEventListener("keydown", onKey, true);
    sheet.current?.focus({ preventScroll: true });
    return () => window.removeEventListener("keydown", onKey, true);
  }, [open, onClose]);
  if (!presence.mounted) return null;
  return (
    <div
      className="kin-bv-sheet-wrap"
      data-leaving={presence.leaving ? "" : undefined}
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div ref={sheet} role="dialog" aria-label="Timeline" tabIndex={-1} className={clsx("kin-bv-sheet")}>
        <button type="button" className="kin-bv-handle" aria-label="Close the timeline" onClick={onClose}>
          <span />
        </button>
        <button type="button" className="kin-bv-sheet-x" aria-label="Close" onClick={onClose}>
          <X size={16} />
        </button>
        {children}
      </div>
    </div>
  );
}
