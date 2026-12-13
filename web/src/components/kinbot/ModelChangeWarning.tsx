// The warning before a bot changes model (issue #305, "Troca de modelo"): the new model may talk differently, while the
// instructions and the memory stay the same. It is the model sheet's second step (ModelPicker's `confirmStep`): the bot's face,
// the sentence, "See an example" (the new model answers one small request in the bot's way, lib/kinbot/modelSample.ts),
// Cancel and Change. Nothing changes until Change; a refusal from T3 shows in the step and the pick is kept.
import { useMemo } from "react";
import { PlayIcon } from "../../icons";
import { t } from "../../lib/i18n";
import { canSample, sampleKey, startSample, useSample } from "../../lib/kinbot/modelSample";
import type { Bot, ModelSelection, Provider } from "../../lib/types";
import { useApp } from "../../store";
import { Avatar } from "../Avatar";
import { getDisplayModelName } from "../../lib/modelTraits";
import type { ModelConfirmStep } from "../ModelPicker";
import { Pill } from "../ui";
import { ShimmerText } from "./Shimmer";

/** The model's name as the picker lists it (the same words as the chip above the sentence). */
function modelName(selection: ModelSelection, providers: Provider[]): string {
  const model = providers
    .find((p) => p.instanceId === selection.instanceId)
    ?.models.find((m) => m.slug === selection.model);
  return model ? getDisplayModelName(model) : selection.model;
}

/** What the step says under its title: the sentence, then the example when there is one. */
function Body({ bot, selection, name }: { bot: Bot; selection: ModelSelection; name: string }) {
  const sample = useSample(sampleKey(bot.slug, selection));
  return (
    <>
      <p>{t("modelWarn.text", { name: bot.name, model: name })}</p>
      <div aria-live="polite" className="kin-model-sample-slot">
        {sample.status === "running" && (
          <p className="kin-model-sample" data-state="running">
            <ShimmerText>{t("modelWarn.writing", { model: name })}</ShimmerText>
          </p>
        )}
        {sample.status === "done" && (
          <figure className="kin-model-sample kin-swap" data-state="done">
            <figcaption>{t("modelWarn.sampleLabel", { model: name })}</figcaption>
            <blockquote>{sample.text}</blockquote>
          </figure>
        )}
        {sample.status === "failed" && (
          <p role="alert" className="kin-model-sample kin-swap" data-state="failed">
            {t("modelWarn.sampleFailed")}
          </p>
        )}
      </div>
    </>
  );
}

function Example({ bot, selection }: { bot: Bot; selection: ModelSelection }) {
  const sample = useSample(sampleKey(bot.slug, selection));
  if (!canSample(bot)) return null;
  const busy = sample.status === "running";
  return (
    <Pill variant="soft" disabled={busy} onClick={() => void startSample(bot, selection)} className="kin-model-example">
      <PlayIcon size={13} aria-hidden="true" />
      {sample.status === "failed" ? t("field.tryAgain") : t("modelWarn.example")}
    </Pill>
  );
}

/**
 * The confirm step for a bot's model change, or undefined when there is no model to change from (a first pick has nothing
 * to warn about). `apply` is the change itself and may throw; the sheet shows why and keeps the pick.
 */
export function useModelChangeStep(
  bot: Bot,
  current: ModelSelection | null,
  apply: (selection: ModelSelection) => Promise<unknown>,
): ModelConfirmStep | undefined {
  const providers = useApp((s) => s.providers);
  return useMemo(
    () =>
      current
        ? {
            title: t("modelWarn.title", { name: bot.name }),
            lead: <Avatar shape={bot.shape} color={bot.color} picture={bot.avatarImage} size={44} state="idle" />,
            describe: (selection: ModelSelection) => (
              <Body bot={bot} selection={selection} name={modelName(selection, providers)} />
            ),
            footerExtra: (selection: ModelSelection) => <Example bot={bot} selection={selection} />,
            actionLabel: t("modelWarn.change"),
            cancelLabel: t("words.cancel"),
            onConfirm: async (selection: ModelSelection) => void (await apply(selection)),
          }
        : undefined,
    [bot, current, providers, apply],
  );
}
