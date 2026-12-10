// The bar under the picture (#119): who holds control, what the Bot is doing this second, the timeline, and the two
// buttons that must never look alike: Take control (you act, the Bot waits) and Stop (the Bot's turn ends, after one short
// confirm). Phones get the same bar in two rows; the floating player gets it as icons.
import { CheckIcon, ChevronUpIcon, DownloadIcon, HandIcon, ListIcon, SquareIcon } from "../../icons";
import { useEffect, useRef } from "react";
import type { BrowserAction } from "../../lib/kinbot/browserActions";
import type { BrowserStatus } from "../../lib/kinbot/browserState";
import { ActionIcon } from "./BrowserTimeline";
import { t } from "../../lib/i18n";

export type StopPhase = "idle" | "confirm" | "sending" | "error";
export type BarVariant = "card" | "panel" | "full" | "floating" | "phone";

const size = (bytes: number) =>
  bytes >= 1_048_576 ? `${(bytes / 1_048_576).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`;

export function BrowserBar({
  variant,
  status,
  name,
  accent,
  line,
  count,
  working,
  ended,
  noTab,
  stop,
  download,
  downloadHref,
  timelineOn,
  onStop,
  onKeepGoing,
  onConfirmStop,
  onTake,
  onRelease,
  onTimeline,
  canTake,
  hint,
}: {
  variant: BarVariant;
  status: BrowserStatus;
  name: string;
  accent?: string;
  line: BrowserAction | null;
  count: number;
  working: boolean;
  ended: boolean;
  noTab: boolean;
  stop: StopPhase;
  download: { fileName: string; sizeBytes: number } | null;
  downloadHref: string | null;
  timelineOn?: boolean;
  onStop: () => void;
  onKeepGoing: () => void;
  onConfirmStop: () => void;
  onTake: () => void;
  onRelease: () => void;
  onTimeline: () => void;
  /** Take control is on offer (there is a tab, and this device may act). */
  canTake: boolean;
  /** A line under the bar (this device can watch but not act). */
  hint?: string | null;
}) {
  const confirm = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (stop === "confirm") confirm.current?.focus({ preventScroll: true });
  }, [stop]);
  const icons = variant === "floating";
  const holder = status.holder;
  const showStop = working && !noTab;
  const done = ended && !working;
  const doneLine = t("bview.doneActions", { count });
  const waiting = status.overlay === "connecting";
  const lineText = waiting
    ? t("words.waitingPicture")
    : download
      ? t("bbar.downloaded", { file: download.fileName, size: size(download.sizeBytes) })
      : done
        ? doneLine
        : (line?.text ?? (status.overlay === "connecting" ? t("words.waitingPicture") : null));
  const lineIcon = waiting ? (
    line ? (
      <ActionIcon kind={line.kind} size={13} />
    ) : null
  ) : download ? (
    <DownloadIcon size={13} />
  ) : done ? (
    <CheckIcon size={13} />
  ) : line ? (
    <ActionIcon kind={line.kind} size={13} />
  ) : null;
  const lineKey = download
    ? `download:${download.fileName}`
    : done
      ? "done"
      : line
        ? `${line.id}:${line.count}:${line.state}`
        : "none";
  return (
    <div className="kin-bv-bar" data-variant={variant} data-confirming={stop !== "idle" ? "" : undefined}>
      {stop !== "idle" ? (
        <>
          <span className="kin-bv-stopq">
            <SquareIcon size={12} aria-hidden="true" />
            <span role="alertdialog" aria-label={t("bbar.stopAsk", { name })}>
              {t("bview.askStop", { name })}
            </span>
          </span>
          <span className="kin-bv-spacer" />
          <button type="button" className="kin-bv-btn" onClick={onKeepGoing}>
            {t("bbar.keepGoing")}
          </button>
          <button
            ref={confirm}
            type="button"
            className="kin-bv-btn"
            data-danger=""
            disabled={stop === "sending"}
            onClick={onConfirmStop}
          >
            {stop === "sending" ? t("words.stopping") : t("words.stop")}
          </button>
          {stop === "error" && (
            <span role="alert" className="kin-bv-danger">
              {t("bbar.stopFailed")}
            </span>
          )}
        </>
      ) : (
        <>
          <span
            className="kin-bv-chip"
            data-tone={status.chip.tone}
            style={
              accent && status.chip.tone === "live" ? ({ "--bv-accent": accent } as React.CSSProperties) : undefined
            }
          >
            <i aria-hidden="true" />
            {status.chip.label}
            {holder === "you" && variant !== "floating" ? t("bbar.leave") : ""}
          </span>
          {!icons && (
            <span className="kin-bv-line" role="status" aria-live="polite">
              {lineText && (
                <span key={lineKey} className="kin-bv-line-text">
                  {lineIcon}
                  <span>{lineText}</span>
                </span>
              )}
              {download && downloadHref && (
                <a className="kin-bv-save" href={downloadHref} download={download.fileName}>
                  {t("words.save")}
                </a>
              )}
            </span>
          )}
          {icons && <span className="kin-bv-spacer" />}
          {variant === "phone" && (
            <button type="button" className="kin-bv-ghost kin-bv-count" aria-pressed={timelineOn} onClick={onTimeline}>
              {t("bview.actions", { count })}
              <ChevronUpIcon size={14} aria-hidden="true" />
            </button>
          )}
          {variant !== "panel" && variant !== "floating" && variant !== "phone" && (
            <button type="button" className="kin-bv-ghost" aria-pressed={timelineOn} onClick={onTimeline}>
              <ListIcon size={13} aria-hidden="true" />
              {t("words.timeline")}
            </button>
          )}
          {holder === "you" ? (
            <button
              type="button"
              className="kin-bv-btn"
              onClick={onRelease}
              aria-label={icons ? t("bbar.handBack") : undefined}
            >
              <CheckIcon size={14} aria-hidden="true" />
              {!icons && t("bbar.handBack")}
            </button>
          ) : canTake &&
            !done &&
            holder !== "readonly" &&
            !noTab &&
            status.overlay !== "unavailable" &&
            status.overlay !== "failed" ? (
            <button
              type="button"
              className="kin-bv-btn"
              onClick={onTake}
              aria-label={icons ? t("words.takeControl") : undefined}
            >
              <HandIcon size={14} aria-hidden="true" />
              {!icons && (holder === "other" ? t("bbar.takeHere") : t("words.takeControl"))}
            </button>
          ) : null}
          {showStop && holder !== "other" ? (
            <button
              type="button"
              className="kin-bv-btn"
              data-danger=""
              onClick={onStop}
              aria-label={icons ? t("words.stop") : undefined}
            >
              <SquareIcon size={12} aria-hidden="true" />
              {!icons && t("words.stop")}
            </button>
          ) : (done || noTab) && count > 0 && !icons ? (
            <button type="button" className="kin-bv-btn" data-danger="" onClick={onTimeline}>
              <SquareIcon size={12} aria-hidden="true" />
              {t("words.seeWhat")}
            </button>
          ) : null}
        </>
      )}
      {hint && (
        <p className="kin-bv-hint" role="note">
          {hint}
        </p>
      )}
    </div>
  );
}
