// "Move to an organization" for a profile (beta) (#306, stage 1): the button on each profile, and the pane that shows what would
// move, runs it with its progress, says plainly what didn't come, and takes it back. The gateway does the work
// (server/profile-move.mts); this reads how far it is and never moves anything itself.
import { clsx } from "clsx";
import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import {
  ArrowRightIcon,
  BotIcon,
  BrainIcon,
  CheckIcon,
  CircleAlertIcon,
  CircleIcon,
  InfoIcon,
  LoaderIcon,
  MessagesSquareIcon,
  RepeatIcon,
  TriangleAlertIcon,
  Undo2Icon,
  VaultIcon,
} from "../../icons";
import { t } from "../../lib/i18n";
import {
  blockerText,
  moveProgress,
  moveRunning,
  MOVE_STEPS,
  noteText,
  profileMoveApi,
  readProfileMoves,
  sizeText,
  stepText,
  useProfileMoves,
  type MovePreview,
  type MoveView,
} from "../../lib/kinbot/profileMove";
import { readOrganizations, useOrganizations } from "../../lib/kinbot/organizations";
import { rescope } from "../../store/context";
import { switchOrganization } from "../../store";
import { Pill } from "../ui";
import { ModalFooter } from "./ModalFooter";
import { Chip } from "./finish";
import { WhenProfileMoves } from "./Organizations";

/** Something changed in the organizations and the profiles' list: the page reads both again. */
async function settled() {
  await Promise.all([readProfileMoves(), readOrganizations()]);
  rescope();
}

/** How often the page asks how far a move is. */
const POLL_MS = 1000;

/** The button on a profile's row: "Move to an organization", or where it went, with a way to see it. */
export function MoveProfileButton({ profile, onOpen }: { profile: { id: string; name: string }; onOpen: () => void }) {
  const move = useProfileMoves((s) => s.moves?.[profile.id]);
  const org = useOrganizations((s) => s.list?.find((one) => one.id === move?.organization.id));
  if (!move || move.state === "undone")
    return (
      <Pill variant="soft" onClick={onOpen}>
        <ArrowRightIcon size={13} /> {t("org.profiles.move")}
      </Pill>
    );
  const stopped = move.state === "failed" || move.state === "interrupted";
  return (
    <span className="org-soon">
      <Chip>
        {t(stopped ? "org.move.movedStopped" : "org.move.movedTo", { name: org?.name ?? move.organization.name })}
      </Chip>
      <Pill variant="soft" onClick={onOpen}>
        {t("org.move.see")}
      </Pill>
    </span>
  );
}

type Loaded = { move: MoveView | null; preview: MovePreview | null };

