// "What <bot> knows" (delivery 8, frame "07 · Modal · Instructions and memory"): the editor Kinbot opens from the
// Instructions tab, made the frame's dialog. Three tabs (Instructions, Memory, Shared by all bots), the file in a list,
// a Read | Edit switch over its text, and a footer that says how it is kept. The Instructions tab keeps Kinbot's
// state (InstructionsTab owns the draft, revisions and conflicts); the two memory files are loaded and saved here the
// way the Memory tab does, with the same revision guard.
import { ScrollStrip } from "./ScrollStrip";
import { clsx } from "clsx";
import { ShieldCheckIcon, TriangleAlertIcon } from "../../icons";
import { useCallback, useEffect, useRef, useState, type ComponentProps, type ReactNode } from "react";
import {
  KNOWLEDGE_TABS,
  countFacts,
  factsLabel,
  fileName,
  tidyNote,
  wordsLabel,
  type KnowledgeTab,
} from "../../lib/kinbot/knowledge";
import { memoryApi, MemorySecretError, type MemoryFile, type MemoryFiles, type MemoryScope } from "../../lib/memory";
import { findTidyTask, tidyState } from "../../lib/memoryTidy";
import { toast, useApp } from "../../store";
import type { InstructionsEditor } from "../InstructionsEditor";
import { modelDisplayName } from "../ModelPicker";
import { RichMarkdown } from "../RichMarkdown";
import { Modal, Pill } from "../ui";
import { ModalFooter } from "./ModalFooter";
import { fmt, t } from "../../lib/i18n";

type Props = ComponentProps<typeof InstructionsEditor>;
type View = "read" | "edit";

const formatBytes = (bytes: number) => (bytes < 1024 ? `${bytes} B` : `${(bytes / 1024).toFixed(1)} KB`);

/** Read | Edit, over the file's text. The values are Kinbot's write/preview hooks (`data-view`). */
function ViewSwitch({ view, onView }: { view: View; onView: (view: View) => void }) {
  return (
    <div className="kin-seg" role="group" aria-label={t("knowledge.editorView")}>
      {(["read", "edit"] as const).map((value) => (
        <button
          key={value}
          type="button"
          className="kin-seg-item"
          aria-pressed={view === value}
          onClick={() => onView(value)}
        >
          {value === "read" ? t("words.read") : t("words.edit")}
        </button>
      ))}
    </div>
  );
}

function DiscardNotice({
  onKeep,
  onDiscard,
  busy = false,
}: {
  onKeep: () => void;
  onDiscard: () => void;
  busy?: boolean;
}) {
  return (
    <div
      role="alertdialog"
      aria-label={t("knowledge.discardAsk")}
      className="instructions-editor-confirm kin-know-notice"
    >
      <span>{t("knowledge.discardUnsaved")}</span>
      <div className="ml-auto flex shrink-0 gap-2">
        <Pill variant="soft" autoFocus onClick={onKeep}>
          {t("knowledge.keepEditing")}
        </Pill>
        <Pill variant="danger" disabled={busy} onClick={onDiscard}>
          {t("words.discard")}
        </Pill>
      </div>
    </div>
  );
}

function ConflictNotice({
  what,
  who,
  tail = "",
  saving,
  onOverwrite,
  onTheirs,
}: {
  what: string;
  who: string;
  /** What else may have changed it: " or in another tab". */
  tail?: string;
  saving: boolean;
  onOverwrite: () => void;
  onTheirs: () => void;
}) {
  return (
    <div role="alert" className="instructions-editor-conflict kin-know-notice">
      {t("knowledge.conflict", { what, who, tail })}
      <div className="mt-2 flex flex-wrap gap-2">
        <Pill variant="soft" disabled={saving} onClick={onOverwrite}>
          {t("knowledge.saveOver")}
        </Pill>
        <Pill variant="soft" onClick={onTheirs}>
          {t("knowledge.loadTheirs")}
        </Pill>
      </div>
    </div>
  );
}

