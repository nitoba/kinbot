import { memo, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import clsx from "clsx";
import {
  ClockIcon,
  ExternalLinkIcon,
  FileTextIcon,
  KeyRoundIcon,
  Maximize2Icon,
  MonitorIcon,
  PencilIcon,
  SendIcon,
  SparklesIcon,
  SquareIcon,
  XIcon,
} from "../icons";
import { Avatar } from "./Avatar";
import { SubagentRow } from "./ThreadFamily";
import { sameTaskBot } from "../lib/threadFamily";
import { Spinner } from "./ui";
import { assetUrl, selectThread, useApp } from "../store";
import { timeAgo } from "../lib/projects";
import { clockTime, dayLabel, fullDay, fullTime } from "../lib/messageTime";
import { assetKey, assetSource } from "../lib/assetCopies";
import type { Entry } from "../lib/transcript";
import type { Bot } from "../lib/types";
import { useVisualViewport } from "../lib/useVisualViewport";
import "./AutomatedCard.css";
import "./PageCard.css";
import { ResourceComposer } from "./WorkspaceResource";

// i18n-todo:start (the conversation's own lines, not yet translated)
export function DateSep({ at }: { at: string }) {
  const date = new Date(at);
  if (Number.isNaN(date.getTime())) return null;
  return (
    <div className="py-3 text-center text-[12px] text-muted">
      <time dateTime={at} title={fullDay(date)}>
        {dayLabel(date)}
      </time>
    </div>
  );
}

/** A bubble's time of day. Hover shows the full date; a tap toggles it, for touch screens. */
export function MessageTime({
  at,
  align = "start",
  className,
}: {
  at: string;
  align?: "start" | "end";
  className?: string;
}) {
  const [full, setFull] = useState(false);
  const date = new Date(at);
  if (Number.isNaN(date.getTime())) return null;
  const long = fullTime(date);
  return (
    <button
      type="button"
      aria-label={long}
      aria-pressed={full}
      title={long}
      onClick={() => setFull((value) => !value)}
      className={clsx(
        "max-w-full cursor-pointer select-none rounded-sm text-[11px] leading-4 text-muted pointer-coarse:min-h-6 tabular-nums focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent",
        align === "end" ? "text-end" : "text-start",
        className,
      )}
    >
      <time dateTime={at}>{full ? long : clockTime(date)}</time>
    </button>
  );
}

const EVENT_ICON = {
  routine: <ClockIcon size={13} />,
  memory: <SparklesIcon size={13} />,
  rename: <PencilIcon size={12} />,
  send: <SendIcon size={12} />,
  task: <SparklesIcon size={13} />,
  stop: <SquareIcon size={11} />,
  file: <FileTextIcon size={13} />,
  vault: <KeyRoundIcon size={12} />,
};

export function EventLine({ entry }: { entry: Extract<Entry, { kind: "event" }> }) {
  return (
    <div className="fade-up flex items-center justify-center gap-1.5 py-2 text-[13px] text-muted">
      <span>{entry.text}</span>
      {entry.bot ? (
        <Avatar shape={entry.bot.shape} color={entry.bot.color} picture={entry.bot.avatarImage} size={14} />
      ) : (
        entry.icon && entry.icon !== "send" && <span className="opacity-80">{EVENT_ICON[entry.icon]}</span>
      )}
      {entry.strong && <span className="text-fg">{entry.strong}</span>}
    </div>
  );
}

const ROUTINE_STATE_LABEL = {
  finished: "Completed",
  passed: "Passed quietly",
  failed: "Failed",
  waiting: "Needs attention",
  running: "Running…",
  stopped: "Stopped",
  unavailable: "Result unavailable",
} as const;

/** A routine's report, derived from T3's run; it is not a model turn and never wakes the Bot. */
export function RoutineReportLine({ entry, bot }: { entry: Extract<Entry, { kind: "routine-report" }>; bot: Bot }) {
  const state = ROUTINE_STATE_LABEL[entry.state];
  return (
    <div
      role="group"
      aria-label={`${bot.name}, routine ${entry.title}: ${state}`}
      className="fade-up flex flex-wrap items-center justify-start gap-x-2 gap-y-1 py-2 text-left text-[13px] text-muted sm:justify-center sm:text-center"
    >
      <ClockIcon size={13} className="shrink-0 opacity-80" aria-hidden="true" />
      <Avatar shape={bot.shape} color={bot.color} picture={bot.avatarImage} size={14} />
      <span className="sr-only">{bot.name}</span>
      <span className="break-words text-fg">{entry.title}</span>
      <span
        className={clsx(
          "shrink-0",
          entry.state === "failed"
            ? "text-danger"
            : entry.state === "waiting"
              ? "text-attention"
              : entry.state === "running" || entry.state === "passed"
                ? "text-muted"
                : "text-fg",
        )}
      >
        {state}
      </span>
      <span
        className={clsx(
          "line-clamp-2 min-w-0 flex-1 sm:line-clamp-1 sm:flex-none",
          entry.state === "failed" ? "text-danger" : entry.state === "passed" ? "text-muted" : "text-fg",
        )}
      >
        {entry.summary}
      </span>
      <time dateTime={entry.at} className="shrink-0 text-[12px]">
        {timeAgo(entry.at)}
      </time>
      {entry.threadId && (
        <button
          type="button"
          aria-label={`Open the ${entry.title} conversation`}
          className="inline-flex min-h-6 min-w-6 shrink-0 items-center px-1 underline underline-offset-2 hover:text-fg max-sm:min-h-11"
          onClick={() => selectThread(bot, entry.threadId!)}
        >
          Open
        </button>
      )}
    </div>
  );
}

export function AutomatedCard({ entry }: { entry: Extract<Entry, { kind: "automated" }> }) {
  const { message, fromBot } = entry;
  return (
    <div className="automated-card fade-up">
      <div className="automated-head">
        {fromBot ? (
          <Avatar shape={fromBot.shape} color={fromBot.color} picture={fromBot.avatarImage} size={20} />
        ) : (
          <ClockIcon size={15} aria-hidden="true" />
        )}
        <span className="automated-title">{message.summary}</span>
        <span className="automated-from">From {message.from}</span>
      </div>
      {message.issues.length > 0 && (
        <ul className="automated-issues">
          {message.issues.map((issue) => (
            <li key={issue.id} data-level={issue.level} title={issue.detail}>
              <span className="automated-dot" aria-hidden="true" />
              <span className="automated-issue">{issue.title}</span>
              {issue.state && <span className="automated-state">{issue.state}</span>}
              <span className="sr-only">{issue.level}</span>
            </li>
          ))}
        </ul>
      )}
      <details className="automated-details">
        <summary>Instructions</summary>
        <div className="automated-body">{message.text}</div>
      </details>
    </div>
  );
}

// i18n-todo:end
function CardShell({ children, className }: { children: React.ReactNode; className?: string }) {
  // (#118) a request card (a secret, the vault) is a trusted part: a theme's CSS never reaches inside it.
  return (
    <div
      data-kin-trusted=""
      className={clsx("fade-up my-1.5 w-full max-w-[560px] rounded-[18px] bg-card p-1.5", className)}
    >
      {children}
    </div>
  );
}

function CardHeader({ icon, title, status }: { icon: React.ReactNode; title: string; status?: React.ReactNode }) {
  return (
    <div className="flex h-8 items-center gap-2 px-2.5 text-[13px]">
      <span className="text-muted">{icon}</span>
      <span className="font-medium">{title}</span>
      <span className="ml-auto text-[12.5px] text-muted">{status}</span>
    </div>
  );
}

export { ApprovalCard } from "./kinbot/ApprovalCard";
export { QuestionCard } from "./kinbot/QuestionCard";
export { SecretCard } from "./kinbot/SecretCard";

// ---------- subagent ----------
// i18n-todo:start (subagent, file, image, error and page cards, not yet translated)
export const SubagentCard = memo(
  function SubagentCard({
    entry,
    bot,
    threadId,
  }: {
    entry: Extract<Entry, { kind: "subagent" }>;
    bot: Bot;
    threadId: string;
  }) {
    return (
      <div className="subagent-card fade-up w-full max-w-[560px]">
        <SubagentRow bot={bot} parentThreadId={threadId} item={entry.item} />
      </div>
    );
  },
  (previous, next) =>
    previous.entry.item === next.entry.item &&
    previous.threadId === next.threadId &&
    sameTaskBot(previous.bot, next.bot),
);

// ---------- file ----------
export function FileCard({
  entry,
  bot,
  onOpen,
}: {
  entry: Extract<Entry, { kind: "file" }>;
  bot: Bot;
  onOpen: (path: string) => void;
}) {
  const name = entry.path.split("/").pop() ?? entry.path;
  return (
    <button
      onClick={() => onOpen(entry.path)}
      className="fade-up my-1 flex w-full max-w-[360px] items-center gap-3 rounded-2xl bg-card px-3 py-2.5 text-left hover:bg-active"
    >
      <span className="grid size-9 place-items-center rounded-xl bg-card-inner text-muted">
        <FileTextIcon size={16} />
      </span>
      <span className="min-w-0">
        <span className="block truncate text-[14px]">{name}</span>
        <span className="block truncate text-[12px] text-muted">{bot.name}'s Library</span>
      </span>
    </button>
  );
}

// ---------- tool screenshot ----------
export function ToolImage({
  entry,
  threadId,
  botName,
}: {
  entry: Extract<Entry, { kind: "image" }>;
  threadId: string;
  botName: string;
}) {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    assetSource(
      () => assetUrl({ _tag: "tool-output-image", threadId, itemId: entry.item.id, index: entry.index }),
      assetKey({ _tag: "tool-output-image", threadId, itemId: entry.item.id, index: entry.index }),
      { owner: `view:${threadId}` },
    )
      .then(setUrl)
      .catch(() => setUrl(null));
  }, [threadId, entry.item.id, entry.index]);
  if (!url) return null;
  // Signed on every open: the URL behind the thumbnail may have expired, or be this device's copy.
  const openOriginal = () => {
    const tab = window.open("", "_blank");
    assetUrl({ _tag: "tool-output-image", threadId, itemId: entry.item.id, index: entry.index })
      .then((signed) => {
        if (!signed.startsWith("/t3/")) throw new Error("Invalid asset response");
        if (tab) {
          tab.opener = null;
          tab.location.href = signed;
        }
      })
      .catch(() => tab?.close());
  };
  return (
    <CardShell className="max-w-[420px]">
      <CardHeader icon={<MonitorIcon size={14} />} title="Computer" status="Done" />
      {/* The picture may be this device's copy; the original opens from a URL signed now. */}
      <button
        type="button"
        aria-label={`Open ${botName}'s screen`}
        className="block w-full cursor-pointer overflow-hidden rounded-[13px] bg-card-inner p-0"
        onClick={openOriginal}
        onAuxClick={(event) => {
          if (event.button === 1) openOriginal();
        }}
      >
        <img src={url} alt={`${botName}'s screen`} className="w-full" />
      </button>
    </CardShell>
  );
}