/** The pane: the preview before, the progress during, the result after. */
export function ProfileMovePane({ profile, onClose }: { profile: { id: string; name: string }; onClose: () => void }) {
  const titleId = useId();
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [name, setName] = useState<string | null>(null);
  const [starting, setStarting] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [confirmingUndo, setConfirmingUndo] = useState(false);
  const [working, setWorking] = useState(false);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  /** What the gateway says now. The name typed so far is asked about too: the preview says whether it will do. */
  async function load(typed?: string) {
    try {
      const found = await profileMoveApi.get(profile.id, typed);
      if (!alive.current) return null;
      setLoaded(found);
      setLoadError(null);
      setName((current) => current ?? found.preview?.organization ?? profile.name);
      return found;
    } catch (error) {
      if (alive.current) setLoadError(error instanceof Error ? error.message : String(error));
      return null;
    }
  }
  useEffect(() => {
    let live = true;
    profileMoveApi.get(profile.id).then(
      (found) => {
        if (!live) return;
        setLoaded(found);
        setName(found.preview?.organization ?? profile.name);
      },
      (error) => live && setLoadError(error instanceof Error ? error.message : String(error)),
    );
    return () => {
      live = false;
    };
  }, [profile.id, profile.name]);

  // The name the person types: the preview is asked again, a moment after they stop.
  const typed = useRef<string | null>(null);
  useEffect(() => {
    if (name === null || name === typed.current || loaded?.preview === null) return;
    typed.current = name;
    const wait = setTimeout(() => void load(name), 350);
    return () => clearTimeout(wait);
    // oxlint-disable-next-line react/exhaustive-effect-dependencies, react-hooks/exhaustive-deps -- `load` and `settled` read what is current when they run
  }, [name]);

  // While it runs, how far it is: asked every second, until it stops.
  const running = moveRunning(loaded?.move);
  useEffect(() => {
    if (!running) return;
    const timer = setInterval(() => {
      void load().then((found) => {
        if (found && !moveRunning(found.move)) void settled();
      });
    }, POLL_MS);
    return () => clearInterval(timer);
    // oxlint-disable-next-line react/exhaustive-effect-dependencies, react-hooks/exhaustive-deps -- `load` and `settled` read what is current when they run
  }, [running]);

  async function act(work: () => Promise<{ move: MoveView }>, failed: (error: string) => string) {
    setWorking(true);
    setProblem(null);
    try {
      const { move } = await work();
      if (!alive.current) return;
      setLoaded({ move, preview: null });
      setConfirmingUndo(false);
      await settled();
      // An undone move is a profile that can be moved again: its preview comes back.
      if (move.state === "undone") {
        typed.current = null;
        setName(null);
        await load();
      }
    } catch (error) {
      if (alive.current) setProblem(failed(error instanceof Error ? error.message : String(error)));
    } finally {
      if (alive.current) {
        setWorking(false);
        setStarting(false);
      }
    }
  }
  const start = () => {
    setStarting(true);
    void act(
      () => profileMoveApi.start(profile.id, name ?? profile.name),
      (error) => t("org.move.failed.start", { error }),
    );
  };

  const move = loaded?.move && loaded.move.state !== "undone" ? loaded.move : null;
  const preview = move ? null : (loaded?.preview ?? null);

  return (
    <section
      className="org-move"
      aria-labelledby={titleId}
      data-state={move?.state ?? (preview ? "preview" : "loading")}
    >
      <header className="org-form-head">
        <span className="org-profiles-icon" aria-hidden="true">
          <ArrowRightIcon size={20} />
        </span>
        <span>
          <h2 id={titleId}>{t("org.move.title", { name: profile.name })}</h2>
          <p>{t("org.move.lead")}</p>
        </span>
      </header>

      {loadError && !loaded && (
        <p className="org-failed" role="alert">
          <TriangleAlertIcon size={15} aria-hidden="true" />
          {t("org.move.readFailed", { error: loadError })}
        </p>
      )}
      {!loaded && !loadError && (
        <p className="org-move-reading" role="status">
          <LoaderIcon size={15} className="org-move-spin" aria-hidden="true" />
          {t("org.move.reading")}
        </p>
      )}

      {preview && (
        <PreviewBody
          preview={preview}
          name={name ?? preview.organization}
          onName={setName}
          disabled={working || starting}
        />
      )}
      {move && <MoveBody move={move} />}

      {confirmingUndo && move && (
        <div className="org-move-undo" role="alertdialog" aria-labelledby={`${titleId}-undo`}>
          <strong id={`${titleId}-undo`}>{t("org.move.undo.title", { name: profile.name })}</strong>
          <p>{t("org.move.undo.body", { org: move.organization.name })}</p>
          <span>
            <Pill variant="ghost" onClick={() => setConfirmingUndo(false)} disabled={working}>
              {t("words.cancel")}
            </Pill>
            <Pill
              variant="danger"
              loading={working}
              onClick={() =>
                void act(
                  () => profileMoveApi.undo(profile.id),
                  (error) => t("org.move.undo.failed", { error }),
                )
              }
            >
              <Undo2Icon size={14} /> {t("org.move.undo.confirm")}
            </Pill>
          </span>
        </div>
      )}
      {problem && (
        <p className="org-failed" role="alert">
          <TriangleAlertIcon size={15} aria-hidden="true" />
          {problem}
        </p>
      )}

      <ModalFooter>
        <Footer
          move={move}
          preview={preview}
          working={working}
          starting={starting}
          confirmingUndo={confirmingUndo}
          onClose={onClose}
          onStart={start}
          onUndo={() => setConfirmingUndo(true)}
          onResume={() =>
            void act(
              () => profileMoveApi.resume(profile.id),
              (error) => error,
            )
          }
          onOpen={() => {
            const id = move?.organization.id;
            onClose();
            if (id) void switchOrganization(id);
          }}
        />
      </ModalFooter>
    </section>
  );
}

