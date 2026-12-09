// "Make a bot from a project" (delivery 8, frame "07 · Modal · Adopt project"), what App opens for "adopt-project"
// instead of Kinbot's pick-then-form dialog (components/AdoptProjectDialog.tsx, left untouched). Step 1 is the frame:
// the machine's T3 projects (their threads counted), what the bot's main conversation is, and "Next: give it a face".
// Step 2 is the same face and name step New bot has. The gateway call (`adoptProject`) and the rule that the first
// bot is the main one are Kinbot's.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ArrowRightIcon, FolderGit2Icon, FolderIcon, FolderLockIcon, SparklesIcon } from "../../icons";
import { AvatarEditorDialog } from "../AvatarEditor";
import { Modal, Pill, Spinner } from "../ui";
import { adoptProject, openDialog, toast, updateBot, useApp } from "../../store";
import { api } from "../../lib/api";
import {
  choiceThreadId,
  GONE_THREAD,
  defaultChoice,
  keepable,
  latestDetail,
  projectThreadCount,
  shortPath,
  threadCountLabel,
  type MainChoice,
} from "../../lib/kinbot/adopt";
import { botTokens } from "../../lib/kinbot/botTokens";
import { initialDraft, nameError, type NewBotDraft } from "../../lib/kinbot/newBot";
import type { AdoptableProject } from "../../lib/types";
import { FaceStep, Moods, PreviewCard } from "./NewBotFace";
import { Select } from "./Select";
import { ModalFooter } from "./ModalFooter";

const primary =
  "flex h-9 items-center gap-1.5 rounded-lg bg-bot px-3.5 text-[13px] font-semibold text-on-bot hover:opacity-90 disabled:opacity-50 max-md:h-11";
const closeDialog = () => openDialog(null);

function ProjectRow({
  project,
  count,
  picked,
  onPick,
}: {
  project: AdoptableProject;
  count: number;
  picked: boolean;
  onPick: () => void;
}) {
  return (
    <button type="button" role="radio" aria-checked={picked} className="kin-adopt-project" onClick={onPick}>
      <span className="kin-adopt-tile" aria-hidden="true">
        {project.git ? <FolderGit2Icon size={16} /> : <FolderIcon size={16} />}
      </span>
      <span className="kin-adopt-text">
        <span className="kin-adopt-name">
          {project.title}
          {project.archived && <span className="kin-adopt-tag">Archived</span>}
        </span>
        <span className="kin-adopt-path" title={project.workspaceRoot}>
          {shortPath(project.workspaceRoot)}
        </span>
      </span>
      <span className="kin-adopt-count">{threadCountLabel(count)}</span>
    </button>
  );
}

/** (#84) a project whose folder Kinbot can't read (macOS without Full Disk Access): shown with why, never picked. */
function BlockedRow({ project }: { project: AdoptableProject }) {
  return (
    <div className="kin-adopt-project" data-blocked="" aria-disabled="true">
      <span className="kin-adopt-tile" aria-hidden="true">
        <FolderLockIcon size={16} />
      </span>
      <span className="kin-adopt-text">
        <span className="kin-adopt-name">{project.title}</span>
        <span className="kin-adopt-why">{project.blocked}</span>
      </span>
    </div>
  );
}

function ChoiceRow({
  picked,
  title,
  detail,
  onPick,
}: {
  picked: boolean;
  title: string;
  detail: string;
  onPick: () => void;
}) {
  return (
    <button type="button" role="radio" aria-checked={picked} className="kin-adopt-choice" onClick={onPick}>
      <span className="kin-adopt-radio" aria-hidden="true" />
      <span className="kin-adopt-text">
        <span className="kin-adopt-choice-title">{title}</span>
        {detail && <span className="kin-adopt-choice-detail">{detail}</span>}
      </span>
    </button>
  );
}

