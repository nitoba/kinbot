// fork: "New bot in 2 steps" (delivery 8, "07 · Modal · New bot"), what App opens for "new-bot" instead of Threebot's
// single sheet (components/NewBotDialog.tsx, left untouched). Step 1 is the face and the name, step 2 the role, the
// model, the access level and optional instructions. Enter goes on (Next, then Create), Esc asks before throwing
// away what was typed, and focus lands on each step's first field. The form's data and rules are
// lib/fork/newBot.ts; making the bot and setting its access is lib/fork/newBotActions.ts.
import { useMemo, useRef, useState, type KeyboardEvent } from "react";
import { FolderGit2, Upload, X } from "lucide-react";
import { clsx } from "clsx";
import { effectiveAccessLevel, globalRuntimeMode, type AccessLevel } from "../../../../shared/access-level.mts";
import { AvatarEditorDialog } from "../AvatarEditor";
import { BotImportPreview } from "../BotArchive";
import { Modal, Pill, Spinner } from "../ui";
import { defaultModel, openDialog, toast, useApp } from "../../store";
import { parseBotBundle } from "../../lib/botTemplates";
import { sharedObjects } from "../../lib/objectAvatars";
import { uuid } from "../../lib/t3";
import { botTokens } from "../../lib/fork/botTokens";
import { needsConfirmation } from "../../lib/fork/accessActions";
import { needsFullAccessConfirm } from "../../lib/fork/access";
import {
  applyBundle,
  initialDraft,
  instructionsTooLong,
  isDirty,
  nameError,
  type NewBotDraft,
} from "../../lib/fork/newBot";
import { createNewBot, giveAccess } from "../../lib/fork/newBotActions";
import { useProviders } from "../../lib/fork/providers";
import { runs } from "../../lib/fork/providersModel";
import type { Bot } from "../../lib/types";
import { FullAccessConfirm } from "./AccessLevel";
import { FaceStep, Moods, PreviewCard } from "./NewBotFace";
import { RolePreview, RoleStep } from "./NewBotRole";
import { FileButton } from "./FileButton";

const primary =
  "flex h-9 items-center gap-1.5 rounded-lg bg-bot px-3.5 text-[13px] font-semibold text-on-bot hover:opacity-90 disabled:opacity-50 max-md:h-11";
const outline =
  "flex h-9 items-center rounded-lg border border-line px-3.5 text-[13px] hover:bg-hover disabled:opacity-50 max-md:h-11";

const closeDialog = () => openDialog(null);

/** Each step opens on its first field: the body is keyed by the step, so this runs when a step appears. */
const focusFirstField = (body: HTMLElement | null) => body?.querySelector<HTMLElement>("[data-first]")?.focus();