function Footer({
  move,
  preview,
  working,
  starting,
  confirmingUndo,
  onClose,
  onStart,
  onUndo,
  onResume,
  onOpen,
}: {
  move: MoveView | null;
  preview: MovePreview | null;
  working: boolean;
  starting: boolean;
  confirmingUndo: boolean;
  onClose: () => void;
  onStart: () => void;
  onUndo: () => void;
  onResume: () => void;
  onOpen: () => void;
}) {
  if (move?.state === "running")
    return (
      <Pill variant="soft" onClick={onClose}>
        {t("words.close")}
      </Pill>
    );
  if (move) {
    const stopped = move.state === "failed" || move.state === "interrupted";
    return (
      <>
        {move.canUndo && !confirmingUndo && (
          <Pill variant="ghost" onClick={onUndo} disabled={working}>
            <Undo2Icon size={14} /> {t("org.move.undo")}
          </Pill>
        )}
        {move.canResume && (
          <Pill variant={stopped ? "primary" : "soft"} loading={working} onClick={onResume}>
            {stopped ? t("org.move.resume") : t("org.move.moreRoutines")}
          </Pill>
        )}
        {!stopped && (
          <Pill onClick={onOpen}>
            {t("org.move.open", { name: move.organization.name })} <ArrowRightIcon size={14} />
          </Pill>
        )}
        {stopped && (
          <Pill variant="soft" onClick={onClose}>
            {t("words.close")}
          </Pill>
        )}
      </>
    );
  }
  return (
    <>
      <Pill variant="ghost" onClick={onClose} disabled={starting}>
        {t("words.cancel")}
      </Pill>
      <Pill loading={starting} disabled={!preview || preview.blockers.length > 0} onClick={onStart}>
        {t("org.move.start")}
      </Pill>
    </>
  );
}

/** One row of "What goes with it". */
function Part({ icon, title, sub, delay }: { icon: ReactNode; title: string; sub: string; delay: number }) {
  return (
    <li style={{ ["--i" as string]: delay }}>
      <span className="org-move-part-icon" aria-hidden="true">
        {icon}
      </span>
      <span>
        <strong>{title}</strong>
        <span>{sub}</span>
      </span>
    </li>
  );
}

function PreviewBody({
  preview,
  name,
  onName,
  disabled,
}: {
  preview: MovePreview;
  name: string;
  onName: (value: string) => void;
  disabled: boolean;
}) {
  const id = useId();
  const nameProblems = preview.blockers.filter((blocker) => blocker.startsWith("name-"));
  const otherProblems = preview.blockers.filter((blocker) => !blocker.startsWith("name-"));
  const notes = preview.notes;
  return (
    <>
      <label className="org-label" htmlFor={`${id}-name`}>
        {t("org.move.name")}
      </label>
      <input
        id={`${id}-name`}
        className="kf-input org-input"
        value={name}
        maxLength={60}
        disabled={disabled}
        aria-invalid={nameProblems.length ? true : undefined}
        aria-describedby={nameProblems.length ? `${id}-name-error` : undefined}
        onChange={(event) => onName(event.currentTarget.value)}
      />
      {nameProblems.map((blocker) => (
        <p key={blocker} id={`${id}-name-error`} className="org-field-error" role="alert">
          <CircleAlertIcon size={13} aria-hidden="true" />
          {blockerText(blocker)}
        </p>
      ))}
      {otherProblems.map((blocker) => (
        <p key={blocker} className="org-failed" role="alert">
          <TriangleAlertIcon size={15} aria-hidden="true" />
          {blockerText(blocker)}
        </p>
      ))}

      <span className="org-label">{t("org.move.willMove")}</span>
      <ul className="org-move-parts">
        <Part
          delay={0}
          icon={<BotIcon size={17} />}
          title={t("org.move.bots", { count: preview.bots.length })}
          sub={t("org.move.botsSub")}
        />
        <Part
          delay={1}
          icon={<MessagesSquareIcon size={17} />}
          title={t("org.move.rooms", { count: preview.rooms.length })}
          sub={t("org.move.roomsSub")}
        />
        <Part
          delay={2}
          icon={<RepeatIcon size={17} />}
          title={
            preview.routines === null
              ? t("org.move.routinesUnknown")
              : t("org.move.routines", { count: preview.routines })
          }
          sub={preview.routines === null ? t("org.move.routinesUnknownSub") : t("org.move.routinesSub")}
        />
        <Part
          delay={3}
          icon={<VaultIcon size={17} />}
          title={t("org.move.vault", { count: preview.vault.items })}
          sub={t("org.move.vaultSub")}
        />
        <Part delay={4} icon={<BrainIcon size={17} />} title={t("org.move.memory")} sub={t("org.move.memorySub")} />
      </ul>
      {preview.size.bytes > 0 && (
        <p className="org-hint">
          {t(preview.size.capped ? "org.move.sizeMore" : "org.move.size", { size: sizeText(preview.size.bytes) })}
        </p>
      )}
      <WhenProfileMoves />
      {notes.length > 0 && <NoteList notes={notes} />}
    </>
  );
}

