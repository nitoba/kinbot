// Does a Bot's model see images? A photo only helps when the model can look at it; a model that
// can't would get the file's name and nothing else, so the share sheet and the composer say so before
// anything is sent (issue #73). Everything here is pure: the callers hand it the provider list.
import { getTriggerDisplayModelName } from "./modelTraits.ts";
import type { ModelSelection, Provider, ProviderModel } from "./types.ts";

/** The four image types T3 hands to a provider as pictures; anything else goes in as a plain file. */
export const VISION_IMAGE_TYPES: ReadonlySet<string> = new Set(["image/png", "image/jpeg", "image/gif", "image/webp"]);

/** Models known to take text only. Unknown models are NOT in this list: a model we can't judge is never warned about. */
const TEXT_ONLY =
  /(^|[^a-z0-9])(gpt-3\.5|o1-mini|o3-mini|codestral|deepseek-(chat|coder|v[0-9]+|r1)|llama-?3(\.[0-9])?-(8b|70b)|grok-code|text-only)([^a-z0-9]|$)/i;

export type ModelVision = "sees" | "blind";

/**
 * Looks at what the provider says about the model first (an `inputModalities` list or an image flag on
 * its capabilities, whichever T3 sends), then at a short list of models known to be text-only.
 */
export function modelVision(
  model: Pick<ProviderModel, "slug" | "name" | "capabilities"> | null | undefined,
): ModelVision {
  if (!model) return "sees";
  const capabilities = (model.capabilities ?? {}) as Record<string, unknown>;
  const modalities = capabilities.inputModalities ?? capabilities.modalities;
  if (Array.isArray(modalities))
    return modalities.some((item) => String(item).toLowerCase() === "image") ? "sees" : "blind";
  for (const key of ["imageInput", "supportsImageInput", "supportsImages", "vision"]) {
    if (typeof capabilities[key] === "boolean") return capabilities[key] ? "sees" : "blind";
  }
  return TEXT_ONLY.test(`${model.slug} ${model.name}`) ? "blind" : "sees";
}

export type VisionOffer = { selection: ModelSelection; name: string };
export type BotVision = {
  /** False only when the model is known to be unable to see images. */
  sees: boolean;
  /** The model's display name, "" when it isn't known. */
  modelName: string;
  /** A model of the same provider (else any other) that sees images. */
  offer: VisionOffer | null;
};

export function botVision(selection: ModelSelection | null | undefined, providers: Provider[]): BotVision {
  const provider = providers.find((item) => item.instanceId === selection?.instanceId);
  const model = provider?.models.find((item) => item.slug === selection?.model);
  const modelName = model ? getTriggerDisplayModelName(model, provider?.driver) : (selection?.model ?? "");
  if (modelVision(model) === "sees") return { sees: true, modelName, offer: null };
  return { sees: false, modelName, offer: visionOffer(selection, providers) };
}

function visionOffer(selection: ModelSelection | null | undefined, providers: Provider[]): VisionOffer | null {
  const usable = (provider: Provider) =>
    provider.enabled && provider.models.filter((model) => !model.isLegacy && modelVision(model) === "sees");
  const own = providers.find((item) => item.instanceId === selection?.instanceId);
  for (const provider of [...(own ? [own] : []), ...providers.filter((item) => item !== own)]) {
    const models = usable(provider);
    if (!models || models.length === 0) continue;
    const model = models.find((item) => item.isDefault) ?? models[0];
    return {
      selection: { instanceId: provider.instanceId, model: model.slug },
      name: getTriggerDisplayModelName(model, provider.driver),
    };
  }
  return null;
}

/** An image that goes to the provider as a picture (the rest of the image types are files to it). */
export function isVisionImage(mimeType: string): boolean {
  return VISION_IMAGE_TYPES.has(mimeType.split(";", 1)[0].trim().toLowerCase());
}
