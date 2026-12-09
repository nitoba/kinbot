// "New bot in 2 steps" (delivery 8, "07 · Modal · New bot"), what App opens for "new-bot" instead of Kinbot's
// single sheet (components/NewBotDialog.tsx, left untouched). Step 1 is the face and the name, step 2 the role, the
// model, the access level and optional instructions. Enter goes on (Next, then Create), Esc asks before throwing
// away what was typed, and focus lands on each step's first field. The form's data and rules are
// lib/kinbot/newBot.ts; making the bot and setting its access is lib/kinbot/newBotActions.ts.
import { useMemo, useRef, useState, type KeyboardEvent } from "react";
import { ArrowLeftIcon, ArrowRightIcon, FolderGit2Icon, SparklesIcon, UploadIcon, XIcon } from "../../icons";
import { clsx } from "clsx";
import { AvatarEditorDialog } from "../AvatarEditor";
import { BotImportPreview } from "../BotArchive";
import { Modal, Pill, Spinner } from "../ui";
import { openDialog, toast } from "../../store";
import { parseBotBundle } from "../../lib/botTemplates";
import { sharedObjects } from "../../lib/objectAvatars";
import { botTokens } from "../../lib/kinbot/botTokens";
import { applyBundle, chosenHost, instructionsTooLong, isDirty } from "../../lib/kinbot/newBot";
import { FullAccessConfirm } from "./AccessLevel";
import { FaceStep, Moods, PreviewCard } from "./NewBotFace";
import { RolePreview, RoleStep } from "./NewBotRole";
import { FileButton } from "./FileButton";
import { ModalFooter } from "./ModalFooter";
import { useNewBotForm } from "./useNewBotForm";

const primary =
  "flex h-9 items-center gap-1.5 rounded-lg bg-bot px-3.5 text-[13px] font-semibold text-on-bot hover:opacity-90 disabled:opacity-50 max-md:h-11";
const outline =
  "flex h-9 items-center rounded-lg border border-line px-3.5 text-[13px] hover:bg-hover disabled:opacity-50 max-md:h-11";

const closeDialog = () => openDialog(null);

/** Each step opens on its first field: the body is keyed by the step, so this runs when a step appears. */
const focusFirstField = (body: HTMLElement | null) => body?.querySelector<HTMLElement>("[data-first]")?.focus();