export function ErrorLine({ message }: { message: string }) {
  return (
    <div className="fade-up my-1 max-w-[560px] rounded-2xl border border-danger/30 bg-danger/10 px-3.5 py-2.5 text-[13px] text-danger">
      {message}
    </div>
  );
}

export function useBotsByThread() {
  const bots = useApp((s) => s.bots);
  const historical = useApp((s) => s.historicalBots);
  return useMemo(
    () =>
      new Map(
        [...Object.values(historical), ...Object.values(bots)].flatMap((b) =>
          b.mainThreadId ? [[b.mainThreadId, b]] : [],
        ),
      ),
    [bots, historical],
  );
}

// ---------- page (html_render) ----------
// Chat shows a cropped, noninteractive preview. Opening the card creates the interactive Page.
// Both views receive the app's theme, font, and chart palette inside the sandbox.

const PAGE_THEME = (dark: boolean) => {
  const t = dark
    ? {
        fg: "#f5f5f5",
        muted: "rgba(245,245,245,.62)",
        subtle: "rgba(245,245,245,.06)",
        line: "rgba(245,245,245,.09)",
        input: "rgba(245,245,245,.13)",
      }
    : {
        fg: "#1c1c1c",
        muted: "rgba(28,28,28,.62)",
        subtle: "rgba(28,28,28,.05)",
        line: "rgba(28,28,28,.09)",
        input: "rgba(28,28,28,.16)",
      };
  return `:root{color-scheme:${dark ? "dark" : "light"};--background:transparent;--foreground:${t.fg};--muted:${t.subtle};--muted-foreground:${t.muted};--card:${t.subtle};--card-foreground:${t.fg};--popover:${dark ? "#1f1f1f" : "#fff"};--popover-foreground:${t.fg};--secondary:${t.subtle};--secondary-foreground:${t.fg};--border:${t.line};--input:${t.input};--ring:#3f7ff0;--primary:${dark ? "#f5f5f5" : "#1c1c1c"};--primary-foreground:${dark ? "#121212" : "#fff"};--accent:#3f7ff0;--accent-foreground:#fff;--accent-surface:${t.subtle};--accent-surface-foreground:${t.fg};--destructive:#e5484d;--destructive-foreground:#e5484d;--destructive-surface:rgba(229,72,77,.12);--warning:#f0a83a;--warning-foreground:#f0a83a;--warning-surface:rgba(240,168,58,.12);--success:#4fb661;--success-foreground:#4fb661;--info:#3f7ff0;--info-foreground:#3f7ff0;--code-background:${t.subtle};--code-foreground:${t.fg};--chart-1:#3f7ff0;--chart-2:#5bb5a2;--chart-3:#f0a83a;--chart-4:#8a5cf5;--chart-5:#e2509c;--chart-6:#4fb661;--radius:0.75rem;--font-sans:-apple-system,BlinkMacSystemFont,"Segoe UI",system-ui,sans-serif;--font-mono:ui-monospace,SFMono-Regular,Menlo,monospace}html,body{background:transparent!important}body{margin:0;font-family:var(--font-sans);-webkit-font-smoothing:antialiased}`;
};