export function AdoptProjectDialog() {
  const [projects, setProjects] = useState<AdoptableProject[] | null>(null);
  const [error, setError] = useState("");
  const [picked, setPicked] = useState<AdoptableProject | null>(null);
  const [choice, setChoice] = useState<MainChoice>({ kind: "new" });
  const [face, setFace] = useState(false);
  const threads = useApp((s) => s.threads);
  const all = useMemo(() => Object.values(threads), [threads]);
  const mounted = useRef(true);
  const load = useCallback(() => {
    api.adoptableProjects().then(
      (list) => {
        if (!mounted.current) return;
        // Only this machine's projects: the gateway lists other machines' too, but this screen has no host picker, and the
        // adopt call below sends no environmentId, so one of them would be adopted on the wrong machine.
        setProjects(
          list.filter(
            (project) =>
              (project.exists || project.blocked) && (!project.environmentId || project.environmentId === "local"),
          ),
        );
        setError("");
      },
      (cause) => {
        if (mounted.current) setError(cause instanceof Error ? cause.message : "Couldn't list your projects.");
      },
    );
  }, []);
  useEffect(() => {
    mounted.current = true;
    load();
    return () => {
      mounted.current = false;
    };
  }, [load]);

  const keep = useMemo(() => (picked ? keepable(all, picked) : []), [all, picked]);
  const pick = (project: AdoptableProject) => {
    setPicked(project);
    setChoice(defaultChoice(keepable(all, project)));
  };
  const retry = () => {
    setProjects(null);
    setError("");
    load();
  };

  const threadId = choiceThreadId(choice, keep);
  if (picked && face) {
    return <FaceDialog project={picked} threadId={threadId} onBack={() => setFace(false)} />;
  }
  const total = picked ? projectThreadCount(all, picked.id) : 0;
  const open = projects?.filter((project) => !project.blocked) ?? null;
  const blocked = projects?.filter((project) => project.blocked) ?? [];
  return (
    <Modal
      onClose={closeDialog}
      onBack={() => openDialog("new-bot")}
      title="Make a bot from a project"
      className="kin-adopt adopt-sheet w-full sm:w-[620px]"
    >
      <p className="kin-modal-note">Pick a T3 project. It keeps its folder and becomes a bot with a face.</p>
      {error ? (
        <div role="alert" className="kin-adopt-state">
          <span>{error}</span>
          <Pill variant="soft" onClick={retry}>
            Try again
          </Pill>
        </div>
      ) : !projects ? (
        <div role="status" className="kin-adopt-list shimmer-container" aria-label="Loading projects">
          {[0, 1, 2].map((row) => (
            <span key={row} className="kin-skeleton shimmer shimmer-bg h-[52px]" aria-hidden="true" />
          ))}
        </div>
      ) : (
        <>
          {open!.length === 0 ? (
            blocked.length === 0 && (
              <p className="kin-adopt-state">Every T3 project on this machine is a bot already.</p>
            )
          ) : (
            <div className="kin-adopt-list" role="radiogroup" aria-label="Projects">
              {open!.map((project) => (
                <ProjectRow
                  key={project.id}
                  project={project}
                  count={projectThreadCount(all, project.id)}
                  picked={picked?.id === project.id}
                  onPick={() => pick(project)}
                />
              ))}
            </div>
          )}
          {blocked.length > 0 && (
            <div className="kin-adopt-list kin-adopt-blocked" role="list" aria-label="Projects Kinbot can't read">
              {blocked.map((project) => (
                <div role="listitem" key={project.id}>
                  <BlockedRow project={project} />
                </div>
              ))}
            </div>
          )}
        </>
      )}
      {picked && (
        <div className="kin-adopt-main">
          <div className="kin-adopt-label" id="kin-adopt-main-label">
            Main conversation
          </div>
          <div role="radiogroup" aria-labelledby="kin-adopt-main-label" className="kin-adopt-choices">
            {keep.length > 0 && (
              <ChoiceRow
                picked={choice.kind === "latest"}
                title="Keep the latest thread and its history"
                detail={latestDetail(keep, total)}
                onPick={() => setChoice({ kind: "latest" })}
              />
            )}
            {keep.length > 1 && (
              <div className="kin-adopt-choice kin-adopt-other" data-picked={choice.kind === "thread" ? "" : undefined}>
                <span className="kin-adopt-text">
                  <label className="kin-adopt-choice-title" htmlFor="kin-adopt-thread">
                    Keep a different thread
                  </label>
                  <Select
                    id="kin-adopt-thread"
                    value={choice.kind === "thread" ? choice.id : ""}
                    onChange={(id) => setChoice(id ? { kind: "thread", id } : { kind: "latest" })}
                    options={[
                      { value: "", label: "Choose a thread…" },
                      ...keep
                        .slice(0, 30)
                        .map((thread) => ({ value: thread.id, label: thread.title || "Untitled thread" })),
                    ]}
                  />
                </span>
              </div>
            )}
            <ChoiceRow
              picked={choice.kind === "new"}
              title="Start a new conversation"
              detail={
                total > 0
                  ? `The ${total} ${total === 1 ? "thread stays" : "threads stay"} in the project`
                  : "A fresh thread in this project"
              }
              onPick={() => setChoice({ kind: "new" })}
            />
          </div>
        </div>
      )}
      <ModalFooter className="kin-adopt-foot">
        {picked && threadId === undefined ? (
          <p role="alert" className="flex-1 text-[13px] text-danger">
            {GONE_THREAD}
          </p>
        ) : (
          <span className="flex-1" />
        )}
        <Pill variant="soft" onClick={closeDialog}>
          Cancel
        </Pill>
        <button
          type="button"
          className={primary}
          disabled={!picked || threadId === undefined}
          onClick={() => setFace(true)}
        >
          Next: give it a face
          <ArrowRightIcon size={14} aria-hidden="true" />
        </button>
      </ModalFooter>
    </Modal>
  );
}

