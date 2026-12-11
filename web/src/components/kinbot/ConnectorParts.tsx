// The small pieces Settings › Connectors is drawn from: the status pill, the faces of the bots a connector is on, a
// message box in the state sheet's words, and the loading rows. Each one moves when its state changes (lively UI rule,
// docs/design/DESIGN.md): a pill that changes is a new element and swaps in, a face works while its bot does.
import { clsx } from "clsx";
import { DatabaseIcon, FolderIcon, GlobeIcon, SearchIcon, TerminalIcon, XIcon } from "../../icons";
import type { McpServer } from "../../lib/mcp";
import type { ReactNode } from "react";
import type { Bot } from "../../lib/types";
import { ActivityAvatar } from "../ActivityAvatar";
import { BoneRow, Chip, Note, SectionHead, Tile as FinishTile } from "./finish";
import { ShimmerText } from "./Shimmer";

const TONE = { good: "ok", warn: "warn", bad: "bad", quiet: undefined } as const;
export type Tone = keyof typeof TONE;

/** "Connected", "Ready", "Needs sign-in", "Failed": keyed on its words, so a change swaps in instead of jumping. */
export function StatusPill({ tone, children }: { tone: Tone; children: ReactNode }) {
  return (
    <span key={String(children)} data-status-tone={tone} className="kin-swap inline-flex shrink-0">
      <Chip tone={TONE[tone]}>{children}</Chip>
    </span>
  );
}

/** A part's title, its one sentence, and what sits at its right (the search and the Add button). */
export function GroupHead({ title, children, aside }: { title: string; children: ReactNode; aside?: ReactNode }) {
  return <SectionHead title={title} hint={children} action={aside} />;
}

/** A square tile for a connector's logo or glyph. */
export function Tile({ children, tint }: { children: ReactNode; tint?: "bot" | "warn" | "danger" | "success" }) {
  return (
    <FinishTile className="kin-cx-icon-tile text-[15px] font-semibold" size={40} tint={tint}>
      {children}
    </FinishTile>
  );
}

/** The faces of the bots a connector is on, overlapped, then the words ("All bots", "Only Dev"). Each face acts out its bot's work. */
export function BotsOn({ bots, label, className }: { bots: readonly Bot[]; label: string; className?: string }) {
  if (!label) return null;
  return (
    <span data-bots-on className={clsx("flex min-w-0 items-center gap-2 text-[12.5px] text-text-subtle", className)}>
      <Faces bots={bots} />
      <span>{label}</span>
    </span>
  );
}

/** Up to three faces, overlapping a little. */
export function Faces({ bots, size = 26 }: { bots: readonly Bot[]; size?: number }) {
  const shown = bots.slice(0, 3);
  if (!shown.length) return null;
  return (
    <span aria-hidden="true" className="flex shrink-0 items-center">
      {shown.map((bot, index) => (
        <span
          key={bot.slug}
          className="kin-bot-face -ml-1.5 grid place-items-center first:ml-0"
          style={{ zIndex: shown.length - index }}
        >
          <ActivityAvatar
            threadId={bot.mainThreadId}
            status={null}
            shape={bot.shape}
            color={bot.color}
            material={bot.material}
            picture={bot.avatarImage}
            size={size}
          />
        </span>
      ))}
    </span>
  );
}

/** A box in the state sheet's words: a bold headline and one sentence. Red for what the person gave, amber for what isn't answering, green for done. */
export function Notice({
  tone,
  title,
  children,
  busy = false,
}: {
  tone: "bad" | "warn" | "good" | "busy";
  title?: string;
  children?: ReactNode;
  busy?: boolean;
}) {
  const quiet = busy || tone === "busy";
  return (
    <Note
      role={tone === "bad" || tone === "warn" ? "alert" : "status"}
      data-notice={tone}
      tone={tone === "good" ? "success" : tone === "bad" ? "danger" : tone === "warn" ? "warn" : "info"}
      icon={quiet ? null : tone === "bad" ? <XIcon size={16} /> : undefined}
      title={title}
    >
      {children}
    </Note>
  );
}

/** Checking something takes a moment: the words shimmer, so the page says it is working. */
export function Checking({ children }: { children: ReactNode }) {
  return (
    <div
      role="status"
      data-notice="busy"
      className="kin-swap flex items-center gap-2.5 rounded-xl bg-fill-1 px-3.5 py-3 text-[13px] text-text-subtle"
    >
      <ShimmerText>{children}</ShimmerText>
    </div>
  );
}

/** Rows in the shape of the real ones, sharing one sweep, while a list loads. */
export function RowSkeletons({ rows, label }: { rows: number; label: string }) {
  return (
    <div role="status" aria-label={label} className="shimmer-container">
      {Array.from({ length: rows }, (_, index) => (
        <BoneRow key={index} index={index} end={64} />
      ))}
    </div>
  );
}

/** A tool's glyph, from its name and how it runs: a folder, a database, a search, else a terminal or the web. */
export function toolGlyph(name: string, server: Pick<McpServer, "command">, size = 18): ReactNode {
  if (/file|folder|fs\b/i.test(name)) return <FolderIcon size={size} />;
  if (/sql|postgres|mongo|redis|database|\bdb\b/i.test(name)) return <DatabaseIcon size={size} />;
  if (/search|brave|exa|fetch/i.test(name)) return <SearchIcon size={size} />;
  return server.command !== undefined ? <TerminalIcon size={size} /> : <GlobeIcon size={size} />;
}
