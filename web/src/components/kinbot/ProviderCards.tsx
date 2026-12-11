// "Your accounts" in Settings → Models (board "34 · Settings · Models"): one card per AI account, with what is left of its plan
// when T3 reports it and the button that fixes it when it is signed out. Accounts that aren't set up on this computer (not
// installed, or off) wait behind "Add account". The states, the buttons and the sign-in flow are the ones of ProvidersList.
import { clsx } from "clsx";
import { useState } from "react";
import { PlusIcon } from "../../icons";
import { t } from "../../lib/i18n";
import { loadProviderStates, useProviders, useWatchProviders } from "../../lib/kinbot/providers";
import { rowOf, type FlowKind, type ProviderInfo } from "../../lib/kinbot/providersModel";
import { QUOTA_WARN_PERCENT, type QuotaRow } from "../../lib/kinbot/quota";
import { useApp } from "../../store";
import { ProviderInstanceIcon } from "../ProviderInstanceIcon";
import { Pill } from "../ui";
import { Bone, BoneCards, Card, ErrorNote, Loading, Meter, SectionHead, Tile, useRemembered } from "./finish";
import { renewalText } from "./HomeUsage";
import { ProviderFlowDialog } from "./ProviderFlow";
import { useQuotaRows } from "./QuotaRings";

/** The colour an account's card wears in its corner, by what runs it. Others are neutral. */
const TINT: Record<string, string> = {
  claudeAgent: "#e07a4f",
  codex: "#2fc59a",
  antigravity: "#3b8cff",
  gemini: "#3b8cff",
  opencode: "#8f6bff",
  cursor: "#9aa0a6",
};

/** An account set up here: signed in, or one sign-in away, or being installed right now. The rest are "Add account". */
const isHere = (provider: ProviderInfo) => {
  const status = rowOf(provider).status;
  return status === "connected" || status === "ready" || status === "needs-sign-in" || !!provider.task;
};

export function ProviderCards() {
  useWatchProviders();
  const list = useProviders((state) => state.list);
  const error = useProviders((state) => state.error);
  const models = useApp((state) => state.providers);
  const { rows: quota, failed: quotaFailed } = useQuotaRows();
  const [adding, setAdding] = useState(false);
  const [flow, setFlow] = useState<{ id: string; kind: FlowKind } | null>(null);
  const here = list?.filter(isHere) ?? [];
  const others = list?.filter((provider) => !isHere(provider)) ?? [];
  // One main button on the page: the first account that waits for a sign-in. The others' are quieter.
  const firstOut = here.find((provider) => rowOf(provider).status === "needs-sign-in")?.id;
  // With nothing set up there is nothing to hide the others behind.
  const open = adding || here.length === 0;
  const card = (provider: ProviderInfo) => (
    <AccountCard
      key={provider.id}
      provider={provider}
      models={models.find((entry) => entry.instanceId === provider.id)?.models.length ?? 0}
      quota={quota?.find((row) => row.id === provider.id)}
      checking={!quota && !quotaFailed}
      main={provider.id === firstOut}
      onOpen={(kind) => setFlow({ id: provider.id, kind })}
    />
  );
  const count = useRemembered("models.accounts", list ? here.length : undefined, 2);
  const grid = "grid grid-cols-[repeat(auto-fill,minmax(min(100%,280px),1fr))] gap-3";
  return (
    <div>
      <SectionHead
        title={t("models.accounts")}
        action={
          here.length > 0 &&
          others.length > 0 && (
            <Pill
              variant="tonal"
              data-add-account
              aria-expanded={adding}
              onClick={() => setAdding((was) => !was)}
              className="max-md:h-11"
            >
              <PlusIcon size={14} aria-hidden="true" className="kin-add-plus" data-open={adding || undefined} />
              {t("models.addAccount")}
            </Pill>
          )
        }
      />
      <Loading
        loading={!list && !error}
        label={t("provider.loading")}
        skeleton={<BoneCards count={Math.max(1, count)} className={grid} />}
      >
        {!list ? (
          <ErrorNote retry={t("provider.tryAgain")} onRetry={() => void loadProviderStates()}>
            {t("provider.readError", { error: error ?? "" })}
          </ErrorNote>
        ) : list.length === 0 ? (
          <p className="settings-card px-4 py-3.5 text-[13.5px] text-muted">{t("provider.none")}</p>
        ) : (
          <>
            {here.length > 0 && <div className={grid}>{here.map(card)}</div>}
            {open && others.length > 0 && (
              <div data-other-accounts className={clsx("kin-swap", grid, here.length > 0 && "mt-3")}>
                {others.map(card)}
              </div>
            )}
          </>
        )}
      </Loading>
      {flow && <ProviderFlowDialog providerId={flow.id} kind={flow.kind} onClose={() => setFlow(null)} />}
    </div>
  );
}