export function NewBot() {
  const form = useNewBotForm({
    onCreated: (_bot, problem) => {
      closeDialog();
      if (problem) toast(problem);
    },
  });
  const { bots, draft, set, name, nameProblem, nameInput, busy, error, created, locked, confirming, setConfirming } =
    form;
  const { typed, initial, setWhole, run, chooseAccess, confirmFull, hosts } = form;
  const [step, setStep] = useState<1 | 2>(1);
  const [discarding, setDiscarding] = useState(false);
  const [drawing, setDrawing] = useState(false);
  const sheet = useRef<HTMLDivElement>(null);
  const shared = useMemo(() => sharedObjects(Object.values(bots)), [bots]);

  const requestClose = () => {
    if (busy) return;
    if (!created && isDirty(typed, initial)) setDiscarding(true);
    else closeDialog();
  };

  const next = () => {
    if (form.validate()) setStep(2);
  };

  // A ZIP exported from another Kinbot opens the shared review dialog; a JSON template fills this form.
  const [zip, setZip] = useState<File | null>(null);
  const importFile = async (file: File | undefined) => {
    if (!file) return;
    if (/\.zip$/i.test(file.name)) return setZip(file);
    try {
      const filled = applyBundle(draft, parseBotBundle(await file.text()));
      setWhole(filled);
      toast(`Imported ${filled.name}`);
    } catch (cause) {
      toast(cause instanceof Error ? cause.message : "Couldn't import the bot file");
    }
  };

  // Enter goes on from any choice or text field; a button that does something (Back, the model, "+12") keeps its own Enter.
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== "Enter" || event.nativeEvent.isComposing || event.defaultPrevented) return;
    const target = event.target as HTMLElement;
    // Portals (the model sheet, the avatar editor, the confirmations) bubble through React but are not in the sheet.
    if (!event.currentTarget.contains(target)) return;
    if (target.closest("[data-action]")) return;
    if (target instanceof HTMLTextAreaElement && !event.metaKey && !event.ctrlKey) return;
    event.preventDefault();
    if (step === 1) next();
    else void run(draft);
  };

  const tooLong = instructionsTooLong(draft);
  return (
    <>
      <Modal
        onClose={requestClose}
        label={step === 1 ? "Make a new bot" : `What should ${name || "it"} do?`}
        className="kin-new-bot w-[720px] max-w-full"
        bare
      >
        <div ref={sheet} style={botTokens(draft.avatar.color)} onKeyDown={onKeyDown} className="flex min-h-0 flex-col">
          <div className="flex items-start gap-3 px-5 pt-4 pb-3.5">
            <div className="min-w-0 flex-1">
              <div className="text-[11.5px] font-semibold text-bot-text">Step {step} of 2</div>
              <h2 className="kin-modal-title">{step === 1 ? "Make a new bot" : `What should ${name || "it"} do?`}</h2>
              <p className="text-[13px] text-muted">
                {step === 1
                  ? "Pick a face. You can change everything later."
                  : "A role and a model are enough to start. Instructions are optional."}
              </p>
            </div>
            <button
              type="button"
              data-action
              aria-label="Close"
              onClick={requestClose}
              className="grid size-[30px] shrink-0 place-items-center rounded-lg text-muted hover:bg-hover hover:text-fg max-md:size-11"
            >
              <XIcon size={16} aria-hidden="true" />
            </button>
          </div>
          <div key={step} ref={focusFirstField} className="flex gap-6 overflow-y-auto px-5 pt-1.5 pb-5 max-md:flex-col">
            {step === 1 ? (
              <>
                <PreviewCard draft={draft}>
                  <Moods draft={draft} />
                </PreviewCard>
                <FaceStep
                  draft={draft}
                  setDraft={set}
                  error={nameProblem}
                  nameRef={nameInput}
                  onDraw={() => setDrawing(true)}
                  disabled={locked}
                />
              </>
            ) : (
              <>
                <RolePreview draft={draft} host={chosenHost(draft, hosts)} />
                <RoleStep draft={draft} setDraft={set} onAccess={chooseAccess} disabled={locked} hosts={hosts} />
              </>
            )}
          </div>
          {error && (
            <p role="alert" className="mx-5 mb-3 rounded-xl bg-danger/10 px-3 py-2 text-[12.5px] text-danger">
              {error}
            </p>
          )}
          <ModalFooter className="flex-wrap">
            {step === 1 ? (
              <>
                <button
                  type="button"
                  data-action
                  disabled={busy}
                  onClick={() => openDialog("adopt-project")}
                  className="flex min-h-8 items-center gap-1.5 rounded-lg text-[12.5px] text-muted hover:text-fg max-md:min-h-11"
                >
                  <FolderGit2Icon size={14} aria-hidden="true" /> Use an existing T3 project
                </button>
                <FileButton
                  inputLabel="Import a Bot file"
                  accept=".json,.kinbot.json,.zip"
                  onFiles={([file]) => void importFile(file)}
                  className="flex min-h-8 cursor-pointer items-center gap-1.5 text-[12.5px] text-muted hover:text-fg max-md:min-h-11"
                >
                  <UploadIcon size={14} aria-hidden="true" /> Import a bot file
                </FileButton>
              </>
            ) : (
              <button type="button" data-action disabled={locked} onClick={() => setStep(1)} className={outline}>
                <ArrowLeftIcon size={14} aria-hidden="true" className="mr-1.5" />
                Back
              </button>
            )}
            <span className="flex-1" />
            <div role="img" aria-label={`Step ${step} of 2`} className="flex items-center gap-1.5 px-2">
              <span className={clsx("h-1.5 rounded-full", step === 1 ? "w-[18px] bg-bot" : "w-1.5 bg-fill-2")} />
              <span className={clsx("h-1.5 rounded-full", step === 2 ? "w-[18px] bg-bot" : "w-1.5 bg-fill-2")} />
            </div>
            {step === 1 ? (
              <>
                <button type="button" data-action disabled={busy} onClick={requestClose} className={outline}>
                  Cancel
                </button>
                <button type="button" data-action onClick={next} className={primary}>
                  Next
                  <ArrowRightIcon size={14} aria-hidden="true" />
                </button>
              </>
            ) : (
              <button
                type="button"
                data-action
                disabled={busy || tooLong || (!draft.model && !created)}
                onClick={() => void run(draft)}
                className={primary}
              >
                {busy ? <Spinner /> : <SparklesIcon size={14} aria-hidden="true" />}
                {created ? "Set access" : `Create ${name}`}
                <kbd className="rounded bg-black/15 px-1.5 py-0.5 font-sans text-[10.5px]" aria-hidden="true">
                  ↵
                </kbd>
              </button>
            )}
          </ModalFooter>
        </div>
      </Modal>
      {zip && <BotImportPreview initialFile={zip} onClose={() => setZip(null)} onComplete={closeDialog} />}
      {drawing && (
        <AvatarEditorDialog
          initial={draft.avatar}
          shared={shared}
          onSave={async (avatar) => set({ avatar })}
          onClose={() => setDrawing(false)}
        />
      )}
      {confirming && (
        <FullAccessConfirm
          bot={{ name: name || "this bot", shape: draft.avatar.shape, color: draft.avatar.color }}
          onClose={() => setConfirming(null)}
          onConfirm={confirmFull}
        />
      )}
      {discarding && (
        <Modal
          onClose={() => setDiscarding(false)}
          title={`Discard ${name || "this bot"}?`}
          className="w-[400px] max-w-full"
        >
          <p className="p-4 text-[13.5px] text-muted">Nothing is made yet. What you picked and typed here is lost.</p>
          <ModalFooter>
            <Pill variant="soft" autoFocus onClick={() => setDiscarding(false)}>
              Keep editing
            </Pill>
            <Pill variant="danger" onClick={closeDialog}>
              Discard
            </Pill>
          </ModalFooter>
        </Modal>
      )}
    </>
  );
}