const RESIZE_SCRIPT = `<script>(()=>{const post=()=>parent.postMessage({botPageHeight:Math.ceil(document.documentElement.scrollHeight)},"*");new ResizeObserver(post).observe(document.documentElement);addEventListener("load",post);post();})()</script>`;

function themedPage(html: string, dark: boolean) {
  const style = `<style id="t3-theme">${PAGE_THEME(dark)}</style>`;
  let out = /<style id="t3-theme">[\s\S]*?<\/style>/.test(html)
    ? html.replace(/<style id="t3-theme">[\s\S]*?<\/style>/, style)
    : /<head[^>]*>/i.test(html)
      ? html.replace(/<head[^>]*>/i, (m) => m + style)
      : /<html[^>]*>/i.test(html)
        ? html.replace(/<html[^>]*>/i, (m) => `${m}<head>${style}</head>`)
        : style + html;
  out = out.includes("</body>") ? out.replace("</body>", RESIZE_SCRIPT + "</body>") : out + RESIZE_SCRIPT;
  return out;
}

type PageEntry = Extract<Entry, { kind: "page" }>;
type PageLoad = { kind: "loading" } | { kind: "ready"; html: string; url: string } | { kind: "error" };
const pageHeight = (height: number) =>
  Number.isFinite(height) && height > 0 ? Math.min(Math.max(height, 240), 1400) : 480;
