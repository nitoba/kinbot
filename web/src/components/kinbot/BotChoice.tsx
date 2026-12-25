// "which bots get it" (issue #82, part 2; "Which bots get it" in the state sheet of `11 · Connectors`): All bots, or only the faces
// that are picked. "All bots" is the default and a person has to choose to narrow it; since #306 a bot made later starts with every
// tool off, until the owner turns it on. Used in the add dialog, on a connector's row and on the Executor card.
import { t } from "../../lib/i18n";
import { botTokens } from "../../lib/kinbot/botTokens";
import { sameChoice, type BotsChoice, type Target } from "../../lib/kinbot/connectorsAdd";
import { ActivityAvatar } from "../ActivityAvatar";
import { Modal, Pill, Switch } from "../ui";
import { useId, useState, type ReactNode } from "react";
import { Notice } from "./ConnectorParts";
import { useApp } from "../../store";

/** One bot of the list: its face, its name in its own colour, "Can use" or "Doesn't use", and a switch. */
function BotRow({ bot, on, onToggle }: { bot: Target["bot"]; on: boolean; onToggle: () => void }) {
  const bots = useApp((state) => state.bots);
  const full = bots[bot.slug];
  const labelId = useId();
  return (
    <li
      data-bot={bot.slug}
      data-on={on ? "" : undefined}
      style={full ? botTokens(full.color) : undefined}
      className="kin-cx-botrow"
    >
      {full && (
        <ActivityAvatar
          threadId={full.mainThreadId}
          status={null}
          shape={full.shape}
          color={full.color}
          material={full.material}
          picture={full.avatarImage}
          size={34}
        />
      )}
      <span className="kin-cx-botrow-copy">
        <span id={labelId} className="kin-cx-botrow-name">
          {bot.name}
        </span>
        <span className="kin-cx-botrow-state">
          {on ? t("connectors.choice.canUse") : t("connectors.choice.cantUse")}
        </span>
      </span>
      <Switch checked={on} onChange={onToggle} labelledBy={labelId} />
    </li>
  );
}

/**
 * A switch for all bots and the list of bots, each with a switch. Nothing to choose with one bot or none. `newBots` says what
 * "all" is: for a tool (the default) the tool's own switch on, which every bot has now (a bot made later starts with it off,
 * #306), and every bot on one by one is not that. Executor keeps only the list of the bots that don't get it, so there "all"
 * is simply every bot on.
 */
export function BotChoice({
  targets,
  value,
  onChange,
  label = t("connectors.choice.for"),
  note,
  newBots = true,
  always = false,
}: {
  targets: readonly Target[];
  value: BotsChoice;
  onChange: (value: BotsChoice) => void;
  label?: string;
  note?: ReactNode;
  newBots?: boolean;
  /** Shown with a single bot too: the dialog that only chooses bots has nothing else to show. */
  always?: boolean;
}) {
  const allId = useId();
  if (targets.length < (always ? 1 : 2)) return null;
  const everyone = targets.map(({ bot }) => bot.slug);
  const picked = value.mode === "some" ? value.slugs : everyone;
  const all = value.mode === "all";
  const pick = (slugs: string[]) =>
    onChange(!newBots && slugs.length === everyone.length ? { mode: "all" } : { mode: "some", slugs });
  const toggle = (slug: string) =>
    pick(picked.includes(slug) ? picked.filter((entry) => entry !== slug) : [...picked, slug]);
  return (
    <div data-bot-choice className="flex flex-col gap-2.5">
      <div className="kin-cx-botall">
        <span id={allId} className="text-[14px] font-medium">
          {newBots ? t("connectors.choice.all") : t("connectors.bots.all")}
        </span>
        <Switch
          checked={all}
          labelledBy={allId}
          onChange={(on) => onChange(on ? { mode: "all" } : { mode: "some", slugs: newBots ? everyone : [] })}
        />
      </div>
      <ul aria-label={label} className="kin-cx-botlist">
        {targets.map(({ bot }) => (
          <BotRow key={bot.slug} bot={bot} on={picked.includes(bot.slug)} onToggle={() => toggle(bot.slug)} />
        ))}
      </ul>
      {value.mode === "some" && picked.length === 0 && (
        <p className="kin-swap text-[12.5px] text-warn-text">{t("connectors.choice.pickOne")}</p>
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
  newBots,
  onSave,
  onClose,
}: {
  title: string;
  targets: readonly Target[];
  initial: BotsChoice;
  note?: ReactNode;
  newBots?: boolean;
  onSave: (choice: BotsChoice) => Promise<void>;
  onClose: () => void;
}) {
  const [value, setValue] = useState(initial);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState("");
  const save = async () => {
    // Nothing was changed: nothing is written, so looking never moves a switch.
    if (sameChoice(value, initial)) return onClose();
    setBusy(true);
    setFailure("");
    try {
      await onSave(value);
      onClose();
    } catch (error) {
      setFailure(error instanceof Error && error.message ? error.message : t("connectors.choice.failed.text"));
      setBusy(false);
    }
  };
  return (
    <Modal
      onClose={() => !busy && onClose()}
      title={title}
      className="kin-cx-dialog w-[min(520px,calc(var(--screen-w)*0.94))]"
    >
      <div className="dialog-body flex flex-col gap-4 p-4 sm:p-5">
        <BotChoice
          targets={targets}
          value={value}
          onChange={setValue}
          label={t("connectors.choice.bots")}
          note={note}
          newBots={newBots}
          always
        />
        {failure && (
          <Notice tone="bad" title={t("connectors.choice.failed.title")}>
            {failure}
          </Notice>
        )}
        <div className="flex justify-end gap-2">
          <Pill variant="soft" onClick={onClose} disabled={busy} className="max-md:h-11">
            {t("connectors.cancel")}
          </Pill>
          <Pill
            loading={busy}
            disabled={value.mode === "some" && value.slugs.length === 0}
            onClick={() => void save()}
            className="max-md:h-11"
          >
            {busy ? t("connectors.saving") : t("connectors.save")}
          </Pill>
        </div>
      </div>
    </Modal>
  );
}
