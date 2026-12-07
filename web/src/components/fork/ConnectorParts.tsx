// fork: the small pieces Settings › Connectors is drawn from: the status pill, the faces of the bots a connector is on, a
// message box in the state sheet's words, and the loading rows. Each one moves when its state changes (lively UI rule,
// docs/design/DESIGN.md): a pill that changes is a new element and swaps in, a face works while its bot does.
import { clsx } from "clsx";
import { AlertTriangle, Check, X } from "lucide-react";
import type { ReactNode } from "react";
import { botRole } from "../../lib/botRoles";
import type { Bot } from "../../lib/types";
import { ActivityAvatar } from "../ActivityAvatar";
import { Skeleton, ShimmerText } from "./Shimmer";

const TONE = {
  good: "bg-success-bg text-success-text",
  warn: "bg-warn-bg text-warn-text",
  bad: "bg-danger-bg text-danger-text",
  quiet: "bg-fill-2 text-text-subtle",
} as const;
export type Tone = keyof typeof TONE;

/** "Connected", "Ready", "Needs sign-in", "Failed": keyed on its words, so a change swaps in instead of jumping. */
export function StatusPill({ tone, children }: { tone: Tone; children: ReactNode }) {
  return (
    <span
      key={String(children)}
      data-status-tone={tone}
      className={clsx(
        "kin-swap inline-flex h-6 shrink-0 items-center rounded-full px-2.5 text-[11.5px] font-medium",
        TONE[tone],
      )}
    >
      {children}
    </span>
  );
}

/** A part's title, its one sentence, and what sits at its right (the search and the Add button). Bold, as the board draws it. */
export function GroupHead({ title, children, aside }: { title: string; children: ReactNode; aside?: ReactNode }) {
  return (
    <div className="mb-2.5 flex flex-wrap items-end gap-x-4 gap-y-2 pl-1">
      <div className="min-w-0 flex-1 basis-[260px]">
        <h3 className="text-[14px] font-semibold">{title}</h3>
        <p className="mt-0.5 text-[12.5px] leading-[18px] text-text-subtle">{children}</p>
      </div>
      {aside}
    </div>
  );
}

/** A square tile for a connector's logo or glyph. */
export function Tile({ children, light = false }: { children: ReactNode; light?: boolean }) {
  return (
    <span
      aria-hidden="true"
      className={clsx(
        "grid size-9 shrink-0 place-items-center overflow-hidden rounded-[10px] text-[14px] font-semibold",
        light ? "bg-white text-[#111113]" : "bg-fill-2 text-text-subtle",
      )}
    >
      {children}
    </span>
  );
}

/** The faces of the bots a connector is on, overlapped, then the words ("All bots", "Only Dev"). Each face acts out its bot's work. */
export function BotsOn({ bots, label, className }: { bots: readonly Bot[]; label: string; className?: string }) {
  if (!label) return null;
  const shown = bots.slice(0, 4);
  return (
    <span data-bots-on className={clsx("flex shrink-0 items-center gap-2 text-[12.5px] text-text-subtle", className)}>
      {shown.length > 0 && (
        <span aria-hidden="true" className="flex items-center">
          {shown.map((bot, index) => (
            <span
              key={bot.slug}
              className="kin-bot-face -ml-1.5 rounded-full ring-2 ring-chat first:ml-0"
              style={{ zIndex: shown.length - index }}
            >
              <ActivityAvatar
                threadId={bot.mainThreadId}
                status={null}
                shape={bot.shape}
                color={bot.color}
                material={bot.material}
                picture={bot.avatarImage}
                size={20}
                role={botRole(bot)}
              />
            </span>
          ))}
        </span>
      )}
      <span>{label}</span>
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
  const Icon = tone === "good" ? Check : tone === "warn" ? AlertTriangle : X;
  return (
    <div
      role={tone === "bad" || tone === "warn" ? "alert" : "status"}
      data-notice={tone}
      className={clsx(
        "kin-swap rounded-xl px-3.5 py-3 text-[13px] leading-[19px]",
        tone === "bad" && "bg-danger-bg text-danger-text",
        tone === "warn" && "bg-warn-bg text-warn-text",
        tone === "good" && "bg-success-bg text-success-text",
        tone === "busy" && "bg-fill-1 text-text-subtle",
      )}
    >
      <div className="flex items-start gap-2.5">
        {tone !== "busy" && !busy && (
          <span aria-hidden="true" className={clsx("mt-px shrink-0", tone === "good" && "kin-count")}>
            <Icon size={15} strokeWidth={2.4} />
          </span>
        )}
        <div className="min-w-0">
          {title && <div className="font-semibold">{title}</div>}
          {children && <div className={clsx(title && "mt-0.5", "opacity-90")}>{children}</div>}
        </div>
      </div>
    </div>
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
        <div key={index} className="flex items-center gap-3 border-b border-line px-4 py-3.5 last:border-b-0">
          <Skeleton width={36} height={36} radius={10} />
          <div className="flex min-w-0 flex-1 flex-col gap-2">
            <Skeleton width={index % 2 ? 120 : 160} height={11} radius={6} />
            <Skeleton width={index % 2 ? 190 : 150} height={9} radius={5} />
          </div>
          <Skeleton width={64} height={22} radius={11} />
        </div>
      ))}
    </div>
  );
}
