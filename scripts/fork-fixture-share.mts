// fork (#73): the fake T3's side of "send a photo to a bot". Two things live here.
//  1. What the provider is handed. The real T3 hands a model the picture itself when the model sees images and
//     only the file's name when it doesn't; the fake records the same thing for every message with attachments
//     (`GET /fixture/provider-turns`), so a test can read what would have reached the model.
//  2. The `share-photos` scenario: four bots, one of them on a model that can't see images, and a provider that
//     lists a model that can, for the share sheet's "Use Sonnet for this chat".
import { createHash } from "node:crypto";
import type { FixtureModel, FixtureSample } from "./fixture-scenarios.mts";

export const SHARE_SCENARIO = "share-photos";

export const VISION_MODEL: FixtureModel = { instanceId: "fixture", model: "fixture-vision" };
export const TEXT_ONLY_MODEL: FixtureModel = { instanceId: "fixture", model: "fixture-text" };

/** The provider's models in this scenario: the default and the vision one see images; the text-only one says it doesn't. */
export const SHARE_MODELS = [
  { slug: "fixture-idle", name: "Fixture idle model" },
  { slug: VISION_MODEL.model, name: "Sonnet 5.5", isDefault: true },
  { slug: TEXT_ONLY_MODEL.model, name: "Haiku 3", capabilities: { inputModalities: ["text"] } },
];

export const SHARE_SAMPLES: (FixtureSample & { model?: FixtureModel })[] = [
  { slug: "atlas", name: "Atlas", shape: "sphere", color: "green", primary: true, model: VISION_MODEL },
  { slug: "financas", name: "Finanças", shape: "clover", color: "orange", primary: false, model: VISION_MODEL },
  { slug: "dev", name: "Dev", shape: "hex", color: "blue", primary: false },
  { slug: "pesquisa", name: "Pesquisa", shape: "sparkle", color: "purple", primary: false, model: TEXT_ONLY_MODEL },
];

/** T3 hands a provider these four as pictures; any other image type goes in as a plain file. */
const PICTURES = new Set(["image/png", "image/jpeg", "image/gif", "image/webp"]);

export type ProviderPart =
  | { type: "text"; text: string }
  | { type: "image"; mimeType: string; name: string; bytes: number; sha256: string; base64: string };
export type ProviderTurn = { threadId: string; messageId: string; model: string; sees: boolean; parts: ProviderPart[] };

type AttachmentIn = { type?: string; id?: string; name?: string; mimeType?: string };

/** Whether this model sees images: its capabilities say so, or say nothing and it does. */
export function seesImages(
  model: string,
  models: { slug: string; capabilities?: { inputModalities?: string[] } }[],
): boolean {
  const modalities = models.find((item) => item.slug === model)?.capabilities?.inputModalities;
  return !modalities || modalities.includes("image");
}

/** The parts the model receives: the message, then each attachment as a picture (when it can look) or as its name. */
export function providerTurn({
  threadId,
  messageId,
  model,
  sees,
  text,
  attachments,
  bytesOf,
}: {
  threadId: string;
  messageId: string;
  model: string;
  sees: boolean;
  text: string;
  attachments: AttachmentIn[];
  bytesOf: (id: string) => Buffer | null;
}): ProviderTurn {
  const parts: ProviderPart[] = [{ type: "text", text }];
  for (const attachment of attachments) {
    const name = attachment.name ?? "attachment";
    const mimeType = (attachment.mimeType ?? "").split(";", 1)[0].trim().toLowerCase();
    const bytes = attachment.id ? bytesOf(attachment.id) : null;
    if (attachment.type === "image" && sees && bytes && bytes.length > 0 && PICTURES.has(mimeType)) {
      parts.push({
        type: "image",
        mimeType,
        name,
        bytes: bytes.length,
        sha256: createHash("sha256").update(bytes).digest("hex"),
        base64: bytes.toString("base64"),
      });
    } else {
      parts.push({ type: "text", text: `[attached file: ${name}]` });
    }
  }
  return { threadId, messageId, model, sees, parts };
}
