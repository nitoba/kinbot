import { ScrollStrip } from "./kinbot/ScrollStrip";
import { useEffect, useId, useMemo, useState, type KeyboardEvent } from "react";
import { FileTextIcon, GlobeIcon, ImageIcon, LibraryIcon, PanelsTopLeftIcon, VideoIcon } from "../icons";
import { useApp, watchThread } from "../store";
import { BoneRows, Tile } from "./kinbot/finish";
import {
  botLibraryDir,
  conversationLibrary,
  filterLibraryEntries,
  libraryAge,
  libraryGroups,
  mergeLibraryEntries,
  workspaceListingEntries,
  type LibraryEntry,
} from "../lib/library";
import { listLibraryFiles, isLibraryPage } from "../lib/librarySearch";
import { workspaceFileKind } from "../lib/workspaceLinks";
import { workspaceClient } from "../lib/workspaceTransport";
import { workspaceAssetUrl } from "../lib/workspaceAssets";
import { WorkspaceResourceViewer } from "./WorkspaceResource";
import type { Bot } from "../lib/types";
import { t } from "../lib/i18n";
import type { MessageKey } from "../../../shared/i18n/index.mts";

const LIBRARY_FILTERS = ["All", "Pages", "Media", "Links", "Files"];
const FILTER_LABELS: Record<string, MessageKey> = {
  All: "library.filter.All",
  Pages: "library.filter.Pages",
  Media: "library.filter.Media",
  Links: "library.filter.Links",
  Files: "library.filter.Files",
};
const EMPTY_LABELS: Record<string, MessageKey> = {
  Pages: "library.empty.Pages",
  Media: "library.empty.Media",
  Links: "library.empty.Links",
  Files: "library.empty.Files",
};