export function NewBot() {
  const bots = useApp((state) => state.bots);
  const settings = useApp((state) => state.settings);
  const first = Object.keys(bots).length === 0;
  const [initial] = useState(() => initialDraft(defaultModel()));
  const [typed, setWhole] = useState<NewBotDraft>(initial);
  // One key per form: every try sends it, so the gateway makes one bot for this form however often it's retried.
  const [requestId] = useState(uuid);
  const [step, setStep] = useState<1 | 2>(1);
  const [attempted, setAttempted] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  // The bot once it exists: a retry after a failed access level must not make a second one.
  const [created, setCreated] = useState<Bot | null>(null);
  const [confirming, setConfirming] = useState<{ create: boolean } | null>(null);
  const [discarding, setDiscarding] = useState(false);
  const [drawing, setDrawing] = useState(false);
  const sheet = useRef<HTMLDivElement>(null);
  const nameInput = useRef<HTMLInputElement>(null);
  const shared = useMemo(() => sharedObjects(Object.values(bots)), [bots]);
  const globalLevel = effectiveAccessLevel(null, globalRuntimeMode(settings));
  const set = (patch: Partial<NewBotDraft>) => setWhole((current) => ({ ...current, ...patch }));
  // fork: with no provider able to run a bot the model starts empty; once one is signed in it fills in. The form can also
  // open before the gateway has said who can run, with the usual model: when the list arrives and that provider is signed
  // out, the model the person never touched is the default again. None of it is a change the person made (closing the form
  // doesn't ask about it), so it is read here and never written into what they typed.
  useApp((state) => state.providers);
  const states = useProviders((state) => state.list);
  const stale = !!typed.model && typed.model === initial.model && !runs(states, typed.model.instanceId);
  const draft = typed.model && !stale ? typed : { ...typed, model: defaultModel() };
  const name = draft.name.trim();
  const nameProblem = created ? "" : nameError(draft.name, bots, attempted);
  const locked = busy || !!created;

  const requestClose = () => {
    if (busy) return;
    if (!created && isDirty(typed, initial)) setDiscarding(true);
    else closeDialog();
  };

  const next = () => {
    setAttempted(true);
    if (nameError(draft.name, bots, true)) return nameInput.current?.focus();
    setStep(2);
  };

  const run = async (current: NewBotDraft) => {
    if (busy) return;
    if (!current.model && !created) {
      setError("Sign in to a provider first, so this bot has a model to think with.");
      return;
    }
    if (instructionsTooLong(current)) {
      setError("The instructions are too long. Shorten them and create again.");
      return;
    }
    setBusy(true);
    setError("");
    let problem = "";
    let bot = created;
    try {
      if (!bot) {
        const made = await createNewBot(current, first, requestId);
        bot = made.bot;
        setCreated(bot);
        problem = made.problem ?? "";
      }
      await giveAccess(bot, current);
      closeDialog();
      // The bot is there and its level is set; what T3 didn't do is said once the dialog is gone.
      if (problem) toast(problem);
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : "";
      // The gateway wants the Full access question answered (the page didn't know the bot wasn't there).
      if (bot && needsConfirmation(cause)) setConfirming({ create: true });
      else if (bot)
        setError(
          `${current.name.trim()} is made, but its access isn't set: ${message || "the gateway didn't answer"}. Try again to set it.`,
        );
      else setError(message || "Couldn't create the bot");
      setBusy(false);
    }
  };

  const chooseAccess = (level: AccessLevel) => {
    if (
      level === "full-access" &&
      !draft.fullAccessConfirmed &&
      needsFullAccessConfirm(globalLevel, level, globalLevel)
    ) {
      setConfirming({ create: false });
      return;
    }
    set({ access: level, fullAccessConfirmed: level === "full-access" && draft.fullAccessConfirmed });
  };
  const confirmFull = () => {
    const wasCreating = confirming?.create;
    setConfirming(null);
    const confirmed = { ...draft, access: "full-access" as const, fullAccessConfirmed: true };
    setWhole(confirmed);
    if (wasCreating) void run(confirmed);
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
        className="kin-new-bot w-[720px] max-w-full [&_.bot-mobile-only-header]:hidden"
      >
        <div ref={sheet} style={botTokens(draft.avatar.color)} onKeyDown={onKeyDown} className="flex min-h-0 flex-col">
          <div className="flex items-start gap-3 px-5 pt-4 pb-3.5">
            <div className="min-w-0 flex-1">
              <div className="text-[11.5px] font-semibold text-bot-text">Step {step} of 2</div>
              <h2 className="text-[19px] font-semibold">
                {step === 1 ? "Make a new bot" : `What should ${name || "it"} do?`}
              </h2>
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
              <X size={16} aria-hidden="true" />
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
                <RolePreview draft={draft} />
                <RoleStep draft={draft} setDraft={set} onAccess={chooseAccess} disabled={locked} />
              </>
            )}
          </div>
          {error && (
            <p role="alert" className="mx-5 mb-3 rounded-xl bg-danger/10 px-3 py-2 text-[12.5px] text-danger">
              {error}
            </p>
          )}
          <div className="flex flex-wrap items-center gap-2 border-t border-line bg-fill-1 px-5 py-3.5">
            {step === 1 ? (
              <>
                <button
                  type="button"
                  data-action
                  disabled={busy}
                  onClick={() => openDialog("adopt-project")}
                  className="flex min-h-8 items-center gap-1.5 rounded-lg text-[12.5px] text-muted hover:text-fg max-md:min-h-11"
                >
                  <FolderGit2 size={14} aria-hidden="true" /> Use an existing T3 project
                </button>
                <FileButton
                  inputLabel="Import a Bot file"
                  accept=".json,.threebot.json,.zip"
                  onFiles={([file]) => void importFile(file)}
                  className="flex min-h-8 cursor-pointer items-center gap-1.5 text-[12.5px] text-muted hover:text-fg max-md:min-h-11"
                >
                  <Upload size={14} aria-hidden="true" /> Import a bot file
                </FileButton>
              </>
            ) : (
              <button type="button" data-action disabled={locked} onClick={() => setStep(1)} className={outline}>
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
                {busy && <Spinner />}
                {created ? "Set access" : `Create ${name}`}
                <kbd className="rounded bg-black/15 px-1.5 py-0.5 font-sans text-[10.5px]" aria-hidden="true">
                  ↵
                </kbd>
              </button>
            )}
          </div>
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
          <div className="flex justify-end gap-2 border-t border-line p-3">
            <Pill variant="soft" autoFocus onClick={() => setDiscarding(false)}>
              Keep editing
            </Pill>
            <Pill variant="danger" onClick={closeDialog}>
              Discard
            </Pill>
          </div>
        </Modal>
      )}
    </>
  );
}
