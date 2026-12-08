// fork: "which bots get it" (issue #82, part 2; "Which bots get it" in the state sheet of `11 · Connectors`): All bots, or only the faces
// that are picked. New bots get connectors set to All bots, which is why "All bots" is the default everywhere and a person has to
// choose to narrow it. Used in the add dialog, on a connector's row and on the Executor card.
import { clsx } from "clsx";
import { botRole } from "../../lib/botRoles";
import type { BotsChoice, Target } from "../../lib/fork/connectorsAdd";
import { ActivityAvatar } from "../ActivityAvatar";
import { Pill, Modal } from "../ui";
import { useState, type ReactNode } from "react";
import { Notice } from "./ConnectorParts";
import { Segmented } from "./Segmented";
import { useApp } from "../../store";

const MODES = [
  { id: "all", label: "All bots" },
  { id: "some", label: "Only some" },
] as const;

/** The faces to pick from, as a group of toggles. */
function Faces({
  targets,
  picked,
  onToggle,
}: {
  targets: readonly Target[];
  picked: readonly string[];
  onToggle: (slug: string) => void;
}) {
  const bots = useApp((state) => state.bots);
  return (
    <div role="group" aria-label="Bots that get it" className="flex flex-wrap gap-2">
      {targets.map(({ bot }) => {
        const full = bots[bot.slug];
        const on = picked.includes(bot.slug);
        return (
          <button
            key={bot.slug}
            type="button"
            aria-pressed={on}
            data-bot={bot.slug}
            onClick={() => onToggle(bot.slug)}
            className={clsx(
              "kin-bot-pick flex min-h-9 items-center gap-2 rounded-full border px-2.5 py-1 text-[12.5px] transition-[background,border-color,opacity,transform] active:scale-[0.97]",
              on ? "border-fg bg-active" : "border-line opacity-70 hover:opacity-100",
            )}
          >
            {full && (
              <ActivityAvatar
                threadId={full.mainThreadId}
                status={null}
                shape={full.shape}
                color={full.color}
                material={full.material}
                picture={full.avatarImage}
                size={20}
                role={botRole(full)}
              />
            )}
            {bot.name}
          </button>
        );
      })}
    </div>
  );
}

/** All bots / Only some, and the faces when it is some. Nothing to choose with one bot or none. */
export function BotChoice({
  targets,
  value,
  onChange,
  label = "For",
  note,
}: {
  targets: readonly Target[];
  value: BotsChoice;
  onChange: (value: BotsChoice) => void;
  label?: string;
  note?: ReactNode;
}) {
  if (targets.length < 2) return null;
  const picked = value.mode === "some" ? value.slugs : [];
  const toggle = (slug: string) =>
    onChange({
      mode: "some",
      slugs: picked.includes(slug) ? picked.filter((entry) => entry !== slug) : [...picked, slug],
    });
  return (
    <div data-bot-choice className="flex flex-col gap-2.5">
      <div className="flex flex-wrap items-center gap-3">
        <span className="text-[13px] text-text-subtle">{label}</span>
        <Segmented
          label="Which bots get it"
          items={MODES}
          value={value.mode}
          onChange={(mode) =>
            onChange(
              mode === "all"
                ? { mode: "all" }
                : { mode: "some", slugs: picked.length ? picked : [targets[0]!.bot.slug] },
            )
          }
          className="w-[200px]"
        />
      </div>
      {value.mode === "some" && (
        <div className="kin-swap">
          <Faces targets={targets} picked={picked} onToggle={toggle} />
          {picked.length === 0 && (
            <p className="mt-2 text-[12.5px] text-warn-text">Pick at least one bot, or it is on for none.</p>
          )}
        </div>
      )}
      {note && <p className="text-[12.5px] leading-[18px] text-text-subtle">{note}</p>}
    </div>
  );
}

/** A dialog for changing the bots of a connector that is already there: a server's row, or the Executor card. */
export function ChooseBotsDialog({
  title,
  targets,
  initial,
  note,
  onSave,
  onClose,
}: {
  title: string;
  targets: readonly Target[];
  initial: BotsChoice;
  note?: ReactNode;
  onSave: (choice: BotsChoice) => Promise<void>;
  onClose: () => void;
}) {
  const [value, setValue] = useState(initial);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState("");
  const save = async () => {
    setBusy(true);
    setFailure("");
    try {
      await onSave(value);
      onClose();
    } catch (error) {
      setFailure(error instanceof Error && error.message ? error.message : "Couldn't change it. Try again.");
      setBusy(false);
    }
  };
  return (
    <Modal onClose={() => !busy && onClose()} title={title} className="w-[min(520px,94vw)]">
      <div className="dialog-body flex flex-col gap-4 p-4 sm:p-5">
        <BotChoice targets={targets} value={value} onChange={setValue} label="Bots" note={note} />
        {failure && (
          <Notice tone="bad" title="Couldn't change it">
            {failure}
          </Notice>
        )}
        <div className="flex justify-end gap-2">
          <Pill variant="soft" onClick={onClose} disabled={busy} className="max-md:h-11">
            Cancel
          </Pill>
          <Pill
            loading={busy}
            disabled={value.mode === "some" && value.slugs.length === 0}
            onClick={() => void save()}
            className="max-md:h-11"
          >
            {busy ? "Saving…" : "Save"}
          </Pill>
        </div>
      </div>
    </Modal>
  );
}
