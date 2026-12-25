// The Model picker's dialog (delivery 8, frame "07 · Modal · Model picker"): the title and its sentence, a search,
// the provider chips (All, Favorites, one per provider), two-line rows with the provider's mark, and a footer that
// holds the chosen model's options (Effort and the like) as a segmented control. Kinbot's picker logic is kept:
// T3's providers and model order, its search ranking, the stars, writing a T3 model selection, and the confirm step
// a caller may ask for after a pick (ModelPicker.tsx still owns the trigger and `ModelLabel`).
import { ScrollStrip } from "./ScrollStrip";
import { clsx } from "clsx";
import { CheckIcon, SearchIcon, StarIcon } from "../../icons";
import { useEffect, useRef, useState } from "react";
import {
  favoriteKey,
  initialTab,
  listModels,
  readFavoriteKeys,
  writeFavoriteKeys,
  type ModelTab,
} from "../../lib/kinbot/modelPicker";
import {
  buildProviderOptionSelectionsFromDescriptors,
  getDescriptorStringValue,
  getDisplayModelName,
  getSelectedTraits,
  replaceDescriptorCurrentValue,
  selectionForModel,
} from "../../lib/modelTraits";
import { t } from "../../lib/i18n";
import { useProviders, useWatchProviders } from "../../lib/kinbot/providers";
import { lockedLabel, lockedProviders, rowOf, type FlowKind } from "../../lib/kinbot/providersModel";
import type { ModelSelection, Provider, ProviderModel } from "../../lib/types";
import { useApp } from "../../store";
import type { ModelConfirmStep } from "../ModelPicker";
import { ProviderInstanceIcon } from "../ProviderInstanceIcon";
import { Modal, Pill, Switch } from "../ui";
import { ProviderFlowDialog } from "./ProviderFlow";
import { ModalFooter } from "./ModalFooter";
import { foldIncludes } from "../../../../shared/fold.mts";

/** The model and its provider, as the confirm step shows the pick. */
function PickedModel({ selection, providers }: { selection: ModelSelection; providers: Provider[] }) {
  const provider = providers.find((p) => p.instanceId === selection.instanceId);
  const model = provider?.models.find((m) => m.slug === selection.model);
  return (
    <div className="flex min-w-0 items-center gap-2.5 rounded-lg bg-fill-1 px-3 py-2.5 text-[13.5px] font-semibold">
      {provider && (
        <span className="kin-model-chip">
          <ProviderInstanceIcon
            driver={provider.driver}
            displayName={provider.displayName}
            className="size-4"
            iconClassName="size-4"
          />
        </span>
      )}
      <span className="min-w-0 break-words">{model ? getDisplayModelName(model) : selection.model}</span>
    </div>
  );
}