/** One file: its row in the list, the editor over its text and the foot with how it is kept. */
function FilePane({
  active,
  path,
  note,
  unsaved,
  view,
  onView,
  text,
  onText,
  onSave,
  placeholder,
  label,
  empty,
  hint,
  alerts,
  foot,
}: {
  active: boolean;
  path: string;
  note: string;
  unsaved: boolean;
  view: View;
  onView: (view: View) => void;
  text: string;
  onText: (text: string) => void;
  onSave: () => void;
  placeholder: string;
  label: string;
  empty: string;
  hint?: ReactNode;
  alerts: ReactNode;
  foot: ReactNode;
}) {
  const field = useRef<HTMLTextAreaElement>(null);
  // Open with the cursor after the existing text, where an addition usually goes.
  useEffect(() => {
    const box = field.current;
    if (box && view === "edit") box.setSelectionRange(box.value.length, box.value.length);
  }, [view]);
  return (
    <div
      className="instructions-editor-shell kin-know-pane"
      role="tabpanel"
      hidden={!active}
      data-view={view === "edit" ? "write" : "preview"}
    >
      <div className="kin-know-body">
        <nav className="kin-know-files" aria-label={t("words.files")}>
          <button type="button" className="kin-know-file" aria-current="true" title={path}>
            <span className="kin-know-file-name">{fileName(path)}</span>
            <span className={clsx("kin-know-file-note", unsaved && "is-unsaved")}>
              {unsaved ? t("words.unsaved") : note}
            </span>
          </button>
        </nav>
        <section className="kin-know-editor" aria-label={label}>
          <div className="kin-know-eh">
            <span className="kin-know-path" title={path}>
              {path}
            </span>
            <ViewSwitch view={view} onView={onView} />
          </div>
          {view === "edit" ? (
            <textarea
              ref={field}
              aria-label={label}
              className="instructions-editor-textarea kin-know-textarea"
              value={text}
              autoFocus={active}
              spellCheck
              placeholder={placeholder}
              onChange={(event) => onText(event.target.value)}
              onKeyDown={(event) => {
                if ((event.metaKey || event.ctrlKey) && (event.key === "s" || event.key === "Enter")) {
                  event.preventDefault();
                  onSave();
                }
              }}
            />
          ) : (
            <div className="instructions-editor-preview-body kin-know-read memory-view md">
              {text.trim() ? <RichMarkdown>{text}</RichMarkdown> : <p className="text-[13px] text-muted">{empty}</p>}
            </div>
          )}
          {hint && <p className="instructions-editor-hint kin-know-hint">{hint}</p>}
        </section>
      </div>
      {alerts}
      <ModalFooter className="kin-know-foot">{foot}</ModalFooter>
    </div>
  );
}

/** A memory file of the bot (or the one every bot shares): read, edited and saved here. */
function MemoryPane({
  active,
  scope,
  file,
  botName,
  slug,
  note,
  onSaved,
  onDirty,
  onSaving,
  onClose,
  notice,
}: {
  active: boolean;
  scope: MemoryScope;
  file: MemoryFile;
  botName: string;
  slug: string;
  note: ReactNode;
  onSaved: () => void;
  onDirty: (dirty: boolean) => void;
  onSaving: (saving: boolean) => void;
  onClose: () => void;
  notice: ReactNode;
}) {
  const [draft, setDraft] = useState(file.text);
  const [base, setBase] = useState(file.revision);
  const [view, setView] = useState<View>("read");
  const [conflict, setConflict] = useState<{ revision: string; text: string } | null>(null);
  const [saving, setSaving] = useState(false);
  const [refused, setRefused] = useState("");
  const dirty = draft !== file.text || conflict !== null;
  useEffect(() => onDirty(dirty), [dirty, onDirty]);
  // A save in flight can't be discarded: the dialog waits for it, as it does for the instructions.
  useEffect(() => {
    onSaving(saving);
    return () => onSaving(false);
  }, [saving, onSaving]);

  const cancel = () => {
    setDraft(file.text);
    setBase(file.revision);
    setConflict(null);
    setRefused("");
    setView("read");
  };
  const save = async (revision = base) => {
    if (saving || (!dirty && !conflict)) return;
    setSaving(true);
    setRefused("");
    try {
      const result = await memoryApi.save({ slug, scope, text: draft, expectedRevision: revision });
      if (result.ok) {
        setConflict(null);
        setBase(result.revision);
        setView("read");
        toast(t("knowledge.saved"));
        onSaved();
        return;
      }
      setConflict({ revision: result.revision, text: result.text });
    } catch (cause) {
      if (cause instanceof MemorySecretError) setRefused(cause.message);
      else toast(cause instanceof Error ? cause.message : t("knowledge.saveFailed"));
    } finally {
      setSaving(false);
    }
  };
  const editing = view === "edit" || dirty;

  return (
    <FilePane
      active={active}
      path={file.path}
      note={factsLabel(countFacts(file.text))}
      unsaved={draft !== file.text}
      view={view}
      onView={setView}
      text={draft}
      onText={setDraft}
      onSave={() => void save()}
      placeholder={t("knowledge.shouldRemember", { name: botName })}
      label={scope === "bot" ? t("knowledge.editBot", { name: botName }) : t("knowledge.editShared")}
      empty={scope === "bot" ? t("knowledge.nothingBot", { name: botName }) : t("knowledge.nothingShared")}
      alerts={
        <>
          {refused && (
            <div role="alert" className="instructions-editor-conflict kin-know-notice">
              {refused}
            </div>
          )}
          {conflict && (
            <ConflictNotice
              what={t("words.thisFile")}
              who={botName}
              saving={saving}
              onOverwrite={() => void save(conflict.revision)}
              onTheirs={() => {
                setDraft(conflict.text);
                setBase(conflict.revision);
                setConflict(null);
              }}
            />
          )}
          {notice}
        </>
      }
      foot={
        <>
          <span className="kin-know-note">{note}</span>
          {editing ? (
            <>
              <Pill variant="soft" onClick={cancel}>
                {t("words.cancel")}
              </Pill>
              <Pill disabled={saving || (draft === file.text && !conflict)} onClick={() => void save()}>
                {saving ? t("words.saving") : t("words.save")}
              </Pill>
            </>
          ) : (
            <Pill variant="soft" onClick={onClose}>
              {t("words.close")}
            </Pill>
          )}
        </>
      }
    />
  );
}

