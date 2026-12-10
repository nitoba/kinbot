// "Connect an AI account" ("35 · First run · Account"): Claude and ChatGPT first, as two big cards; every other account T3
// knows waits behind "Other accounts", which opens by itself when one of them is connected or busy. Each card and row has
// the same states and buttons as the list in Settings (ProvidersList.tsx).
import { clsx } from "clsx";
import { useRef, useState, type PointerEvent } from "react";
import { ChevronDownIcon, CircleCheckIcon, InfoIcon } from "../../icons";
import { fmt, t } from "../../lib/i18n";
import { useProviders, useWatchProviders } from "../../lib/kinbot/providers";
import { canRun, isActive, percentOf, rowOf, type FlowKind, type ProviderInfo } from "../../lib/kinbot/providersModel";
import { useApp } from "../../store";
import { ProviderInstanceIcon } from "../ProviderInstanceIcon";
import { Pill, Spinner } from "../ui";
import { StepFrame, useStep } from "./OnboardingParts";
import { ProviderFlowDialog } from "./ProviderFlow";
import { isSlow, providerText, ProvidersList, useSlowClock } from "./ProvidersList";

/** The two most people already pay for, in the order the page shows them, with the colour of their card. */
const FIRST: readonly { id: string; tint: string }[] = [
  { id: "claudeAgent", tint: "#e07a4f" },
  { id: "codex", tint: "#2fc59a" },
];

export function ProvidersStep() {
  const step = useStep();
  const { connected, providersKnown } = step.live;
  useWatchProviders();
  const list = useProviders((state) => state.list);
  const models = useApp((state) => state.providers);
  const [flow, setFlow] = useState<{ id: string; kind: FlowKind } | null>(null);
  const now = useSlowClock(true);
  const first = FIRST.flatMap(({ id, tint }) => {
    const provider = list?.find((entry) => entry.id === id);
    return provider ? [{ provider, tint }] : [];
  });
  const others = list?.filter((provider) => !FIRST.some(({ id }) => id === provider.id)) ?? [];
  // Hovering a provider, or "Skip this step", is something the crew watches.
  const row = useRef(-1);
  const over = (event: PointerEvent<HTMLElement>) => {
    const target = (event.target as HTMLElement).closest<HTMLElement>("[data-provider]");
    if (!target) return;
    const index = [...(target.parentElement?.children ?? [])].indexOf(target);
    if (index === row.current) return;
    row.current = index;
    step.send({ type: "hover-row", row: index });
  };
  const count = connected.length;
  return (
    <StepFrame
      step="providers"
      footer={{
        back: true,
        secondary: {
          label: t("onboarding.providers.skip"),
          onClick: () => step.skip("providers", t("onboarding.providers.skipNote")),
        },
        note:
          count > 0 ? (
            <span data-tone="good">{t("onboarding.providers.connectedNote", { count })}</span>
          ) : (
            t("onboarding.providers.connectOne")
          ),
        primary: {
          label: t("onboarding.continue"),
          onClick: () => step.next("providers"),
          disabled: !providersKnown || count === 0,
        },
      }}
    >
      <div onPointerOver={over} onPointerLeave={() => (row.current = -1)}>
        {first.length === 0 ? (
          // Loading, an error, or a T3 that offers neither of the two: the whole list says which.
          <div className="kin-ob-list">
            <ProvidersList guide />
          </div>
        ) : (
          <>
            <div className="kin-ob-accounts" data-count={first.length}>
              {first.map(({ provider, tint }) => (
                <Account
                  key={provider.id}
                  provider={provider}
                  tint={tint}
                  models={models.find((entry) => entry.instanceId === provider.id)?.models.length || null}
                  slow={isSlow(provider, now)}
                  onOpen={(kind) => setFlow({ id: provider.id, kind })}
                />
              ))}
            </div>
            {others.length > 0 && <Others providers={others} />}
          </>
        )}
      </div>
      <p className="kin-ob-hint">
        <InfoIcon size={14} aria-hidden="true" /> {t("onboarding.providers.hint")}
      </p>
      {flow && <ProviderFlowDialog providerId={flow.id} kind={flow.kind} onClose={() => setFlow(null)} />}
    </StepFrame>
  );
}

