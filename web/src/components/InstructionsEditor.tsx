import { useEffect, useRef, useState } from "react";
import { ShieldCheckIcon, TriangleAlertIcon } from "../icons";
import { Modal, Pill } from "./ui";
import { RichMarkdown } from "./RichMarkdown";
import type { Bot } from "../lib/types";
import type { InstructionFile } from "../lib/instructions";
import { t } from "../lib/i18n";

type View = "write" | "preview";

/**
 * The focused editor for a Bot's standing instructions. It lives outside the narrow Details panel
 * on desktop and takes the whole sheet on a phone, so a long document is not edited through a
 * 280px keyhole. The tab owns loading, revisions and conflicts; this component only collects the
 * draft and makes the save/discard decisions visible.
 */
export function InstructionsEditor({
  bot,
  file,
  draft,
  onDraft,
  totalBytes,
  tooLong,
  overWarn,
  lengthError,
  unchanged,
  saving,
  conflict,
  error,
  confirmDiscard,
  onSave,
  onOverwrite,
  onUseTheirs,
  onRequestClose,
  onCancel,
  onKeepEditing,
}: {
  bot: Bot;
  file: InstructionFile;
  draft: string;
  onDraft: (text: string) => void;
  totalBytes: number;
  tooLong: boolean;
  overWarn: boolean;
  lengthError: string;
  unchanged: boolean;
  saving: boolean;
  conflict: { revision: string; text: string } | null;
  error: string;
  confirmDiscard: boolean;
  onSave: () => void;
  onOverwrite: () => void;
  onUseTheirs: () => void;
  onRequestClose: () => void;
  onCancel: () => void;
  onKeepEditing: () => void;
}) {
  const [view, setView] = useState<View>("write");
  const editor = useRef<HTMLTextAreaElement>(null);
  // Open with the cursor after the existing text, where an addition usually goes.
  useEffect(() => {
    const field = editor.current;
    if (field) field.setSelectionRange(field.value.length, field.value.length);
  }, []);

  return (
    <Modal
      onClose={onRequestClose}
      title={
        <span className="flex min-w-0 items-baseline gap-1.5">
          <span className="truncate">{t("instructionsEd.editing")}</span>
          <span className="truncate text-[12px] font-normal text-muted">· {bot.name}</span>
        </span>
      }
      className="instructions-editor"
    >
      <div className="instructions-editor-shell" data-view={view}>
        <div className="instructions-editor-toolbar">
          <span className="instructions-editor-toolbar-title">{file.path}</span>
          <div className="instructions-editor-view" role="group" aria-label={t("words.editorView")}>
            <button
              type="button"
              aria-pressed={view === "write"}
              onClick={() => {
                setView("write");
                editor.current?.focus();
              }}
            >
              {t("words.write")}
            </button>
            <button type="button" aria-pressed={view === "preview"} onClick={() => setView("preview")}>
              {t("words.preview")}
            </button>
          </div>
          <span className="instructions-editor-shortcut">{t("instructionsEd.saveKeys")}</span>
        </div>

        <div className="instructions-editor-grid">
          <section
            className="instructions-editor-pane instructions-editor-write"
            aria-label={t("instructionsEd.markdownEditor")}
          >
            <div className="instructions-editor-pane-head">
              <span>{t("instructionsEd.markdown")}</span>
              <span>
                {draft.length.toLocaleString()} / {file.maxChars.toLocaleString()}
              </span>
            </div>
            <textarea
              ref={editor}
              aria-label={t("knowledge.editInstructions")}
              aria-describedby="instructions-editor-hint"
              className="instructions-editor-textarea"
              value={draft}
              autoFocus
              spellCheck
              placeholder={t("knowledge.sayWhat")}
              onChange={(event) => onDraft(event.target.value)}
              onKeyDown={(event) => {
                if ((event.metaKey || event.ctrlKey) && (event.key === "s" || event.key === "Enter")) {
                  event.preventDefault();
                  if (!tooLong && !saving && !conflict) onSave();
                }
              }}
            />
          </section>

          <section className="instructions-editor-pane instructions-editor-preview" aria-label={t("words.preview")}>
            <div className="instructions-editor-pane-head">
              <span>{t("words.preview")}</span>
              <span>{t("instructionsEd.howReads", { name: bot.name })}</span>
            </div>
            <div className="instructions-editor-preview-body memory-view md">
              {draft.trim() ? (
                <RichMarkdown>{draft}</RichMarkdown>
              ) : (
                <p className="text-[13px] text-muted">{t("knowledge.noPreview")}</p>
              )}
            </div>
          </section>
        </div>

        <p id="instructions-editor-hint" className="instructions-editor-hint">
          <ShieldCheckIcon size={12} aria-hidden="true" /> {t("knowledge.noSecrets")}
        </p>

        {error && (
          <p role="alert" className="instructions-editor-alert text-danger">
            {t("knowledge.refreshFailed", { error })}
          </p>
        )}
        {lengthError && (
          <p role="alert" className="instructions-editor-alert text-danger">
            {lengthError}
          </p>
        )}
        {overWarn && !tooLong && (
          <p className="instructions-editor-alert text-attention">
            <TriangleAlertIcon size={12} className="mr-1 inline-block align-[-2px]" aria-hidden="true" />
            {t("knowledge.tooLong")}
          </p>
        )}

        {conflict && (
          <div role="alert" className="instructions-editor-conflict">
            {t("instructionsEd.changed", { name: bot.name })}
            <div className="mt-2 flex flex-wrap gap-2">
              <Pill variant="soft" className="h-9 px-3 text-[12.5px]" disabled={saving} onClick={onOverwrite}>
                {t("knowledge.saveOver")}
              </Pill>
              <Pill variant="soft" className="h-9 px-3 text-[12.5px]" onClick={onUseTheirs}>
                {t("knowledge.loadTheirs")}
              </Pill>
            </div>
          </div>
        )}

        {confirmDiscard && (
          <div role="alertdialog" aria-label={t("knowledge.discardAsk")} className="instructions-editor-confirm">
            <span>{t("knowledge.discardUnsaved")}</span>
            <div className="ml-auto flex shrink-0 gap-2">
              <Pill variant="soft" className="h-9 px-3 text-[12.5px]" autoFocus onClick={onKeepEditing}>
                {t("knowledge.keepEditing")}
              </Pill>
              <Pill variant="danger" className="h-9 px-3 text-[12.5px]" onClick={onCancel}>
                {t("words.discard")}
              </Pill>
            </div>
          </div>
        )}

        <div className="instructions-editor-footer">
          <div className="instructions-editor-meta">
            <span>
              {t("knowledge.chars", { count: draft.length.toLocaleString(), max: file.maxChars.toLocaleString() })}
            </span>
            <span aria-hidden="true">·</span>
            <span className={overWarn ? "text-attention" : undefined}>
              {t("knowledge.total", { total: formatBytes(totalBytes), max: formatBytes(file.maxTotalBytes) })}
            </span>
          </div>
          <div className="instructions-editor-actions">
            <Pill variant="soft" className="instructions-editor-cancel" onClick={onRequestClose}>
              {t("words.cancel")}
            </Pill>
            <Pill
              className="instructions-editor-save"
              disabled={saving || tooLong || unchanged || Boolean(conflict)}
              onClick={onSave}
            >
              {saving ? t("words.saving") : t("words.save")}
            </Pill>
          </div>
        </div>
      </div>
    </Modal>
  );
}

const formatBytes = (bytes: number) => (bytes < 1024 ? `${bytes} B` : `${(bytes / 1024).toFixed(1)} KB`);
