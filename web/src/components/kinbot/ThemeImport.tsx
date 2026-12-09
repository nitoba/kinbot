// "Import a theme" (issue #118, board "14 · Themes · Import and export"): drop, choose or paste a T3 Code or Kinbot theme
// file. A file is read at once and shown before anything is saved: what it brings, what was fixed so it reads, and what of
// its CSS was removed. Errors say what is wrong in plain words and offer another file. A theme with the id of one of yours
// asks: Replace, or Keep both. The file never runs code: it is read as text through the shared validator.
import {
  ClipboardIcon,
  CodeIcon,
  FileTextIcon,
  FolderOpenIcon,
  PaletteIcon,
  ShieldCheckIcon,
  TriangleAlertIcon,
  UploadIcon,
  WandSparklesIcon,
} from "../../icons";
import { useEffect, useRef, useState, type DragEvent } from "react";
import {
  MAX_FILE_BYTES,
  resolveFace,
  themeIdFromName,
  uniqueId,
  type ImportReport,
  type KinbotTheme,
  type ThemeError,
} from "../../../../shared/theme.mts";
import { readThemeFile, readThemeText } from "../../lib/kinbot/themeFiles";
import { reducedMotion } from "../../lib/kinbot/faceMotion";
import { saveTheme, useThemes } from "../../lib/kinbot/themeStore";
import { Modal, Pill } from "../ui";
import { ThemeThumb } from "./ThemeParts";

type Step =
  | { kind: "empty" }
  | { kind: "paste" }
  | { kind: "reading"; name: string }
  | { kind: "ready"; theme: KinbotTheme; report: ImportReport; source: "t3" | "kinbot" }
  | { kind: "error"; error: ThemeError }
  | { kind: "conflict"; theme: KinbotTheme; report: ImportReport; source: "t3" | "kinbot" };

/** Reading shows for at least this long, so the zone is seen filling and the file is seen to be looked at. */
const READ_MS = 420;
const kb = (bytes: number) => `${Math.ceil(bytes / 1024)} KB`;

function summary(report: ImportReport) {
  const faces = report.faces.length === 2 ? "dark and light" : (report.faces[0] ?? "dark");
  const lines: { icon: React.ReactNode; text: string; tone?: "warn" }[] = [
    { icon: <PaletteIcon size={13} />, text: `${report.mapped + report.kept} colours, ${faces}` },
  ];
  if (report.fixed.length)
    lines.push({
      icon: <WandSparklesIcon size={13} />,
      text: `${report.fixed.length} made readable: ${report.fixed.join(", ")}`,
      tone: "warn",
    });
  if (report.cssKept || report.cssRemoved.length)
    lines.push({
      icon: <CodeIcon size={13} />,
      text: `${report.cssKept ? "CSS kept" : "CSS not kept"}${report.cssRemoved.length ? `, with ${report.cssRemoved.length} ${report.cssRemoved.length === 1 ? "part" : "parts"} removed (${report.cssRemoved.join(", ")})` : ""}`,
    });
  lines.push({ icon: <ShieldCheckIcon size={13} />, text: "Nothing that loads from the internet" });
  return lines;
}