/** What doesn't come, or waits: said plainly, as a list. */
function NoteList({ notes }: { notes: MovePreview["notes"] }) {
  return (
    <div className="org-move-notes">
      <strong>{t("org.move.stays")}</strong>
      <ul>
        {notes.map((note, index) => (
          <li key={`${note.code}${note.name ?? ""}${index}`}>
            <InfoIcon size={14} aria-hidden="true" />
            {noteText(note)}
          </li>
        ))}
      </ul>
    </div>
  );
}

/** Under way, stopped or done: the steps with how far each is, and what is left behind. */
function MoveBody({ move }: { move: MoveView }) {
  const stopped = move.state === "failed" || move.state === "interrupted";
  const at = MOVE_STEPS.indexOf(move.step);
  return (
    <>
      {move.state === "running" && (
        <p className="org-move-reading" role="status">
          {t("org.move.running", { name: move.profileName })} · {t("org.move.runningLead")}
        </p>
      )}
      {move.state === "done" && (
        <p className="org-move-done" role="status">
          <span className="org-move-done-mark" aria-hidden="true">
            <CheckIcon size={18} />
          </span>
          <span>
            <strong>{t("org.move.done.title", { name: move.organization.name })}</strong>
            <span>{t("org.move.done.lead")}</span>
          </span>
        </p>
      )}
      {stopped && (
        <p className="org-failed" role="alert" title={move.errorDetail}>
          <TriangleAlertIcon size={15} aria-hidden="true" />
          <span>
            <strong>{t("org.move.stopped.title")}</strong>{" "}
            {move.state === "interrupted" || !move.error
              ? t("org.move.stopped.interrupted")
              : t("org.move.stopped.failed", { error: move.error })}
          </span>
        </p>
      )}
      {move.state !== "done" && (
        <>
          <div
            className="org-move-bar"
            role="progressbar"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={Math.round(moveProgress(move) * 100)}
            aria-label={t("org.move.running", { name: move.profileName })}
          >
            <i style={{ width: `${Math.round(moveProgress(move) * 100)}%` }} />
          </div>
          <ol className="org-move-steps">
            {MOVE_STEPS.map((step, index) => {
              const state = index < at ? "done" : index === at ? (stopped ? "stopped" : "current") : "todo";
              return (
                <li key={step} data-state={state}>
                  <span className="org-move-step-mark" aria-hidden="true">
                    {state === "done" ? (
                      <CheckIcon size={14} />
                    ) : state === "current" ? (
                      <LoaderIcon size={14} className="org-move-spin" />
                    ) : state === "stopped" ? (
                      <TriangleAlertIcon size={14} />
                    ) : (
                      <CircleIcon size={12} />
                    )}
                  </span>
                  <span>{stepText(step)}</span>
                  <StepCount move={move} step={step} />
                </li>
              );
            })}
          </ol>
        </>
      )}
      {move.notes.length > 0 && <NoteList notes={move.notes} />}
    </>
  );
}

/** "2 of 5" beside the steps that go one by one. */
function StepCount({ move, step }: { move: MoveView; step: (typeof MOVE_STEPS)[number] }) {
  const counts = {
    bots: move.counts.bots,
    vault: move.counts.vault,
    rooms: move.counts.rooms,
    routines: move.counts.routines,
  }[step as "bots" | "vault" | "rooms" | "routines"];
  if (!counts || counts.total === 0) return null;
  return <em className={clsx("org-move-count")}>{t("org.move.counts", counts)}</em>;
}