export function KnowledgeDialog({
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
}: Props) {
  const [tab, setTab] = useState<KnowledgeTab>("instructions");
  const [view, setView] = useState<View>("edit");
  const [memory, setMemory] = useState<MemoryFiles | null>(null);
  const [memoryError, setMemoryError] = useState("");
  const [dirty, setDirty] = useState<Record<MemoryScope, boolean>>({ bot: false, shared: false });
  const [memorySaving, setMemorySaving] = useState<Record<MemoryScope, boolean>>({ bot: false, shared: false });
  const [confirmMemory, setConfirmMemory] = useState(false);
  const tasks = useApp((s) => s.tasks);
  const threads = useApp((s) => s.threads);
  const providers = useApp((s) => s.providers);

  const mounted = useRef(true);
  const loadMemory = useCallback(() => {
    memoryApi
      .get(bot.slug)
      .then((files) => {
        if (!mounted.current) return;
        setMemory(files);
        setMemoryError("");
      })
      .catch((cause: unknown) => {
        if (mounted.current) setMemoryError(cause instanceof Error ? cause.message : t("words.memoryFailed"));
      });
  }, [bot.slug]);
  useEffect(() => {
    mounted.current = true;
    loadMemory();
    return () => {
      mounted.current = false;
    };
  }, [loadMemory]);

  const setBotDirty = useCallback((value: boolean) => setDirty((prev) => ({ ...prev, bot: value })), []);
  const setSharedDirty = useCallback((value: boolean) => setDirty((prev) => ({ ...prev, shared: value })), []);
  const setBotSaving = useCallback((value: boolean) => setMemorySaving((prev) => ({ ...prev, bot: value })), []);
  const setSharedSaving = useCallback((value: boolean) => setMemorySaving((prev) => ({ ...prev, shared: value })), []);
  const memoryDirty = dirty.bot || dirty.shared;
  const savingMemory = memorySaving.bot || memorySaving.shared;
  // Memory drafts are asked about first; then Kinbot's own question about the instructions draft. Nothing closes
  // while a memory save is in flight.
  const requestClose = () => {
    if (savingMemory) return;
    if (memoryDirty) setConfirmMemory(true);
    else onRequestClose();
  };
  const memoryNotice = confirmMemory ? (
    <DiscardNotice
      busy={savingMemory}
      onKeep={() => setConfirmMemory(false)}
      onDiscard={() => {
        setConfirmMemory(false);
        onCancel();
      }}
    />
  ) : null;

  const routine = findTidyTask(bot, tasks);
  const tidyModel = routine
    ? (routine.threadId
        ? (threads[routine.threadId]?.modelSelection ?? routine.modelSelection)
        : routine.modelSelection) || null
    : null;
  const memoryNote = tidyNote(tidyState(routine), tidyModel ? modelDisplayName(tidyModel, providers) : "");
  const counts: Partial<Record<KnowledgeTab, number>> = memory
    ? { memory: countFacts(memory.bot.text), shared: countFacts(memory.shared.text) }
    : {};

  return (
    <Modal
      onClose={requestClose}
      title={t("knowledge.knows", { name: bot.name })}
      className="instructions-editor kin-know w-full sm:w-[820px]"
    >
      <p className="kin-modal-note">{t("knowledge.explain", { name: bot.name })}</p>
      <ScrollStrip className="kin-know-tabs" role="tablist" aria-label={t("knowledge.whatKnows")}>
        {KNOWLEDGE_TABS.map(({ id, label }) => (
          <button
            key={id}
            type="button"
            role="tab"
            aria-selected={tab === id}
            className="kin-know-tab"
            onClick={() => setTab(id)}
          >
            <span>{label}</span>
            {counts[id] !== undefined && <span className="kin-know-count">{counts[id]}</span>}
          </button>
        ))}
      </ScrollStrip>

      <FilePane
        active={tab === "instructions"}
        path={file.path}
        note={wordsLabel(file.text)}
        unsaved={draft !== file.text}
        view={view}
        onView={setView}
        text={draft}
        onText={onDraft}
        onSave={() => {
          if (!tooLong && !saving && !conflict) onSave();
        }}
        placeholder={t("knowledge.sayWhat")}
        label={t("knowledge.editInstructions")}
        empty={t("knowledge.noPreview")}
        hint={
          <>
            <ShieldCheckIcon size={12} aria-hidden="true" /> {t("knowledge.noSecrets")}
          </>
        }
        alerts={
          <>
            {error && (
              <p role="alert" className="instructions-editor-alert text-danger-text">
                {t("knowledge.refreshFailed", { error })}
              </p>
            )}
            {lengthError && (
              <p role="alert" className="instructions-editor-alert text-danger-text">
                {lengthError}
              </p>
            )}
            {overWarn && !tooLong && (
              <p className="instructions-editor-alert text-warn-text">
                <TriangleAlertIcon size={12} className="mr-1 inline-block align-[-2px]" aria-hidden="true" />
                {t("knowledge.tooLong")}
              </p>
            )}
            {conflict && (
              <ConflictNotice
                what={t("knowledge.theseInstructions")}
                who={bot.name}
                tail={t("wd.otherTab")}
                saving={saving}
                onOverwrite={onOverwrite}
                onTheirs={onUseTheirs}
              />
            )}
            {confirmDiscard && <DiscardNotice onKeep={onKeepEditing} onDiscard={onCancel} />}
            {memoryNotice}
          </>
        }
        foot={
          <>
            <span className="kin-know-note instructions-editor-meta">
              <span>{t("knowledge.chars", { count: fmt.number(draft.length), max: fmt.number(file.maxChars) })}</span>
              <span aria-hidden="true">·</span>
              <span className={overWarn ? "text-warn-text" : undefined}>
                {t("knowledge.total", { total: formatBytes(totalBytes), max: formatBytes(file.maxTotalBytes) })}
              </span>
            </span>
            <Pill variant="soft" className="instructions-editor-cancel" onClick={requestClose}>
              {t("words.cancel")}
            </Pill>
            <Pill
              className="instructions-editor-save"
              disabled={saving || tooLong || unchanged || Boolean(conflict)}
              onClick={onSave}
            >
              {saving ? t("words.saving") : t("words.save")}
            </Pill>
          </>
        }
      />

      {memory ? (
        <>
          <MemoryPane
            key={`bot:${memory.bot.revision}`}
            active={tab === "memory"}
            scope="bot"
            file={memory.bot}
            botName={bot.name}
            slug={bot.slug}
            note={memoryNote}
            onSaved={loadMemory}
            onDirty={setBotDirty}
            onSaving={setBotSaving}
            onClose={requestClose}
            notice={memoryNotice}
          />
          <MemoryPane
            key={`shared:${memory.shared.revision}`}
            active={tab === "shared"}
            scope="shared"
            file={memory.shared}
            botName={bot.name}
            slug={bot.slug}
            note={t("knowledge.everyReads")}
            onSaved={loadMemory}
            onDirty={setSharedDirty}
            onSaving={setSharedSaving}
            onClose={requestClose}
            notice={memoryNotice}
          />
        </>
      ) : (
        tab !== "instructions" && (
          <div className="kin-know-wait" role={memoryError ? "alert" : undefined}>
            {memoryError ? (
              <>
                <span>{t("words.memoryFailedError", { error: memoryError })}</span>
                <Pill variant="soft" onClick={loadMemory}>
                  {t("words.retry")}
                </Pill>
              </>
            ) : (
              <span className="kin-skeleton shimmer shimmer-bg h-24 w-full" aria-hidden="true" />
            )}
          </div>
        )
      )}
    </Modal>
  );
}