function AccountCard({
  provider,
  models,
  quota,
  checking,
  main,
  onOpen,
}: {
  provider: ProviderInfo;
  models: number;
  quota: QuotaRow | undefined;
  /** What is left of the plan isn't known yet: its place is held. */
  checking: boolean;
  /** Its button is the page's main one. */
  main: boolean;
  onOpen: (kind: FlowKind) => void;
}) {
  const row = rowOf(provider);
  const signedOut = row.status === "needs-sign-in";
  const usable = row.status === "connected" || row.status === "ready";
  const failed = provider.task?.phase === "failed";
  // The tightest window is the one that stops the bots first.
  const ring = usable ? (quota?.rings ?? []).toSorted((a, b) => b.percent - a.percent)[0] : undefined;
  // Why something failed comes first, signed out or not. A connected account says its plan and whose it is, so two
  // accounts of one provider can be told apart.
  const lines = failed
    ? [row.detail ?? row.label]
    : row.status === "connected"
      ? [...new Set([provider.account?.label, provider.account?.email].filter((line): line is string => !!line))]
      : [row.label];
  if (lines.length === 0) lines.push(row.label);
  return (
    <Card
      tint={TINT[provider.driver]}
      tone={signedOut || failed ? "warn" : undefined}
      data-provider={provider.id}
      data-status={row.status}
      className="kin-account min-w-0"
    >
      <div className="my-auto flex flex-wrap items-center gap-3.5">
        <Tile size={44} tint={TINT[provider.driver]}>
          <ProviderInstanceIcon
            driver={provider.driver}
            displayName={provider.name}
            className="size-[22px]"
            iconClassName="size-[22px]"
          />
        </Tile>
        <div className="min-w-0 flex-1 basis-24">
          <div className="truncate text-[15px] leading-5 font-semibold">{provider.name}</div>
          <div
            key={lines.join(" ")}
            data-account-line
            className={clsx(
              "kin-swap text-[12.5px] leading-[18px] wrap-anywhere",
              failed ? "text-danger-text" : signedOut ? "text-warn-text" : "text-muted",
            )}
          >
            {lines.map((line) => (
              <div key={line}>{line}</div>
            ))}
          </div>
        </div>
        {row.action && (
          <Pill
            variant={main ? "primary" : "soft"}
            className="max-md:h-11"
            aria-label={`${row.action.label} ${provider.name}`}
            onClick={() => onOpen(row.action!.kind)}
          >
            {row.action.label}
          </Pill>
        )}
      </div>
      {ring ? (
        <PlanMeter name={provider.name} percent={ring.percent} resetsAt={ring.resetsAt} />
      ) : usable && checking ? (
        <div className="shimmer-container flex h-8 items-center">
          <Bone width={96} height={10} radius={5} />
        </div>
      ) : usable && models > 0 ? (
        <p className="kin-swap flex h-8 items-center text-[12.5px] text-muted">
          {t("models.count", { count: models })}
        </p>
      ) : null}
    </Card>
  );
}

function PlanMeter({ name, percent, resetsAt }: { name: string; percent: number; resetsAt: string | null }) {
  // When the card appeared: "renews today at…" doesn't need a ticking clock.
  const [now] = useState(() => Date.now());
  const used = Math.round(Math.min(100, Math.max(0, percent)));
  const left = 100 - used;
  return (
    <Meter
      value={left}
      tone={used >= QUOTA_WARN_PERCENT ? "warn" : undefined}
      name={t("models.planOf", { name })}
      label={t("models.left", { percent: left })}
      end={resetsAt && renewalText(resetsAt, now)}
    />
  );
}