export function Library({ bot }: { bot: Bot }) {
  const [filter, setFilter] = useState("All");
  const [files, setFiles] = useState<LibraryEntry[] | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [opened, setOpened] = useState<Exclude<LibraryEntry, { kind: "link" }> | null>(null);
  const [error, setError] = useState(false);
  const ids = useId();
  const data = useApp((s) => (bot.mainThreadId ? s.threadData[bot.mainThreadId] : undefined));
  useEffect(() => {
    try {
      workspaceClient(bot.mainThreadId);
      return bot.mainThreadId ? watchThread(bot.mainThreadId, false) : undefined;
    } catch {
      return undefined;
    }
  }, [bot.mainThreadId]);
  useEffect(() => {
    setFiles(null);
    setError(false);
    let live = true;
    const workspace = { workspaceRoot: bot.workspaceRoot, threadId: bot.mainThreadId, libraryDir: botLibraryDir(bot) };
    Promise.resolve()
      .then(() => listLibraryFiles(workspace))
      .then((result) => {
        const entries = workspaceListingEntries(result, workspace);
        if (live) setFiles(entries);
      })
      .catch(() => {
        if (live) {
          setError(true);
          setFiles([]);
        }
      });
    return () => {
      live = false;
    };
  }, [bot.workspaceRoot, bot.mainThreadId, bot.adopted, attempt]);
  useEffect(() => {
    setOpened(null);
  }, [bot.workspaceRoot, bot.mainThreadId]);
  const items = useMemo(
    () =>
      conversationLibrary(Object.values(data?.items ?? {}), {
        workspaceRoot: bot.workspaceRoot,
        threadId: bot.mainThreadId,
        libraryDir: botLibraryDir(bot),
      }),
    [data?.items, bot.workspaceRoot, bot.mainThreadId, bot.adopted],
  );
  const source = mergeLibraryEntries(items, files ?? []);
  const visible = filterLibraryEntries(source, filter);
  // A tablist is one tab stop: arrow keys, Home and End move between the filters (as in Details).
  const onFilterKeyDown = (event: KeyboardEvent<HTMLButtonElement>, index: number) => {
    const last = LIBRARY_FILTERS.length - 1;
    const next =
      event.key === "ArrowRight"
        ? index === last
          ? 0
          : index + 1
        : event.key === "ArrowLeft"
          ? index === 0
            ? last
            : index - 1
          : event.key === "Home"
            ? 0
            : event.key === "End"
              ? last
              : null;
    if (next === null) return;
    event.preventDefault();
    setFilter(LIBRARY_FILTERS[next]);
    (event.currentTarget.parentElement?.children[next] as HTMLElement | undefined)?.focus();
  };
  return (
    <div className="library-view">
      <ScrollStrip outer="mb-4" className="library-filters gap-0.5" role="tablist" aria-label={t("library.filters")}>
        {LIBRARY_FILTERS.map((name, index) => (
          <button
            key={name}
            id={`${ids}-tab-${name}`}
            type="button"
            role="tab"
            aria-selected={filter === name}
            aria-controls={`${ids}-panel`}
            tabIndex={filter === name ? 0 : -1}
            onClick={() => setFilter(name)}
            onKeyDown={(event) => onFilterKeyDown(event, index)}
            className="library-filter"
          >
            {t(FILTER_LABELS[name] ?? "library.filter.All")}
          </button>
        ))}
      </ScrollStrip>
      <div
        role="tabpanel"
        id={`${ids}-panel`}
        aria-labelledby={`${ids}-tab-${filter}`}
        tabIndex={visible.length ? undefined : 0}
      >
        {libraryGroups(visible).map((group) => (
          <section key={group.label} className="library-time-group">
            {group.label && <h3 className="details-section-head">{group.label}</h3>}
            <div className="library-list kf-rows settings-card">
              {group.entries.map((item) => {
                const age = libraryAge(item.at);
                const content = (
                  <>
                    <Tile>
                      {isLibraryPage(item) ? (
                        <PanelsTopLeftIcon size={19} />
                      ) : item.kind === "link" ? (
                        <GlobeIcon size={19} />
                      ) : item.kind === "media" ? (
                        <LibraryThumbnail item={item} threadId={bot.mainThreadId} />
                      ) : (
                        <FileTextIcon size={19} />
                      )}
                    </Tile>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-[14px] leading-5 font-medium">{item.title}</span>
                      <span className="block truncate text-[12.5px] leading-[18px] text-muted">
                        {isLibraryPage(item) ? (
                          <>
                            <span>{t("library.canvas")}</span>
                            {" · "}
                            <span>{t("library.private")}</span>
                          </>
                        ) : (
                          item.detail
                        )}
                        {item.kind !== "link" && age && ` · ${age}`}
                      </span>
                    </span>
                  </>
                );
                const row =
                  "library-row kf-row !flex gap-3.5";
                return item.kind === "link" ? (
                  <a key={item.id} className={row} data-press="" href={item.href} target="_blank" rel="noreferrer">
                    {content}
                  </a>
                ) : (
                  <button key={item.id} className={row} data-press="" onClick={() => setOpened(item)}>
                    {content}
                  </button>
                );
              })}
            </div>
          </section>
        ))}
        {files === null ? (
          <div role="status" aria-label={t("library.loading")} className="shimmer-container">
            <BoneRows rows={4} />
          </div>
        ) : !visible.length ? (
          <div className="kf-card details-empty">
            <Tile size={44}>
              <LibraryIcon size={22} />
            </Tile>
            {EMPTY_LABELS[filter] ? t(EMPTY_LABELS[filter]) : t("library.emptyAll", { name: bot.name })}
          </div>
        ) : null}
        {error && (
          <p role="status" className="mt-3 text-[13px] text-muted">
            {t("library.loadFailed")}{" "}
            <button className="underline" onClick={() => setAttempt((value) => value + 1)}>
              {t("library.retry")}
            </button>
          </p>
        )}
      </div>
      {opened && (
        <WorkspaceResourceViewer
          scopeThreadId={bot.mainThreadId}
          resource={opened.resource}
          title={opened.title}
          fileKind={opened.kind === "media" ? (opened.detail === "Video" ? "video" : "image") : undefined}
          onClose={() => setOpened(null)}
        />
      )}
    </div>
  );
}

function LibraryThumbnail({
  item,
  threadId,
}: {
  item: Exclude<LibraryEntry, { kind: "link" }>;
  threadId: string | null;
}) {
  const [url, setUrl] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  const resourceKey = JSON.stringify(item.resource);
  const video = item.detail === "Video" || workspaceFileKind(item.title) === "video";
  useEffect(() => {
    let live = true;
    setUrl(null);
    setFailed(false);
    void workspaceAssetUrl(item.resource, threadId)
      .then((url) => {
        if (live) setUrl(url);
      })
      .catch(() => {
        if (live) setFailed(true);
      });
    return () => {
      live = false;
    };
  }, [resourceKey, threadId]);
  if (!url || failed) return video ? <VideoIcon size={20} /> : <ImageIcon size={20} />;
  const props = { src: url, className: "size-full object-cover", onError: () => setFailed(true) };
  return video ? (
    <video {...props} muted playsInline preload="metadata" aria-hidden="true" />
  ) : (
    <img {...props} alt="" loading="lazy" />
  );
}
