// The model that answers in this conversation, in the composer's tray: the provider's mark, the model and the effort. It opens
// the same picker as the Details panel and changes the same thing.
import { ChevronDownIcon } from "../../../icons";
import { t } from "../../../lib/i18n";
import { useChatModel } from "../../../lib/kinbot/chatModel";
import { modelChip } from "../../../lib/kinbot/chatStatus";
import type { Bot } from "../../../lib/types";
import { useApp } from "../../../store";
import { ModelPicker } from "../../ModelPicker";
import { useModelChangeStep } from "../ModelChangeWarning";
import { useReserveModel } from "../ReserveCard"; // (#423)
import { ProviderInstanceIcon } from "../../ProviderInstanceIcon";

export function ComposerModel({ bot, threadId }: { bot: Bot; threadId: string | null }) {
  const providers = useApp((s) => s.providers);
  const { model, change, apply } = useChatModel(bot, threadId);
  const warning = useModelChangeStep(bot, model, apply);
  const name = modelChip(model, providers);
  const reserve = useReserveModel(threadId);
  if (!name) return null;
  const provider = providers.find((candidate) => candidate.instanceId === model?.instanceId);
  const trigger = (open: () => void) => (
    <button
      type="button"
      className="kin-cmp-model"
      aria-haspopup="dialog"
      aria-label={t("composer.model", { model: name })}
      title={t(reserve ? "reserve.chipTitle" : "convHead.modelEffort")}
      data-reserve={reserve ? "" : undefined}
      onClick={open}
    >
      {provider && (
        <ProviderInstanceIcon
          driver={provider.driver}
          displayName={provider.displayName}
          className="kin-cmp-model-mark"
          iconClassName="size-4"
        />
      )}
      <span className="kin-cmp-model-name">{reserve ? t("reserve.chip", { model: reserve }) : name}</span>
      <ChevronDownIcon size={12} aria-hidden="true" />
    </button>
  );
  return (
    <ModelPicker
      value={model}
      onChange={change}
      confirmStep={warning}
      title={t("details.chooseModel", { name: bot.name })}
      note={t("details.modelHint")}
      trigger={trigger}
    />
  );
}