/** Step 2: the face and the name, as New bot's first step; then the bot is made from the project. */
function FaceDialog({
  project,
  threadId,
  onBack,
}: {
  project: AdoptableProject;
  threadId: string | null | undefined;
  onBack: () => void;
}) {
  const bots = useApp((s) => s.bots);
  const first = Object.keys(bots).length === 0;
  const [draft, setWhole] = useState<NewBotDraft>(() => ({ ...initialDraft(null), name: project.title }));
  const [attempted, setAttempted] = useState(false);
  const [busy, setBusy] = useState(false);
  const [drawing, setDrawing] = useState(false);
  const nameInput = useRef<HTMLInputElement>(null);
  const set = (patch: Partial<NewBotDraft>) => setWhole((current) => ({ ...current, ...patch }));
  const problem = nameError(draft.name, bots, attempted);
  const name = draft.name.trim();

  const create = async () => {
    if (busy) return;
    setAttempted(true);
    if (nameError(draft.name, bots, true)) return nameInput.current?.focus();
    if (threadId === undefined) return toast(GONE_THREAD);
    setBusy(true);
    try {
      const { shape, color, material, avatarImage, avatarDefinition } = draft.avatar;
      const bot = await adoptProject({
        projectId: project.id,
        threadId,
        name,
        shape,
        color,
        material,
        avatarImage,
        avatarDefinition,
        primary: first,
      });
      if (first) await updateBot(bot.slug, { pinned: true });
      closeDialog();
    } catch (cause) {
      toast(cause instanceof Error ? cause.message : "Couldn't make the bot");
      setBusy(false);
    }
  };

  return (
    <>
      <Modal
        onClose={() => !busy && closeDialog()}
        onBack={busy ? undefined : onBack}
        title={`Give ${name || "it"} a face`}
        className="kin-adopt adopt-sheet w-full sm:w-[720px]"
      >
        <div
          style={botTokens(draft.avatar.color)}
          className="kin-adopt-face"
          onKeyDown={(event) => {
            if (event.key === "Enter" && !event.nativeEvent.isComposing && event.target instanceof HTMLInputElement) {
              event.preventDefault();
              void create();
            }
          }}
        >
          <PreviewCard draft={draft}>
            <Moods draft={draft} />
          </PreviewCard>
          <FaceStep
            draft={draft}
            setDraft={set}
            error={problem}
            nameRef={nameInput}
            onDraw={() => setDrawing(true)}
            disabled={busy}
          />
        </div>
        <p className="kin-adopt-keeps" title={project.workspaceRoot}>
          It works in {shortPath(project.workspaceRoot)}. The project's own threads, files and git history stay as they
          are, and you can turn it back into a plain project any time.
        </p>
        <ModalFooter style={botTokens(draft.avatar.color)}>
          <span className="flex-1" />
          <Pill variant="soft" disabled={busy} onClick={onBack}>
            Back
          </Pill>
          <button type="button" className={primary} disabled={busy} onClick={() => void create()}>
            {busy ? <Spinner /> : <SparklesIcon size={14} aria-hidden="true" />}
            Make {name || "bot"}
          </button>
        </ModalFooter>
      </Modal>
      {drawing && (
        <AvatarEditorDialog
          initial={draft.avatar}
          onSave={async (avatar) => set({ avatar })}
          onClose={() => setDrawing(false)}
        />
      )}
    </>
  );
}
