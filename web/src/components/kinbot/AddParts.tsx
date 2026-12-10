// What the add dialog's panels share (issue #82, part 2): the foot (which bots, Cancel, the main button) and the view a panel
// swaps in while servers are checked and after.
import type { ReactNode } from "react";
import type { BotsChoice, Target } from "../../lib/kinbot/connectorsAdd";
import { t } from "../../lib/i18n";
import { Pill } from "../ui";
import { AdderView } from "./AddOutcome";
import { BotChoice } from "./BotChoice";
import type { AdderState } from "./useAdder";

export type PanelProps = {
  /** The names of the servers that exist now. */
  taken: ReadonlySet<string>;
  targets: readonly Target[];
  environmentId?: string;
  onClose: () => void;
  onAdded: (names: string[]) => void;
};

export function AddFoot({
  targets,
  choice,
  onChoice,
  onClose,
  primary,
  note,
}: {
  targets: readonly Target[];
  choice: BotsChoice;
  onChoice: (choice: BotsChoice) => void;
  onClose: () => void;
  primary: { label: string; onClick: () => void; disabled?: boolean };
  note?: ReactNode;
}) {
  return (
    <div className="flex flex-col gap-3 border-t border-line pt-3.5">
      {note && (
        <p role="status" className="text-[12.5px] leading-[18px] text-text-subtle">
          {note}
        </p>
      )}
      <div className="flex flex-col gap-5">
        <BotChoice targets={targets} value={choice} onChange={onChoice} />
        <div className="kin-cx-foot">
          <Pill variant="soft" onClick={onClose} className="max-md:h-11">
            {t("connectors.cancel")}
          </Pill>
          <Pill
            onClick={primary.onClick}
            disabled={primary.disabled || (choice.mode === "some" && choice.slugs.length === 0)}
            className="max-md:h-11"
          >
            {primary.label}
          </Pill>
        </div>
      </div>
    </div>
  );
}

/** The panel's body while a run goes or after it: the shimmering line, or the outcomes with the buttons that fit. */
export function RunView({
  state,
  choice,
  onBack,
  onDone,
  onForce,
}: {
  state: Exclude<AdderState, { kind: "idle" }>;
  choice: BotsChoice;
  onBack: () => void;
  onDone: () => void;
  onForce: (choice: BotsChoice) => void;
}) {
  return (
    <AdderView
      state={state}
      actions={
        state.kind === "review" ? (
          <>
            <Pill variant="soft" onClick={onBack} className="max-md:h-11">
              {t("tools.back")}
            </Pill>
            <Pill variant="soft" onClick={() => onForce(choice)} className="max-md:h-11">
              {t("tools.addAnyway")}
            </Pill>
          </>
        ) : state.kind === "done" ? (
          <Pill onClick={onDone} className="max-md:h-11">
            {t("tools.done")}
          </Pill>
        ) : null
      }
    />
  );
}
