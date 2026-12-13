// The pieces of the "Send to a bot" sheet that draw what arrived (issue #73, boards `21 · Share`):
// the thumbnails, the rows that say why a file stays behind, and the link card.
import { useEffect, useState } from "react";
import clsx from "clsx";
import { AudioLinesIcon, FileTextIcon, GlobeIcon, PaperclipIcon, TriangleAlertIcon } from "../icons";
import { isAudioFile } from "../lib/kinbot/voiceNote";
import { Pill } from "./ui";
import { shareProblemText, type ShareFileState } from "../lib/shareFiles";
import { safeShareLink, type SharePayload } from "../lib/shareTarget";
import { t } from "../lib/i18n";

/** Four tiles fit the row; with more, three show and the last says how many are left. */
const TILES = 4;

function useThumbnail(file: File | null, picture: boolean) {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    if (!file || !picture) return;
    let made: string | null = null;
    try {
      made = URL.createObjectURL(file);
    } catch {
      return;
    }
    setUrl(made);
    return () => {
      if (made) URL.revokeObjectURL(made);
      setUrl(null);
    };
  }, [file, picture]);
  return url;
}

function Tile({
  state,
  order,
  plain,
  progress,
  failed,
}: {
  state: ShareFileState;
  order: number;
  plain: boolean;
  progress: number | undefined;
  failed: boolean;
}) {
  const url = useThumbnail(state.file, state.picture);
  const problem = state.problem && !(state.problem === "unsupported" && plain) ? state.problem : null;
  return (
    <li
      className={clsx(
        "share-tile",
        problem === "unsupported" ? "is-warn" : problem ? "is-error" : failed && "is-error",
        failed && "is-shaking",
      )}
      style={{ animationDelay: `${order * 40}ms` }}
      data-problem={problem ?? undefined}
    >
      {url ? (
        <img src={url} alt={state.meta.name} />
      ) : (
        <>
          {isAudioFile(state.meta.name, state.meta.mimeType) ? (
            <AudioLinesIcon size={18} aria-hidden="true" className="share-tile-icon" />
          ) : (
            <FileTextIcon size={18} aria-hidden="true" className="share-tile-icon" />
          )}
          <span className="share-tile-name">{state.meta.name}</span>
        </>
      )}
      {progress !== undefined && progress < 1 && (
        <span
          className="share-tile-bar"
          role="progressbar"
          aria-label={t("share.uploading", { name: state.meta.name })}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={Math.round(progress * 100)}
        >
          <span style={{ transform: `scaleX(${progress})` }} />
        </span>
      )}
    </li>
  );
}

/** What arrived, as a row of thumbnails. `progress` is by position in the share; a file that failed shakes once. */
export function ShareTiles({
  states,
  plain,
  progress,
  failedIndex,
}: {
  states: ShareFileState[];
  plain: ReadonlySet<number>;
  progress: Record<number, number>;
  failedIndex: number | null;
}) {
  if (states.length === 0) return null;
  const shown = states.length > TILES ? states.slice(0, TILES - 1) : states;
  const rest = states.length - shown.length;
  return (
    <ul aria-label={t("share.filesLabel")} className="share-tiles">
      {shown.map((state, order) => (
        <Tile
          key={state.index}
          state={state}
          order={order}
          plain={plain.has(state.index)}
          progress={progress[state.index]}
          failed={failedIndex === state.index}
        />
      ))}
      {rest > 0 && (
        <li className="share-tile share-tile-more" style={{ animationDelay: `${shown.length * 40}ms` }}>
          <span>+{rest}</span>
          <span className="sr-only"> {t("share.moreFiles")}</span>
        </li>
      )}
    </ul>
  );
}

/** One row per file that stays behind (red) or needs a yes (amber); "Send anyway" turns an unsupported file into a plain file. */
export function ShareProblems({
  states,
  plain,
  bot,
  onToggle,
}: {
  states: ShareFileState[];
  plain: ReadonlySet<number>;
  bot: string;
  onToggle: (index: number) => void;
}) {
  const rows = states.filter((state) => state.problem);
  if (rows.length === 0) return null;
  return (
    <div className="share-problems" aria-label={t("share.problemsLabel")}>
      {rows.map((state) => {
        const unsupported = state.problem === "unsupported";
        const sendAnyway = unsupported && plain.has(state.index);
        return (
          <div
            key={state.index}
            role={unsupported ? "group" : "alert"}
            className={clsx("share-problem", unsupported ? "is-warn" : "is-error", sendAnyway && "is-chosen")}
          >
            {unsupported ? (
              <FileTextIcon size={16} aria-hidden="true" />
            ) : (
              <TriangleAlertIcon size={16} aria-hidden="true" />
            )}
            <span className="min-w-0 flex-1">
              {sendAnyway ? t("share.plainFile", { name: state.meta.name }) : shareProblemText(state, bot)}
            </span>
            {unsupported && (
              <Pill variant="soft" className="share-problem-action" onClick={() => onToggle(state.index)}>
                <PaperclipIcon size={14} aria-hidden="true" />
                {sendAnyway ? t("share.dontSend") : t("share.sendAnyway", { label: t("share.send") })}
              </Pill>
            )}
          </div>
        );
      })}
    </div>
  );
}

/** A link from the browser: the page's title and where it lives, never fetched (the sheet reaches nowhere on its own). */
export function ShareLinkCard({ payload }: { payload: SharePayload }) {
  const link = payload.url ? safeShareLink(payload.url) : null;
  if (!payload.url) return null;
  const host = link ? new URL(link).hostname.replace(/^www\./, "") : "";
  return (
    <div className="share-link-card">
      <span className="share-link-tile" aria-hidden="true">
        <GlobeIcon size={18} />
      </span>
      <span className="min-w-0 flex-1">
        <span className="block break-words text-[14px] leading-5 font-medium text-fg">
          {payload.title || host || payload.url}
        </span>
        {link ? (
          <a
            className="share-link block truncate text-[12.5px]"
            href={link}
            target="_blank"
            rel="noopener noreferrer"
            title={payload.url}
          >
            {host}
          </a>
        ) : (
          <span className="block break-all text-[12.5px] text-muted">{payload.url}</span>
        )}
      </span>
    </div>
  );
}