export function ThemeImport({ onClose, onAdded }: { onClose: () => void; onAdded: (theme: KinbotTheme) => void }) {
  const items = useThemes((s) => s.items);
  const [step, setStep] = useState<Step>({ kind: "empty" });
  const [dragging, setDragging] = useState<string | null>(null);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);
  const depth = useRef(0);
  const input = useRef<HTMLInputElement>(null);
  const alive = useRef(true);
  useEffect(() => () => void (alive.current = false), []);

  async function load(
    name: string,
    read: () => Promise<ReturnType<typeof readThemeText>> | ReturnType<typeof readThemeText>,
  ) {
    setStep({ kind: "reading", name });
    const [outcome] = await Promise.all([
      Promise.resolve(read()),
      new Promise((r) => setTimeout(r, reducedMotion() ? 0 : READ_MS)),
    ]);
    if (!alive.current) return;
    if (!outcome.ok) return setStep({ kind: "error", error: outcome.error });
    const clash = items.some((t) => t.theme.id === outcome.theme.id);
    setStep({
      kind: clash ? "conflict" : "ready",
      theme: outcome.theme,
      report: outcome.report,
      source: outcome.source,
    });
  }

  const onFile = (file: File | undefined) => file && void load(file.name, () => readThemeFile(file));

  const drag = {
    onDragEnter: (event: DragEvent) => {
      event.preventDefault();
      depth.current += 1;
      const first = event.dataTransfer?.items?.[0];
      setDragging(event.dataTransfer?.files?.[0]?.name ?? (first?.kind === "file" ? "A theme file" : null));
    },
    onDragOver: (event: DragEvent) => event.preventDefault(),
    onDragLeave: () => {
      depth.current = Math.max(0, depth.current - 1);
      if (!depth.current) setDragging(null);
    },
    onDrop: (event: DragEvent) => {
      event.preventDefault();
      depth.current = 0;
      setDragging(null);
      onFile(event.dataTransfer?.files?.[0]);
    },
  };

  async function add(theme: KinbotTheme) {
    setBusy(true);
    setFailed(null);
    try {
      await saveTheme(theme);
      onAdded(theme);
    } catch (error) {
      setFailed((error as Error).message || "Couldn't save the theme. Try again.");
      setBusy(false);
    }
  }

  const another = (
    <button type="button" className="kin-gbtn" onClick={() => input.current?.click()}>
      <FolderOpenIcon size={14} aria-hidden="true" /> {step.kind === "error" ? "Choose another file" : "Choose file"}
    </button>
  );
  const zoneState = dragging ? "drag" : step.kind === "reading" ? "reading" : "empty";

  return (
    <Modal onClose={onClose} title="Import a theme" className="w-[min(560px,96vw)]">
      <input
        ref={input}
        type="file"
        accept=".json,application/json"
        hidden
        data-testid="theme-file"
        onChange={(event) => {
          onFile(event.target.files?.[0]);
          event.target.value = "";
        }}
      />
      <div className="kin-import" {...drag}>
        {(step.kind === "empty" || step.kind === "reading") && (
          <>
            <div className="kin-drop" data-state={zoneState} aria-live="polite">
              {zoneState === "reading" && <i className="kin-drop-fill" aria-hidden="true" />}
              <span className="kin-drop-icon" aria-hidden="true">
                {zoneState === "drag" ? (
                  <UploadIcon size={18} />
                ) : zoneState === "reading" ? (
                  <FileTextIcon size={18} />
                ) : (
                  <UploadIcon size={18} />
                )}
              </span>
              <b>
                {zoneState === "drag"
                  ? "Drop to read it"
                  : step.kind === "reading"
                    ? `Reading ${step.name}…`
                    : "Drop a theme file here"}
              </b>
              <span>
                {zoneState === "drag"
                  ? (dragging ?? "")
                  : step.kind === "reading"
                    ? "Checking colours and contrast"
                    : `.json from T3 Code or Kinbot, up to ${kb(MAX_FILE_BYTES)}`}
              </span>
            </div>
            <div className="kin-import-actions">
              {another}
              <button type="button" className="kin-gbtn" onClick={() => setStep({ kind: "paste" })}>
                <ClipboardIcon size={14} aria-hidden="true" /> Paste JSON
              </button>
              <span className="flex-1" />
              <button type="button" className="kin-gbtn" onClick={onClose}>
                Cancel
              </button>
            </div>
          </>
        )}

        {step.kind === "paste" && (
          <>
            <textarea
              className="kin-paste"
              aria-label="Theme JSON"
              placeholder='{ "name": "My theme", "canvas": "#101214", "accent": "#2bd5a0" }'
              spellCheck={false}
              value={text}
              autoFocus
              onChange={(event) => setText(event.target.value)}
            />
            <div className="kin-import-actions">
              <button type="button" className="kin-gbtn" onClick={() => setStep({ kind: "empty" })}>
                Back
              </button>
              <span className="flex-1" />
              <Pill
                disabled={!text.trim()}
                onClick={() => void load("pasted text", () => readThemeText(text, "Pasted theme"))}
              >
                Read it
              </Pill>
            </div>
          </>
        )}

        {step.kind === "error" && (
          <>
            <div className="kin-import-errors">
              <div className="kin-err" role="alert">
                <TriangleAlertIcon size={15} aria-hidden="true" />
                <span>
                  <b>{step.error.title}</b>
                  <span>{step.error.detail}</span>
                </span>
              </div>
            </div>
            <div className="kin-import-actions">
              {another}
              <button type="button" className="kin-gbtn" onClick={() => setStep({ kind: "paste" })}>
                <ClipboardIcon size={14} aria-hidden="true" /> Paste JSON
              </button>
              <span className="flex-1" />
              <button type="button" className="kin-gbtn" onClick={onClose}>
                Cancel
              </button>
            </div>
          </>
        )}

        {step.kind === "ready" && <Ready step={step} busy={busy} failed={failed} onCancel={onClose} onAdd={add} />}

        {step.kind === "conflict" && (
          <>
            <p className="kin-conflict">
              You already have “{step.theme.name}”. Replace it, or keep both as “
              {uniqueNameFor(
                step.theme,
                items.map((t) => t.theme),
              )}
              ”?
            </p>
            {failed && (
              <p role="alert" className="kin-conflict text-danger-text">
                {failed}
              </p>
            )}
            <div className="kin-import-actions">
              <button type="button" className="kin-gbtn" onClick={onClose}>
                Cancel
              </button>
              <span className="flex-1" />
              <button
                type="button"
                className="kin-gbtn"
                disabled={busy}
                onClick={() => {
                  const copy = keepBoth(
                    step.theme,
                    items.map((t) => t.theme),
                  );
                  void add(copy);
                }}
              >
                Keep both
              </button>
              <button
                type="button"
                className="kin-gbtn"
                data-danger
                disabled={busy}
                onClick={() => void add(step.theme)}
              >
                Replace
              </button>
            </div>
          </>
        )}
      </div>
    </Modal>
  );
}

