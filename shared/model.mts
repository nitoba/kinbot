// (#71) What "a model a bot may use" means, shared by the gateway (which enforces it) and the app (which offers it).
// A model is allowed to a bot when its provider instance exists and is on, and the model is one T3's picker still shows:
// T3 keeps the models a person hid in `settings.providerModelPreferences[instanceId].hiddenModels` (a custom model is
// never hidden). T3 itself uses that list only to draw its pickers and to answer `orchestrator_capabilities`; a model
// named outright in `delegate_task` is accepted if the provider advertises it at all (T3 #15992).
// The cheaper-model hint is a small rule of thumb over names, not a price list: no provider tells us what a model costs.

export type ModelOption = { id: string; value: string | boolean };
export type ModelSelection = { instanceId: string; model: string; options?: ModelOption[] };
export type ProviderModelLike = {
  slug: string;
  name?: string;
  shortName?: string;
  isCustom?: boolean;
  isDefault?: boolean;
};
export type ProviderLike = { instanceId: string; enabled?: boolean; models?: ProviderModelLike[] };
export type ModelPreferences = Record<string, { hiddenModels?: string[] } | undefined>;

export type ModelVerdict =
  | { ok: true }
  | {
      ok: false;
      /** `provider-other-org` (#306): an account of another organization than the bot's. */
      reason: "provider-unknown" | "provider-off" | "model-unknown" | "model-hidden" | "provider-other-org";
    };

/**
 * A Claude account with a room's folder loaded is another provider instance of T3's (server/room-folder.mts). To the person, their limits
 * and the bots' rules it is the account it was copied from. T3 never makes an id with a hyphen, and Kinbot's other ones have no `_` after it.
 */
const FOLDER_COPY = /_room-[0-9a-f]{8}$/;
export const isFolderCopy = (instanceId: unknown): boolean =>
  typeof instanceId === "string" && FOLDER_COPY.test(instanceId);
export const accountOf = (instanceId: string): string => instanceId.replace(FOLDER_COPY, "");

/**
 * What T3 says in a frame (JSON as it came) of conversations, their runs, helpers and routines, with each on its account. What it says
 * of itself (`server.*`) keeps the copies: there they are accounts, which whoever lists them leaves out.
 */
export const onAccounts = (tag: string, frame: string) =>
  !tag.startsWith("server.") && frame.includes("_room-") ? withAccounts : <T,>(value: T): T => value;
function withAccounts<T>(value: T): T;
function withAccounts(value: unknown): unknown {
  if (Array.isArray(value)) return value.map((one) => withAccounts(one));
  if (!value || typeof value !== "object") return value;
  return Object.fromEntries(
    Object.entries(value).map(([name, inside]) => [
      name,
      typeof inside === "string" && /^(?:i|providerI)nstanceId$/.test(name) ? accountOf(inside) : withAccounts(inside),
    ]),
  );
}

/** `value` as a model selection, or null when it isn't one (an id and a model, options as T3 writes them). */
export function parseModelSelection(value: unknown): ModelSelection | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const { instanceId: runsOn, model, options } = value as Record<string, unknown>;
  if (typeof runsOn !== "string" || !runsOn.trim() || typeof model !== "string" || !model.trim()) return null;
  const instanceId = accountOf(runsOn);
  if (options === undefined) return { instanceId, model };
  if (!Array.isArray(options)) return null;
  const parsed: ModelOption[] = [];
  for (const option of options) {
    const { id, value: v } = (option ?? {}) as Record<string, unknown>;
    if (typeof id !== "string" || !id || (typeof v !== "string" && typeof v !== "boolean")) return null;
    parsed.push({ id, value: v });
  }
  return { instanceId, model, ...(parsed.length ? { options: parsed } : {}) };
}

const optionKey = (options: ModelSelection["options"]) =>
  (options ?? [])
    .map((o) => `${o.id}:${String(o.value)}`)
    .toSorted()
    .join("|");

/** The same provider, model and options (the effort is one of them). */
export function sameModel(left: ModelSelection | null | undefined, right: ModelSelection | null | undefined): boolean {
  if (!left || !right) return false;
  return (
    left.instanceId === right.instanceId &&
    left.model === right.model &&
    optionKey(left.options) === optionKey(right.options)
  );
}

/** Is `selection` one a bot may run on. A provider list that is empty says nothing, so it never refuses. */
export function modelVerdict(
  selection: ModelSelection,
  providers: readonly ProviderLike[],
  preferences: ModelPreferences = {},
): ModelVerdict {
  if (providers.length === 0) return { ok: true };
  const provider = providers.find((p) => p.instanceId === selection.instanceId);
  if (!provider) return { ok: false, reason: "provider-unknown" };
  if (provider.enabled === false) return { ok: false, reason: "provider-off" };
  const model = provider.models?.find((m) => m.slug === selection.model);
  if (provider.models?.length && !model) return { ok: false, reason: "model-unknown" };
  if (model?.isCustom) return { ok: true };
  if (preferences[selection.instanceId]?.hiddenModels?.includes(selection.model))
    return { ok: false, reason: "model-hidden" };
  return { ok: true };
}

const CHEAP = /\b(haiku|mini|flash|lite|nano|small|spark|fast)\b|[-_ ](haiku|mini|flash|lite|nano)(?=$|[-_. ])/i;
const label = (m: ProviderModelLike) => `${m.slug} ${m.name ?? ""} ${m.shortName ?? ""}`;
/** Does the model's name say it is the small, cheaper kind. */
export const looksCheap = (m: ProviderModelLike) => CHEAP.test(label(m));

/**
 * A cheaper model of the same provider, for the routine editor's hint, or null when the one chosen already looks cheap
 * or the provider offers no small one the bot may use. Only models the person can see are suggested. It carries no
 * options: the effort a model takes differs from model to model, so the picker's own default for it applies.
 */
export function cheaperModel(
  selection: ModelSelection,
  providers: readonly ProviderLike[],
  preferences: ModelPreferences = {},
): ModelSelection | null {
  const provider = providers.find((p) => p.instanceId === selection.instanceId);
  if (!provider || provider.enabled === false) return null;
  const current = provider.models?.find((m) => m.slug === selection.model);
  if (current && looksCheap(current)) return null;
  const pick = (provider.models ?? []).find(
    (m) =>
      m.slug !== selection.model &&
      looksCheap(m) &&
      modelVerdict({ instanceId: selection.instanceId, model: m.slug }, providers, preferences).ok,
  );
  return pick ? { instanceId: selection.instanceId, model: pick.slug } : null;
}