const pageIsDark = () => typeof document !== "undefined" && document.documentElement.classList.contains("dark");
function subscribePageTheme(changed: () => void) {
  const observer = new window.MutationObserver(changed);
  observer.observe(document.documentElement, { attributes: true, attributeFilter: ["class"] });
  return () => observer.disconnect();
}

export function PageCard({
  entry,
  threadId,
  onAsk,
}: {
  entry: PageEntry;
  threadId?: string;
  onAsk?: (text: string) => Promise<void>;
}) {
  return <PagePreview entry={entry} threadId={threadId} onAsk={onAsk} />;
}

function PagePreview({
  entry,
  threadId,
  onAsk,
}: {
  entry: PageEntry;
  threadId?: string;
  onAsk?: (text: string) => Promise<void>;
}) {
  const [load, setLoad] = useState<PageLoad>({ kind: "loading" });
  const [attempt, setAttempt] = useState(0);
  const [updateError, setUpdateError] = useState(false);
  const [updated, setUpdated] = useState(false);
  const [viewerLoad, setViewerLoad] = useState<{ html: string; url: string } | null>(null);
  const [pending, setPending] = useState<{ html: string; url: string } | null>(null);
  const current = useRef<{ html: string; url: string } | null>(null);
  const isOpen = useRef(false);
  const [height, setHeight] = useState(() => pageHeight(entry.height));
  const [full, setFull] = useState(false);
  const viewport = useVisualViewport(full);
  const frame = useRef<HTMLIFrameElement>(null);
  const opener = useRef<HTMLButtonElement>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const close = useRef<HTMLButtonElement>(null);
  const dark = useSyncExternalStore(subscribePageTheme, pageIsDark, () => false);
  const title = entry.title.trim() || "Untitled page";
  const doc = load.kind === "ready" ? themedPage(load.html, dark) : null;

  useEffect(() => {
    const controller = new AbortController();
    setUpdateError(false);
    if (!current.current) setLoad({ kind: "loading" });
    const read = async () => {
      try {
        const url = await assetUrl({ _tag: "attachment", attachmentId: entry.attachmentId, disposition: "inline" });
        if (controller.signal.aborted) return;
        const response = await fetch(url, { signal: controller.signal });
        if (!response.ok) throw new Error("Page unavailable");
        const html = await response.text();
        if (!controller.signal.aborted) {
          const next = { html, url };
          const hadPage = !!current.current;
          current.current = next;
          setLoad({ kind: "ready", ...next });
          if (hadPage) {
            setUpdated(true);
            // The parent can't see input inside the sandboxed frame, so an open viewer always asks before reloading.
            if (isOpen.current) setPending(next);
          }
        }
      } catch {
        if (!controller.signal.aborted) {
          if (current.current) setUpdateError(true);
          else setLoad({ kind: "error" });
        }
      }
    };
    void read();
    return () => controller.abort();
  }, [entry.attachmentId, attempt]);

  useEffect(() => {
    if (!updated) return;
    const timer = window.setTimeout(() => setUpdated(false), 3000);
    return () => window.clearTimeout(timer);
  }, [updated, entry.attachmentId]);

  useEffect(() => {
    const onMessage = (event: MessageEvent<unknown>) => {
      const data = event.data;
      if (
        event.source !== frame.current?.contentWindow ||
        !data ||
        typeof data !== "object" ||
        !("botPageHeight" in data) ||
        typeof data.botPageHeight !== "number"
      )
        return;
      if (Number.isFinite(data.botPageHeight) && data.botPageHeight > 0) setHeight(pageHeight(data.botPageHeight));
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, []);

  useEffect(() => {
    if (!full || !dialog.current) return;
    const panel = dialog.current;
    const overflow = document.body.style.overflow;
    panel.showModal();
    close.current?.focus({ preventScroll: true });
    document.body.style.overflow = "hidden";
    return () => {
      panel.close();
      document.body.style.overflow = overflow;
      opener.current?.focus({ preventScroll: true });
    };
  }, [full]);

  return (
    <div className="page-card fade-up">
      {doc ? (
        <>
          <div className="page-card-preview">
            <iframe ref={frame} srcDoc={doc} title={title} sandbox="allow-scripts" style={{ height }} />
          </div>
          <button
            ref={opener}
            type="button"
            onClick={() => {
              isOpen.current = true;
              setPending(null);
              setViewerLoad(current.current);
              setFull(true);
            }}
            className="page-card-expand"
            aria-label={`Open page, ${title}`}
            title="Open full screen"
          >
            <Maximize2Icon size={16} aria-hidden="true" />
          </button>
        </>
      ) : (
        <div className="page-card-placeholder">
          {load.kind === "error" ? (
            <div role="alert">
              <p>Couldn't load this page.</p>
              <button type="button" onClick={() => setAttempt((value) => value + 1)}>
                Retry
              </button>
            </div>
          ) : (
            <span role="status" aria-label="Loading page">
              <Spinner />
            </span>
          )}
        </div>
      )}
      <span role="status" className="page-card-update">
        {updated ? "Updated" : null}
      </span>
      {updateError && (
        <div role="alert" className="page-card-update-error">
          Couldn't update this page. <button onClick={() => setAttempt((value) => value + 1)}>Retry</button>
        </div>
      )}
      {full && viewerLoad && (
        <dialog
          ref={dialog}
          className="page-viewer"
          style={viewport ? { height: viewport.height, top: viewport.top, bottom: "auto" } : undefined}
          aria-label={title}
          onCancel={(event) => {
            event.preventDefault();
            isOpen.current = false;
            setFull(false);
          }}
          onClose={() => {
            isOpen.current = false;
            setFull(false);
          }}
        >
          <div className="page-viewer-header">
            <button
              ref={close}
              type="button"
              onClick={() => {
                isOpen.current = false;
                setFull(false);
              }}
              className="page-viewer-action"
              aria-label="Close page"
            >
              <XIcon size={22} />
            </button>
            <span className="page-viewer-title">{title}</span>
            <a
              href={viewerLoad.url}
              target="_blank"
              rel="noreferrer"
              className="page-viewer-action"
              aria-label="Open in new tab"
            >
              <ExternalLinkIcon size={20} />
            </a>
          </div>
          <div className="page-viewer-update" role="status">
            {pending && (
              <>
                Update available ·{" "}
                <button
                  type="button"
                  onClick={() => {
                    setViewerLoad(pending);
                    setPending(null);
                  }}
                >
                  Reload
                </button>{" "}
                <span>Reloading resets interactive state.</span>
              </>
            )}
          </div>
          <div className="page-viewer-content">
            <iframe srcDoc={themedPage(viewerLoad.html, dark)} title={title} sandbox="allow-scripts allow-popups" />
          </div>
          {onAsk && threadId && (
            <ResourceComposer
              title={title}
              draftKey={JSON.stringify([threadId, entry.artifactPath ?? entry.attachmentId])}
              onAsk={onAsk}
            />
          )}
        </dialog>
      )}
    </div>
  );
}
// i18n-todo:end