function uniqueNameFor(theme: KinbotTheme, existing: readonly KinbotTheme[]): string {
  const names = new Set(existing.map((t) => t.name));
  let name = `${theme.name.slice(0, 44)} 2`;
  for (let n = 3; names.has(name); n += 1) name = `${theme.name.slice(0, 44)} ${n}`;
  return name;
}

function keepBoth(theme: KinbotTheme, existing: readonly KinbotTheme[]): KinbotTheme {
  const name = uniqueNameFor(theme, existing);
  const id = uniqueId(themeIdFromName(name), (candidate) => existing.some((t) => t.id === candidate));
  return { ...theme, name, id };
}

function Ready({
  step,
  busy,
  failed,
  onCancel,
  onAdd,
}: {
  step: Extract<Step, { kind: "ready" }>;
  busy: boolean;
  failed: string | null;
  onCancel: () => void;
  onAdd: (theme: KinbotTheme) => Promise<void>;
}) {
  const { theme, report, source } = step;
  const mode = theme.appearance;
  const [open, setOpen] = useState(false);
  const lines = summary(report);
  return (
    <>
      <div className="kin-ready">
        <ThemeThumb roles={resolveFace(theme, mode)} assemble className="kin-ready-thumb" />
        <ul className="kin-ready-lines">
          {lines.map((line, index) => (
            <li key={line.text} data-tone={line.tone} style={{ ["--i" as string]: index }}>
              {line.icon}
              <span>{line.text}</span>
            </li>
          ))}
        </ul>
        <div className="kin-ready-name">
          <b>{theme.name}</b>
          <span>From {source === "t3" ? "T3 Code" : "Kinbot"} · v1</span>
        </div>
      </div>
      {open && (
        <details className="kin-disclosure kin-changes" open>
          <summary>What changed</summary>
          <ul>
            {report.fixed.length > 0 && <li>Moved to read at 4.5:1: {report.fixed.join(", ")}.</li>}
            {report.kept > 0 && (
              <li>
                {report.kept} T3-only {report.kept === 1 ? "colour" : "colours"} kept for the export.
              </li>
            )}
            {report.dropped.length > 0 && (
              <li>
                Left out (not colours Kinbot knows): {report.dropped.slice(0, 8).join(", ")}
                {report.dropped.length > 8 ? "…" : ""}.
              </li>
            )}
            {report.unreadable.length > 0 && (
              <li>
                Colours written in a way Kinbot can't check were left out: {report.unreadable.slice(0, 8).join(", ")}.
              </li>
            )}
            {report.cssRemoved.length > 0 && <li>Removed from the CSS: {report.cssRemoved.join(", ")}.</li>}
            {!report.fixed.length &&
              !report.dropped.length &&
              !report.unreadable.length &&
              !report.cssRemoved.length && <li>Nothing was changed.</li>}
          </ul>
        </details>
      )}
      {failed && (
        <p role="alert" className="kin-conflict text-danger-text">
          {failed}
        </p>
      )}
      <div className="kin-import-actions">
        <button type="button" className="kin-gbtn" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
          See the changes
        </button>
        <span className="flex-1" />
        <button type="button" className="kin-gbtn" onClick={onCancel}>
          Cancel
        </button>
        <Pill loading={busy} onClick={() => void onAdd(theme)}>
          Add theme
        </Pill>
      </div>
    </>
  );
}