function Account({
  provider,
  tint,
  models,
  slow,
  onOpen,
}: {
  provider: ProviderInfo;
  tint: string;
  models: number | null;
  /** The install has run long enough to say it is still working. */
  slow: boolean;
  onOpen: (kind: FlowKind) => void;
}) {
  const row = rowOf(provider);
  const ready = canRun(provider);
  const failed = provider.task?.phase === "failed";
  const installing = provider.task?.kind === "install" && isActive(provider.task);
  const percent = installing ? percentOf(provider.task?.progress ?? null) : null;
  const text = providerText(provider, models, true);
  return (
    <div
      data-provider={provider.id}
      data-status={row.status}
      data-failed={failed || undefined}
      data-ready={ready || undefined}
      className="kin-ob-account"
      style={{ ["--tint" as string]: tint }}
    >
      <div className="flex min-w-0 items-center gap-3">
        <span className="kin-ob-account-tile" aria-hidden="true">
          <ProviderInstanceIcon
            driver={provider.driver}
            displayName={provider.name}
            className="size-6"
            iconClassName="size-6"
          />
        </span>
        <div className="min-w-0 flex-1">
          <div className="overflow-hidden text-[17px] leading-6 font-semibold text-ellipsis whitespace-nowrap">
            {provider.name}
          </div>
          {text && (
            <div
              className={clsx("truncate text-[13px]", failed ? "text-danger-text" : "text-text-subtle")}
              title={text}
            >
              {text}
            </div>
          )}
        </div>
      </div>
      {installing && percent !== null && (
        <div
          className="kin-ob-bar"
          role="progressbar"
          aria-label={t("onboarding.account.installing", { name: provider.name })}
          aria-valuenow={percent}
        >
          <span style={{ transform: `scaleX(${percent / 100})` }} />
        </div>
      )}
      {installing && slow && <p className="kin-swap text-[12.5px] text-text-subtle">{t("provider.slow")}</p>}
      {row.action ? (
        <Pill
          variant="soft"
          className="kin-ob-account-action"
          aria-label={`${row.action.label} ${provider.name}`}
          onClick={() => onOpen(row.action!.kind)}
        >
          {isActive(provider.task) && <Spinner size={14} />}
          {row.action.label}
        </Pill>
      ) : (
        <span
          key={row.label}
          className="kin-swap kin-ob-account-state"
          data-tone={ready ? "good" : undefined}
          title={row.label}
        >
          {ready && <CircleCheckIcon size={15} aria-hidden="true" />}
          {ready ? t("onboarding.account.connected") : row.label}
        </span>
      )}
    </div>
  );
}

function Others({ providers }: { providers: ProviderInfo[] }) {
  const busy = providers.some((provider) => canRun(provider) || provider.task);
  const [opened, setOpened] = useState<boolean | null>(null);
  return (
    <details className="kin-ob-others" open={opened ?? busy}>
      <summary
        onClick={(event) => {
          event.preventDefault();
          setOpened(!(opened ?? busy));
        }}
      >
        <span className="kin-ob-others-icons" aria-hidden="true">
          {providers.slice(0, 3).map((provider) => (
            <span key={provider.id}>
              <ProviderInstanceIcon
                driver={provider.driver}
                displayName={provider.name}
                className="size-4"
                iconClassName="size-4"
              />
            </span>
          ))}
        </span>
        <span className="min-w-0 flex-1">
          <span className="block text-[14.5px] font-medium">{t("onboarding.account.others")}</span>
          <span className="block truncate text-[13px] text-text-subtle">
            {fmt.list(providers.map((provider) => provider.name))}
          </span>
        </span>
        <ChevronDownIcon size={17} aria-hidden="true" className="kin-ob-others-chevron" />
      </summary>
      <div className="kin-ob-list">
        <ProvidersList guide only={(id) => providers.some((provider) => provider.id === id)} />
      </div>
    </details>
  );
}
