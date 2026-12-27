import { useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import clsx from "clsx";
import { CloudDownloadIcon, DownloadIcon, FileTextIcon, XIcon } from "../icons";
import { assetUrl, type Attachment } from "../store";
import { assetKey, assetSource, isAssetSource } from "../lib/assetCopies";
import { fileGlyphKind, fileTypeLabel, formatSize } from "../lib/fileCards";
import { FileCard } from "./FileCard";
import { workspaceFileKind } from "../lib/workspaceLinks";
import { WorkspaceResourceViewer } from "./WorkspaceResource";
import { useOpenImage } from "./ImageViewer";
import { Spinner } from "./ui";
import { ScrollStrip } from "./kinbot/ScrollStrip";
import { ReducedNote } from "./kinbot/ReducedNote";
import "./composer-photos.css";
import { t } from "../lib/i18n"; // #73

type FileKind = ReturnType<typeof workspaceFileKind>;
type ChatAttachment = {
  id: string;
  name: string;
  type: "image" | "file";
  fileKind: FileKind;
  mimeType: string | null;
  sizeBytes: number | null;
  previewUrl?: string;
};

const MIME_FORMATS = new Map<string, { label: string; kind: FileKind }>([
  ["image/png", { label: "PNG", kind: "image" }],
  ["image/jpeg", { label: "JPEG", kind: "image" }],
  ["image/gif", { label: "GIF", kind: "image" }],
  ["image/webp", { label: "WEBP", kind: "image" }],
  ["image/avif", { label: "AVIF", kind: "image" }],
  ["image/bmp", { label: "BMP", kind: "image" }],
  ["image/svg+xml", { label: "SVG", kind: "image" }],
  ["image/tiff", { label: "TIFF", kind: "image" }],
  ["image/heic", { label: "HEIC", kind: "image" }],
  ["image/heif", { label: "HEIF", kind: "image" }],
  ["image/x-icon", { label: "ICO", kind: "image" }],
  ["image/vnd.microsoft.icon", { label: "ICO", kind: "image" }],
  ["video/mp4", { label: "MP4", kind: "video" }],
  ["video/webm", { label: "WEBM", kind: "video" }],
  ["video/quicktime", { label: "MOV", kind: "video" }],
  ["video/ogg", { label: "OGV", kind: "video" }],
  ["application/pdf", { label: "PDF", kind: "pdf" }],
  ["text/html", { label: "HTML", kind: "html" }],
  [
    "text/plain",
    {
      get label() {
        return t("words.textKind");
      },
      kind: "text",
    },
  ],
  ["text/csv", { label: "CSV", kind: "text" }],
  ["text/tab-separated-values", { label: "TSV", kind: "text" }],
  [
    "text/markdown",
    {
      get label() {
        return t("attach.markdown");
      },
      kind: "text",
    },
  ],
  ["application/json", { label: "JSON", kind: "text" }],
  ["application/xml", { label: "XML", kind: "text" }],
  ["text/xml", { label: "XML", kind: "text" }],
  ["text/css", { label: "CSS", kind: "text" }],
  ["text/javascript", { label: "JavaScript", kind: "text" }],
  ["application/javascript", { label: "JavaScript", kind: "text" }],
  ["application/yaml", { label: "YAML", kind: "text" }],
  ["text/yaml", { label: "YAML", kind: "text" }],
]);

function presentation(attachment: ChatAttachment) {
  const extension = /^(.+)\.([a-z\d]{1,12})$/i.exec(attachment.name);
  const format = MIME_FORMATS.get(attachment.mimeType ?? "");
  const label = extension
    ? fileTypeLabel(attachment.name)
    : (format?.label ?? (attachment.type === "image" ? t("words.image") : t("words.file")));
  return { name: attachment.name, detail: formatSize(attachment.sizeBytes) ?? label };
}

function attachmentsFrom(values: unknown[]): ChatAttachment[] {
  return values.flatMap((value): ChatAttachment[] => {
    if (
      typeof value !== "object" ||
      value === null ||
      !("id" in value) ||
      typeof value.id !== "string" ||
      !value.id.trim() ||
      value.id.length > 256
    )
      return [];
    const name =
      "name" in value && typeof value.name === "string" && value.name.trim().length
        ? value.name
        : t("attach.attachment");
    const mime =
      "mimeType" in value && typeof value.mimeType === "string" && value.mimeType.length <= 256
        ? value.mimeType.split(";", 1)[0].trim().toLowerCase()
        : "";
    const mimeType = /^[a-z\d!#$&^_.+-]+\/[a-z\d!#$&^_.+-]+$/.test(mime) ? mime : null;
    const fileKind =
      MIME_FORMATS.get(mimeType ?? "")?.kind ??
      ("type" in value && value.type === "image" ? "image" : workspaceFileKind(name));
    const sizeBytes =
      "sizeBytes" in value &&
      typeof value.sizeBytes === "number" &&
      Number.isSafeInteger(value.sizeBytes) &&
      value.sizeBytes >= 0
        ? value.sizeBytes
        : null;
    return [
      {
        id: value.id,
        name,
        type: fileKind === "image" ? "image" : "file",
        fileKind,
        mimeType,
        sizeBytes,
        previewUrl: "previewUrl" in value && typeof value.previewUrl === "string" ? value.previewUrl : undefined,
      },
    ];
  });
}

/** `owner`: the conversation (`view:<thread>`) or room (`room:<id>`) showing these, so its deletion takes the kept pictures. */
export function ChatAttachmentList({
  attachments,
  align = "end",
  onAsk,
  owner,
}: {
  attachments: unknown[];
  align?: "start" | "end";
  onAsk?: (fileName: string, text: string) => Promise<void>;
  owner?: string;
}) {
  const items = useMemo(() => attachmentsFrom(attachments), [attachments]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const selected = items.find((item) => item.id === selectedId);
  useEffect(() => {
    if (selectedId && !selected) setSelectedId(null);
  }, [selectedId, selected]);
  const resource: { _tag: "attachment"; attachmentId: string; disposition?: "inline" } | null = selected
    ? {
        _tag: "attachment",
        attachmentId: selected.id,
        ...(!["file", "sheet", "doc"].includes(selected.fileKind) ? { disposition: "inline" } : {}),
      }
    : null;
  return (
    <>
      <div
        className={clsx(
          "chat-attachments mb-1 flex min-w-0 flex-wrap gap-1.5",
          align === "start" ? "justify-start" : "justify-end",
        )}
      >
        {items.map((attachment) => (
          <Attachment
            key={attachment.id}
            attachment={attachment}
            owner={owner}
            onOpen={() => setSelectedId(attachment.id)}
          />
        ))}
      </div>
      {selected && (
        <WorkspaceResourceViewer
          key={selected.id}
          resource={resource}
          title={selected.name}
          fileKind={selected.fileKind}
          onClose={() => setSelectedId(null)}
          onAsk={onAsk ? (text) => onAsk(selected.name, text) : undefined}
        />
      )}
    </>
  );
}

function Attachment({ attachment, onOpen, owner }: { attachment: ChatAttachment; onOpen: () => void; owner?: string }) {
  const [thumbnail, setThumbnail] = useState<string | null>(attachment.previewUrl ?? null);
  const [downloadState, setDownloadState] = useState<"idle" | "preparing" | "started" | "error">("idle");
  const operation = useRef<symbol | null>(null);
  useEffect(() => {
    let live = true;
    setThumbnail(attachment.previewUrl ?? null);
    setDownloadState("idle");
    if (attachment.type === "image" && !attachment.previewUrl) {
      assetSource(
        () => assetUrl({ _tag: "attachment", attachmentId: attachment.id, disposition: "inline" }),
        assetKey({ _tag: "attachment", attachmentId: attachment.id }),
        { knownBytes: attachment.sizeBytes ?? undefined, owner },
      )
        .then((url) => {
          if (!isAssetSource(url)) throw new Error(t("attach.badResponse"));
          if (live) setThumbnail(url);
        })
        .catch(() => {
          if (live) setThumbnail(null);
        });
    }
    return () => {
      live = false;
      operation.current = null;
    };
  }, [attachment.id, attachment.name, attachment.previewUrl, attachment.type]);
  const download = async () => {
    if (operation.current) return;
    const token = Symbol();
    operation.current = token;
    setDownloadState("preparing");
    try {
      // A download is the original, signed now: a kept copy is only ever drawn, never handed out.
      const url = await assetUrl({ _tag: "attachment", attachmentId: attachment.id, disposition: "attachment" });
      if (operation.current !== token) return;
      if (!url.startsWith("/t3/")) throw new Error(t("attach.badResponse"));
      const link = document.createElement("a");
      link.href = url;
      link.download = attachment.name;
      link.hidden = true;
      document.body.appendChild(link);
      try {
        link.click();
      } finally {
        link.remove();
      }
      operation.current = null;
      setDownloadState("started");
    } catch {
      if (operation.current === token) {
        operation.current = null;
        setDownloadState("error");
      }
    }
  };
  const image = attachment.type === "image" && thumbnail;
  // Image attachments join their message's gallery; other files open in the resource sheet.
  const { ref, open, viewer } = useOpenImage(
    attachment.fileKind === "image"
      ? {
          key: `attachment:${attachment.id}`,
          alt: attachment.name,
          name: attachment.name,
          resource: { _tag: "attachment", attachmentId: attachment.id, disposition: "inline" },
          download: { _tag: "attachment", attachmentId: attachment.id, disposition: "attachment" },
        }
      : null,
  );
  const { name, detail } = presentation(attachment);
  return (
    <div className="min-w-0 max-w-full">
      {image ? (
        <div className="chat-attachment group relative flex min-w-0 max-w-full items-center gap-1 rounded-2xl">
          <button
            type="button"
            ref={ref}
            onClick={open}
            aria-label={t("words.openFile", { name: attachment.name })}
            title={attachment.name}
            // Room for a finger before the image is there, and beside "Download" when it is a tiny one.
            className="grid min-h-24 min-w-32 place-items-center overflow-hidden rounded-2xl hover:bg-hover focus-visible:outline-2 focus-visible:outline-accent"
          >
            <img
              src={thumbnail}
              alt={attachment.name}
              onError={() => setThumbnail(null)}
              className="chat-attachment-image max-h-56 max-w-[260px] rounded-2xl border border-line object-cover"
            />
          </button>
          <button
            type="button"
            onClick={download}
            disabled={downloadState === "preparing"}
            aria-label={t("words.downloadNamed", { name: attachment.name })}
            title={t("words.downloadNamed", { name: attachment.name })}
            className="kf-hit absolute right-1 bottom-1 grid size-9 shrink-0 place-items-center rounded-full border border-line bg-elevated/90 text-muted hover:bg-hover hover:text-fg focus-visible:outline-2 focus-visible:outline-accent disabled:opacity-50"
          >
            {downloadState === "preparing" ? <Spinner size={15} /> : <DownloadIcon size={15} aria-hidden="true" />}
          </button>
        </div>
      ) : (
        <FileCard
          name={name}
          detail={detail}
          kind={fileGlyphKind(attachment.name)}
          onOpen={attachment.fileKind === "image" ? open : onOpen}
          buttonRef={ref}
        >
          <button
            type="button"
            onClick={download}
            disabled={downloadState === "preparing"}
            aria-label={t("words.downloadNamed", { name: attachment.name })}
            title={t("words.downloadNamed", { name: attachment.name })}
            className="grid size-[18px] place-items-center rounded-full text-muted hover:text-fg focus-visible:outline-2 focus-visible:outline-accent disabled:opacity-50"
          >
            {downloadState === "preparing" ? <Spinner size={18} /> : <CloudDownloadIcon size={18} aria-hidden="true" />}
          </button>
        </FileCard>
      )}
      {downloadState === "error" && (
        <p role="alert" className="px-2 pt-1 text-[12px] text-muted">
          {t("attach.downloadFailed")}
        </p>
      )}
      {image && <ReducedNote name={attachment.name} sizeBytes={attachment.sizeBytes} />}
      {viewer}
      <span role="status" className="sr-only">
        {downloadState === "started"
          ? t("attach.downloadStarted")
          : downloadState === "preparing"
            ? t("attach.downloadPreparing")
            : ""}
      </span>
    </div>
  );
}

/**
 * The files chosen in a composer, before the message is sent. One place for the chip, the spinner
 * and the remove button, shared by a Bot's composer and a room's.
 * `vision` (#73): a Bot's composer says, under each picture, whether the model will see it.
 */
export type PendingVision = { botName: string; sees: boolean; modelName: string };
export function PendingAttachments({
  items,
  onRemove,
  vision,
  label,
}: {
  items: { attachment: Attachment; state: "uploading" | "ready"; progress?: number }[];
  onRemove: (id: string) => void;
  vision?: PendingVision;
  /** Names the strip, where the screen has more than one place to put files. */
  label?: string;
}) {
  // The strip is part of the composer only while it has something to show. An empty wrapper
  // still carried its top padding and left a blank band over the text field.
  if (items.length === 0) return null;
  return (
    <ScrollStrip
      outer="composer-pending-strip"
      className="composer-pending"
      role={label ? "group" : undefined}
      aria-label={label}
    >
      {items.map(({ attachment: a, state, progress }, index) => (
        <PendingAttachment
          key={a.id}
          index={index}
          attachment={a}
          state={state}
          progress={progress}
          onRemove={onRemove}
          vision={vision}
        />
      ))}
    </ScrollStrip>
  );
}

function PendingAttachment({
  index,
  attachment: a,
  state,
  progress,
  onRemove,
  vision,
}: {
  index: number;
  attachment: Attachment;
  state: "uploading" | "ready";
  progress?: number;
  onRemove: (id: string) => void;
  vision?: PendingVision;
}) {
  // A draft restored after a reload or a room switch keeps only metadata: sign the uploaded picture again.
  const restored = a.type === "image" && !a.previewUrl && state === "ready";
  const [signed, setSigned] = useState<string | null>(null);
  useEffect(() => {
    if (!restored) return;
    let live = true;
    assetUrl({ _tag: "attachment", attachmentId: a.id, disposition: "inline" }, a.environmentId)
      .then((url) => {
        if (live && isAssetSource(url)) setSigned(url);
      })
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [a.id, a.environmentId, restored]);
  const preview = a.previewUrl ?? signed ?? undefined;
  const percent = state === "uploading" && progress !== undefined ? Math.round(progress * 100) : null;
  // The card with words beside the picture is the phone's (and any Bot composer's) photo: it says how the upload is going and what the model will do with it.
  const card = !!vision && a.type === "image";
  const size = formatSize(a.sizeBytes) ?? "";
  const kind = fileGlyphKind(a.name);
  return (
    <div
      className={clsx("chat-pending-attachment", card && "chat-pending-card")}
      data-uploading={state === "uploading" || undefined}
      style={{ "--i": Math.min(index, 6) } as CSSProperties}
    >
      <div className="chat-pending-thumb">
        {preview ? (
          <img src={preview} alt={a.name} onError={() => setSigned(null)} />
        ) : (
          <span className="chat-pending-type" data-kind={kind}>
            {typeMark(a.name)}
          </span>
        )}
        {state === "uploading" && percent === null && (
          <span className="absolute inset-0 grid place-items-center">
            <Spinner />
          </span>
        )}
        {percent !== null && (
          <span
            className="chat-pending-bar"
            role="progressbar"
            aria-label={t("attach.uploadingNamed", { name: a.name })}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={percent}
          >
            <span style={{ transform: `scaleX(${percent / 100})` }} />
          </span>
        )}
      </div>
      <div className="chat-pending-words">
        <p className="chat-pending-name">{card ? t("attach.photo", { size }) : a.name}</p>
        {percent !== null ? (
          <p role="status" className="chat-pending-detail">
            {t("attach.uploadingPercent", { percent })}
          </p>
        ) : (
          !card && size && <p className="chat-pending-detail">{size}</p>
        )}
        {state === "ready" && a.type === "image" && <ReducedNote name={a.name} sizeBytes={a.sizeBytes} />}
        {card && (
          <p className={clsx("chat-pending-vision", vision.sees ? "is-sees" : "is-blind")}>
            {vision.sees
              ? t("attach.canSee", { name: vision.botName })
              : t("attach.cantSee", { model: vision.modelName ? ` · ${vision.modelName}` : "" })}
          </p>
        )}
      </div>
      <button
        onClick={() => onRemove(a.id)}
        className="composer-remove-attachment"
        aria-label={t("words.removeNamed", { name: a.name })}
        title={t("words.removeNamed", { name: a.name })}
      >
        <XIcon size={11} />
      </button>
    </div>
  );
}

/** The letters on a file's tile: its own ending, "PDF", "XLSX". */
const typeMark = (name: string) => /\.([a-z\d]{1,4})$/i.exec(name)?.[1]?.toUpperCase() ?? <FileTextIcon size={17} />;
