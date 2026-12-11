import { ScrollStrip } from "./kinbot/ScrollStrip";
import { useEffect, useId, useMemo, useState, type KeyboardEvent } from "react";
import { FileTextIcon, GlobeIcon, ImageIcon, LibraryIcon, PanelsTopLeftIcon, VideoIcon } from "../icons";
import clsx from "clsx";
import { useApp, watchThread } from "../store";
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
      <ScrollStrip outer="mb-5" className="library-filters gap-2" role="tablist" aria-label={t("library.filters")}>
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
            className={clsx(
              "shrink-0 rounded-full px-3 py-2 text-[14px]",
              filter === name ? "bg-pill text-pill-fg" : "bg-active text-fg",
            )}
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
            {group.label && <h3 className="mb-2 px-4 text-[14px] font-normal text-faint">{group.label}</h3>}
            <div className="library-list overflow-hidden rounded-[20px] bg-card">
              {group.entries.map((item) => {
                const age = libraryAge(item.at);
                const content = (
                  <>
                    <span className="grid size-6 shrink-0 place-items-center text-muted">
                      {isLibraryPage(item) ? (
                        <PanelsTopLeftIcon size={20} />
                      ) : item.kind === "link" ? (
                        <GlobeIcon size={20} />
                      ) : item.kind === "media" ? (
                        <LibraryThumbnail item={item} threadId={bot.mainThreadId} />
                      ) : (
                        <FileTextIcon size={20} />
                      )}
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-[14px]">{item.title}</span>
                      <span className="mt-1 block truncate text-[12px] text-muted">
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
                  "library-row flex w-full items-center gap-3 border-b border-line px-4 py-4 text-left transition-colors last:border-0 hover:bg-hover";
                return item.kind === "link" ? (
                  <a key={item.id} className={row} href={item.href} target="_blank" rel="noreferrer">
                    {content}
                  </a>
                ) : (
                  <button key={item.id} className={row} onClick={() => setOpened(item)}>
                    {content}
                  </button>
                );
              })}
            </div>
          </section>
        ))}
        {files === null ? (
          <div className="py-6 text-center text-[13px] text-muted">{t("library.loading")}</div>
        ) : !visible.length ? (
          <div className="rounded-2xl bg-card px-5 py-10 text-center text-[14px] text-muted">
            <LibraryIcon size={26} className="mx-auto mb-3" />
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
  const props = { src: url, className: "size-6 rounded-md object-cover", onError: () => setFailed(true) };
  return video ? (
    <video {...props} muted playsInline preload="metadata" aria-hidden="true" />
  ) : (
    <img {...props} alt="" loading="lazy" />
  );
}