export function ModelSheet({
  providers,
  value,
  onChange,
  onClose,
  title,
  note,
  confirmStep,
}: {
  providers: Provider[];
  value: ModelSelection | null;
  onChange: (selection: ModelSelection) => void;
  onClose: () => void;
  title: string;
  note?: string;
  confirmStep?: ModelConfirmStep;
}) {
  const preferences = useApp((s) => s.providerModelPreferences);
  // Providers that can't run yet are listed dimmed with the button that fixes it; the tab opens on one that can.
  useWatchProviders();
  const states = useProviders((state) => state.list);
  const [flow, setFlow] = useState<{ id: string; kind: FlowKind } | null>(null);
  const [activeTab, setActiveTab] = useState<ModelTab>(() =>
    providers.length === 0
      ? "all"
      : initialTab(
          providers,
          providers.some((p) => p.instanceId === value?.instanceId) ? value?.instanceId : undefined,
        ),
  );
  const [query, setQuery] = useState("");
  const [favorites, setFavorites] = useState<Set<string>>(() => readFavoriteKeys());
  // The step keeps the pick that waits for the caller; leaving it restores the list and its focus.
  const [stepSelection, setStepSelection] = useState<ModelSelection | null>(null);
  const [stepBusy, setStepBusy] = useState(false);
  const [stepError, setStepError] = useState("");
  const stepTitle = useRef<HTMLHeadingElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const returning = useRef(false);
  useEffect(() => {
    if (stepSelection) stepTitle.current?.focus();
  }, [stepSelection]);
  useEffect(() => {
    if (!stepSelection && returning.current) {
      returning.current = false;
      search.current?.focus();
    }
  }, [stepSelection]);

  const toggleFavorite = (instanceId: string, slug: string) => {
    const key = favoriteKey(instanceId, slug);
    setFavorites((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      writeFavoriteKeys(next);
      return next;
    });
  };

  const items = listModels({ providers, preferences, tab: activeTab, query, favorites });
  const mixed = activeTab === "all" || activeTab === "favorites";
  const needle = query.trim();
  const locked = activeTab === "all" ? lockedProviders(states).filter((p) => foldIncludes(p.name, needle)) : [];

  // The options that go with the model in use.
  const currentProvider = providers.find((p) => p.instanceId === value?.instanceId);
  const currentModel = currentProvider?.models.find((m) => m.slug === value?.model);
  const { descriptors, selectDescriptors, booleanDescriptors } = getSelectedTraits(currentModel, value?.options);
  const hasTraits = selectDescriptors.length > 0 || booleanDescriptors.length > 0;

  const pick = (next: ProviderModel, targetInstanceId: string) => {
    const targetProvider = providers.find((p) => p.instanceId === targetInstanceId);
    if (!targetProvider) return;
    if (targetProvider.instanceId === value?.instanceId && next.slug === value?.model) {
      // Picking what is already set changes nothing, so there is nothing to confirm.
      if (confirmStep) onClose();
      return;
    }
    const selection = selectionForModel(
      targetProvider.instanceId,
      next,
      next.slug,
      targetProvider.instanceId === value?.instanceId ? value?.options : undefined,
    );
    if (confirmStep) {
      setStepError("");
      setStepSelection(selection);
      return;
    }
    onChange(selection);
  };
  const backToModels = () => {
    returning.current = true;
    setStepSelection(null);
    setStepError("");
  };
  const runStep = async () => {
    if (!stepSelection || !confirmStep || stepBusy || confirmStep.unavailable) return;
    setStepBusy(true);
    setStepError("");
    try {
      await confirmStep.onConfirm(stepSelection);
      onClose();
    } catch (cause) {
      setStepError(cause instanceof Error ? cause.message : t("model.applyFailed"));
    } finally {
      setStepBusy(false);
    }
  };
  const setTrait = (id: string, trait: string | boolean) => {
    if (value) {
      onChange({
        ...value,
        options: buildProviderOptionSelectionsFromDescriptors(replaceDescriptorCurrentValue(descriptors, id, trait)),
      });
    }
  };
  const handleClose = () => {
    if (!stepBusy) onClose();
  };
  const showTab = (tab: ModelTab) => {
    setActiveTab(tab);
    setQuery("");
  };

  const chips: { id: ModelTab; label: string; icon: Provider | "star" | null }[] = [
    { id: "all", label: t("model.all"), icon: null },
    { id: "favorites", label: t("model.favorites"), icon: "star" },
    ...providers.map((p) => ({ id: p.instanceId, label: p.displayName, icon: p })),
  ];

  return (
    <Modal
      onClose={handleClose}
      title={title}
      className="model-sheet kin-model-sheet w-full max-w-[calc(var(--screen-w)-2rem)] sm:w-[560px]"
    >
      {note && !stepSelection && <p className="kin-modal-note">{note}</p>}
      {stepSelection && confirmStep ? (
        <>
          <div className="kin-model-step" data-lead={confirmStep.lead ? "" : undefined}>
            {confirmStep.lead && <div className="kin-model-step-lead">{confirmStep.lead}</div>}
            <h3 ref={stepTitle} tabIndex={-1} className="text-[14px] font-semibold outline-none">
              {confirmStep.title}
            </h3>
            <PickedModel selection={stepSelection} providers={providers} />
            <div className="text-[13px] leading-relaxed text-muted">{confirmStep.describe(stepSelection)}</div>
            {confirmStep.unavailable && <p className="text-[13px] text-warn-text">{confirmStep.unavailable}</p>}
            {stepError && (
              <p role="alert" className="break-words rounded-lg bg-danger-bg px-3 py-2 text-[13px] text-danger-text">
                {stepError}
              </p>
            )}
          </div>
          <ModalFooter note={confirmStep.footerExtra?.(stepSelection)}>
            {confirmStep.cancelLabel && (
              <Pill variant="soft" disabled={stepBusy} onClick={handleClose}>
                {confirmStep.cancelLabel}
              </Pill>
            )}
            <Pill disabled={stepBusy || !!confirmStep.unavailable} onClick={() => void runStep()}>
              {stepBusy ? (confirmStep.busyLabel ?? t("model.saving")) : confirmStep.actionLabel}
            </Pill>
            {!confirmStep.cancelLabel && (
              <Pill variant="soft" disabled={stepBusy} onClick={backToModels}>
                {t("model.back")}
              </Pill>
            )}
          </ModalFooter>
        </>
      ) : (
        <>
          <div className="kin-modal-search">
            <SearchIcon size={15} aria-hidden="true" />
            <input
              ref={search}
              className="model-search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={t("model.search")}
              aria-label={t("model.search")}
            />
          </div>
          {providers.length > 0 && (
            <ScrollStrip className="kin-chips" role="tablist" aria-label={t("model.providers")}>
              {chips.map(({ id, label, icon }) => (
                <button
                  key={id}
                  type="button"
                  role="tab"
                  aria-selected={activeTab === id}
                  className="model-tab kin-chip"
                  onClick={() => showTab(id)}
                >
                  {icon === "star" && <StarIcon size={12} className={activeTab === id ? "kin-icon-solid" : ""} />}
                  {icon && icon !== "star" && (
                    <ProviderInstanceIcon
                      driver={icon.driver}
                      displayName={icon.displayName}
                      className="size-3.5"
                      iconClassName="size-3.5"
                    />
                  )}
                  <span>{label}</span>
                </button>
              ))}
            </ScrollStrip>
          )}
          <div className="model-list kin-model-list" role="radiogroup" aria-label={t("model.models")}>
            {items.map(({ model, instanceId, driver, displayName }) => {
              const selected = instanceId === value?.instanceId && model.slug === value?.model;
              const fav = favorites.has(favoriteKey(instanceId, model.slug));
              return (
                <div key={`${instanceId}:${model.slug}`} className="model-row-item kin-model-item group">
                  <button
                    type="button"
                    role="radio"
                    aria-checked={selected}
                    className="model-row kin-model-row"
                    onClick={() => pick(model, instanceId)}
                  >
                    <span className="kin-model-chip">
                      <ProviderInstanceIcon
                        driver={driver}
                        displayName={displayName}
                        className="size-4"
                        iconClassName="size-4"
                      />
                    </span>
                    <span className="kin-model-text">
                      <span className="kin-model-line">
                        <span className="model-name">{getDisplayModelName(model)}</span>
                        {mixed && <span className="kin-model-provider">{displayName}</span>}
                      </span>
                      {model.subProvider && (
                        <span className="kin-model-meta">
                          <span className="model-subprovider">{model.subProvider}</span>
                        </span>
                      )}
                    </span>
                    {selected && <CheckIcon size={15} className="kin-model-check" />}
                  </button>
                  <button
                    type="button"
                    className={clsx("model-star kin-model-star", fav && "is-favorite")}
                    onClick={(e) => {
                      e.stopPropagation();
                      toggleFavorite(instanceId, model.slug);
                    }}
                    aria-label={t(fav ? "model.favRemove" : "model.favAdd")}
                    title={t(fav ? "model.favRemove" : "model.favAdd")}
                  >
                    <StarIcon size={14} className={fav ? "kin-icon-solid" : ""} />
                  </button>
                </div>
              );
            })}
            {locked.length > 0 && (
              <div role="group" aria-label={t("model.notConnected")} className="kin-model-locked flex flex-col pt-1">
                <div className="px-3 pt-2 pb-1 text-[12px] font-medium text-text-subtle">{t("model.notConnected")}</div>
                {locked.map((provider) => {
                  const kind = rowOf(provider).action?.kind ?? "sign-in";
                  return (
                    <div
                      key={provider.id}
                      data-locked={provider.id}
                      className="kin-model-locked-row flex min-h-11 items-center gap-3 px-3 py-1.5"
                    >
                      <span className="flex min-w-0 flex-1 items-center gap-3 opacity-55">
                        <span className="kin-model-chip">
                          <ProviderInstanceIcon
                            driver={provider.driver}
                            displayName={provider.name}
                            className="size-4"
                            iconClassName="size-4"
                          />
                        </span>
                        <span className="min-w-0 truncate text-[13.5px]">{provider.name}</span>
                      </span>
                      <Pill
                        variant="soft"
                        className="max-md:h-11 max-md:px-4"
                        aria-label={`${lockedLabel(provider)}: ${provider.name}`}
                        onClick={() => setFlow({ id: provider.id, kind })}
                      >
                        {lockedLabel(provider)}
                      </Pill>
                    </div>
                  );
                })}
              </div>
            )}
            {activeTab === "favorites" && items.length === 0 && !query.trim() && (
              <div className="kin-model-empty">
                <StarIcon size={24} aria-hidden="true" />
                <span className="font-medium text-fg">{t("model.noFavorites")}</span>
                <span>{t("model.noFavoritesHint")}</span>
              </div>
            )}
            {query.trim() && items.length === 0 && locked.length === 0 && (
              <div className="kin-model-empty">
                <span>{t("model.none", { query })}</span>
              </div>
            )}
          </div>
          {hasTraits && (
            <ModalFooter className="kin-model-options">
              {selectDescriptors.map((descriptor) => (
                <div key={descriptor.id} className="kin-model-option">
                  <span className="kin-model-option-label">{descriptor.label}</span>
                  <div className="kin-seg" role="radiogroup" aria-label={descriptor.label}>
                    {descriptor.options.map((option) => {
                      const active = getDescriptorStringValue(descriptor) === option.id;
                      return (
                        <button
                          key={option.id}
                          type="button"
                          role="radio"
                          aria-checked={active}
                          title={option.isDefault ? `${option.label} (default)` : undefined}
                          className="model-trait-row kin-seg-item"
                          onClick={() => setTrait(descriptor.id, option.id)}
                        >
                          {option.label}
                        </button>
                      );
                    })}
                  </div>
                </div>
              ))}
              {booleanDescriptors.map((descriptor) => (
                <div key={descriptor.id} className="model-switch kin-model-option">
                  <span className="kin-model-option-label">{descriptor.label}</span>
                  <Switch
                    checked={descriptor.currentValue === true}
                    onChange={(checked) => setTrait(descriptor.id, checked)}
                    label={descriptor.label}
                  />
                </div>
              ))}
            </ModalFooter>
          )}
        </>
      )}
      {flow && <ProviderFlowDialog providerId={flow.id} kind={flow.kind} onClose={() => setFlow(null)} />}
    </Modal>
  );
}
