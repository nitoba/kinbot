// Kinbot's own model selector. It lists T3's providers and models and writes a T3 model selection,
// so a choice here is the same choice in T3 Code.
import clsx from "clsx";
import { ChevronRightIcon } from "../icons";
import { useState, type ReactNode, type Ref } from "react";
import { buildTraitsTriggerDisplay, getSelectedTraits, getTriggerDisplayModelName } from "../lib/modelTraits";
import { t } from "../lib/i18n";
import type { ModelSelection, Provider } from "../lib/types";
import { useApp } from "../store";
import { ModelSheet } from "./kinbot/ModelSheet"; // The dialog moved to Kinbot's Model picker (delivery 8)
import { useProviders } from "../lib/kinbot/providers"; // a provider that can't run isn't offered
import { pickable } from "../lib/kinbot/providersModel";
import { ProviderInstanceIcon } from "./ProviderInstanceIcon";

/** The name the picker shows for a selection, or its slug when the provider doesn't list it. */
export function modelDisplayName(value: ModelSelection | null | undefined, providers: Provider[]): string {
  const provider = providers.find((p) => p.instanceId === value?.instanceId);
  const model = provider?.models.find((m) => m.slug === value?.model);
  return model ? getTriggerDisplayModelName(model, provider?.driver) : (value?.model ?? "");
}

export function ModelLabel({
  value,
  fallback = t("model.choose"),
  wrap = false,
}: {
  value: ModelSelection | null;
  fallback?: string;
  wrap?: boolean;
}) {
  const providers = useApp((s) => s.providers);
  const provider = providers.find((p) => p.instanceId === value?.instanceId);
  const model = provider?.models.find((m) => m.slug === value?.model);
  const traits =
    provider && model
      ? buildTraitsTriggerDisplay({
          driver: provider.driver,
          descriptors: getSelectedTraits(model, value?.options).descriptors,
        }).label
      : "";
  return (
    <>
      {provider && (
        <ProviderInstanceIcon
          driver={provider.driver}
          displayName={provider.displayName}
          className="size-4 shrink-0 text-muted"
          iconClassName="size-4"
        />
      )}
      <span className={wrap ? "min-w-0 break-words" : "name"}>
        {model ? getTriggerDisplayModelName(model, provider?.driver) : value?.model || fallback}
      </span>
      {traits && <span className={wrap ? "shrink-0 text-muted" : "traits"}>{traits}</span>}
    </>
  );
}

/**
 * A second step inside the same sheet: the pick waits for the caller's work to succeed, so the
 * consequence is explained where the pick was made and a failure is retried without losing it.
 */
export type ModelConfirmStep = {
  title: string;
  describe: (selection: ModelSelection) => ReactNode;
  actionLabel: string;
  busyLabel?: string;
  /** Why the action can't run right now (it stays disabled, the pick is kept). */
  unavailable?: string;
  /** (#305) A face or mark at the head of the step. */
  lead?: ReactNode;
  /** (#305) What sits at the left of the footer, such as "See an example". */
  footerExtra?: (selection: ModelSelection) => ReactNode;
  /** (#305) Words the quiet button "Cancel" and has it close the sheet, instead of "Back" to the list. */
  cancelLabel?: string;
  onConfirm: (selection: ModelSelection) => Promise<void>;
};

// Kinbot's ModelSheet (provider tabs, list, traits column, confirm step) and its star helpers moved to
// kinbot/ModelSheet.tsx and lib/kinbot/modelPicker.ts; this file keeps the trigger, `ModelLabel` and the confirm step's type.
export function ModelPicker({
  value,
  onChange,
  trigger,
  triggerRef,
  triggerClassName,
  describedBy,
  title = t("model.title"),
  note,
  confirmStep,
}: {
  value: ModelSelection | null;
  onChange: (selection: ModelSelection) => void;
  /** Replaces the default trigger. Call `open` to show the sheet. */
  trigger?: (open: () => void) => ReactNode;
  triggerRef?: Ref<HTMLButtonElement>;
  triggerClassName?: string;
  describedBy?: string;
  title?: string;
  note?: string;
  /** Replaces the list with a confirmation step after a pick; `onChange` is not called. */
  confirmStep?: ModelConfirmStep;
}) {
  const providers = useApp((s) => s.providers);
  const states = useProviders((s) => s.list);
  const [open, setOpen] = useState(false);
  const openSheet = () => setOpen(true);
  return (
    <>
      {trigger ? (
        trigger(openSheet)
      ) : (
        <button
          ref={triggerRef}
          type="button"
          className={clsx("model-trigger", triggerClassName)}
          aria-haspopup="dialog"
          aria-describedby={describedBy}
          onClick={openSheet}
        >
          <ModelLabel value={value} />
          <ChevronRightIcon size={15} className="go" />
        </button>
      )}
      {open && (
        <ModelSheet
          providers={pickable(providers, states)}
          value={value}
          onChange={onChange}
          onClose={() => setOpen(false)}
          title={title}
          note={note}
          confirmStep={confirmStep}
        />
      )}
    </>
  );
}
