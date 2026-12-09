// Where "Import Bot from ZIP" asks for its file. Kinbot showed the browser's own "Choose file / No file chosen"
// beside a button; this is a drop zone ("Drop a .zip here, or choose one") with a hover and a drag-over state, and, once
// a file is picked, a chip with its name and size and a remove button. One FileButton stays mounted through every
// state, so the picker (and the keyboard) works the same before and after a file is chosen.
import { useEffect, useRef, useState, type DragEvent } from "react";
import { FileArchiveIcon, UploadIcon, XIcon } from "../../icons";
import { formatSize } from "../../lib/fileCards";
import { FileButton } from "./FileButton";

/** The biggest ZIP the importer takes. */
export const MAX_ZIP_BYTES = 20 * 1024 * 1024;

/** A ZIP by its name or its type (some systems send an empty type, others `application/x-zip-compressed`). */
export function isZipFile(file: { name: string; type: string }) {
  return /\.zip$/i.test(file.name) || file.type === "application/zip" || file.type === "application/x-zip-compressed";
}

const carriesFiles = (event: { dataTransfer: DataTransfer | null }) => !!event.dataTransfer?.types?.includes("Files");

export function ZipDrop({
  file,
  disabled,
  onFile,
  onRemove,
}: {
  file: File | null;
  disabled?: boolean;
  onFile: (file: File) => void;
  onRemove: () => void;
}) {
  const [over, setOver] = useState(false);
  const [rejected, setRejected] = useState(0); // how many files were turned away; the count restarts the message's entrance
  const depth = useRef(0); // dragenter and dragleave fire for every child the pointer crosses

  // A file dropped anywhere on the page, the zone included while it is busy, would be opened by the browser and the dialog
  // lost; the page always takes the drop, and only a free zone does something with it.
  useEffect(() => {
    const keep = (event: globalThis.DragEvent) => {
      if (carriesFiles(event)) event.preventDefault();
    };
    window.addEventListener("dragover", keep);
    window.addEventListener("drop", keep);
    return () => {
      window.removeEventListener("dragover", keep);
      window.removeEventListener("drop", keep);
    };
  }, []);

  const enter = (event: DragEvent) => {
    if (disabled || !carriesFiles(event)) return;
    event.preventDefault();
    depth.current += 1;
    setRejected(0);
    setOver(true);
  };
  const leave = (event: DragEvent) => {
    if (!carriesFiles(event)) return;
    depth.current = Math.max(0, depth.current - 1);
    if (!depth.current) setOver(false);
  };
  const drop = (event: DragEvent) => {
    if (!carriesFiles(event)) return;
    event.preventDefault();
    depth.current = 0;
    setOver(false);
    if (disabled) return;
    const dropped = event.dataTransfer?.files?.[0];
    if (!dropped) return;
    if (!isZipFile(dropped)) return setRejected((count) => count + 1);
    setRejected(0);
    onFile(dropped);
  };

  return (
    <div
      className="kin-zip"
      data-over={over || undefined}
      data-has-file={file ? "" : undefined}
      onDragEnter={enter}
      onDragOver={(event) => {
        if (!carriesFiles(event)) return;
        event.preventDefault();
        if (event.dataTransfer) event.dataTransfer.dropEffect = disabled ? "none" : "copy"; // the cursor says whether it lands
      }}
      onDragLeave={leave}
      onDrop={drop}
    >
      {file && (
        <div key={`${file.name}:${file.size}:${file.lastModified}`} className="kin-zip-chip">
          <span className="kin-zip-file" aria-hidden="true">
            <FileArchiveIcon size={18} />
          </span>
          <span className="kin-zip-meta">
            <span className="kin-zip-name" title={file.name}>
              {file.name}
            </span>
            <span className="kin-zip-size">{formatSize(file.size)}</span>
          </span>
          <button
            type="button"
            className="kin-zip-remove"
            aria-label={`Remove ${file.name}`}
            disabled={disabled}
            onClick={onRemove}
          >
            <XIcon size={14} aria-hidden="true" />
          </button>
        </div>
      )}
      <FileButton
        inputLabel="Choose Bot ZIP file"
        accept=".zip"
        disabled={disabled}
        onFiles={([chosen]) => {
          setRejected(0);
          onFile(chosen);
        }}
        className="kin-zip-zone"
      >
        {file ? (
          <span className="kin-zip-swap">Choose a different ZIP</span>
        ) : (
          <>
            <span className="kin-zip-icon" aria-hidden="true">
              <UploadIcon size={18} />
            </span>
            <span className="kin-zip-prompt">{over ? "Drop to add this ZIP" : "Drop a .zip here, or choose one"}</span>
            <span className="kin-zip-hint">A Bot exported from Kinbot, up to 20 MB</span>
          </>
        )}
      </FileButton>
      {rejected > 0 && (
        <p key={rejected} role="alert" className="kin-zip-reject">
          That isn’t a ZIP. Drop a .zip file exported from a Bot.
        </p>
      )}
    </div>
  );
}
