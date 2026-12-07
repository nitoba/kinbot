// fork: what "New bot" says when no provider can run a bot yet (docs/design/ROUND-APP.md, R3): which providers could,
// and the button for each ("Sign in", "Install"). The flow opens in a dialog above the form; when a sign-in ends the
// form's model fills in by itself (NewBot.tsx).
import { useState } from "react";
import { useProviders, useWatchProviders } from "../../lib/fork/providers";
import { lockedProviders, rowOf, type FlowKind } from "../../lib/fork/providersModel";
import { ProviderInstanceIcon } from "../ProviderInstanceIcon";
import { Pill } from "../ui";
import { ProviderFlowDialog } from "./ProviderFlow";

export function ProviderNeeds() {
  useWatchProviders();
  const states = useProviders((state) => state.list);
  const [flow, setFlow] = useState<{ id: string; kind: FlowKind } | null>(null);
  const locked = lockedProviders(states);
  return (
    <div
      role="group"
      aria-label="No provider is ready"
      className="kin-swap flex flex-col gap-2.5 rounded-xl border border-line bg-warn-bg/40 p-3"
    >
      <p className="text-[13px] leading-relaxed">
        {states
          ? locked.length > 0
            ? "No provider is ready yet. Sign in to one, and this bot can start."
            : "No provider is ready. Turn one on in T3 Code, then come back."
          : "Checking your providers…"}
      </p>
      {locked.map((provider) => {
        const action = rowOf(provider).action;
        const kind = action?.kind ?? "sign-in";
        return (
          <div key={provider.id} data-needs={provider.id} className="flex min-h-9 items-center gap-2.5">
            <span className="kin-model-chip">
              <ProviderInstanceIcon
                driver={provider.driver}
                displayName={provider.name}
                className="size-4"
                iconClassName="size-4"
              />
            </span>
            <span className="min-w-0 flex-1 truncate text-[13.5px]">{provider.name}</span>
            <Pill variant="soft" className="max-md:h-11 max-md:px-4" onClick={() => setFlow({ id: provider.id, kind })}>
              {kind === "install" ? "Install" : "Sign in"}
            </Pill>
          </div>
        );
      })}
      {flow && <ProviderFlowDialog providerId={flow.id} kind={flow.kind} onClose={() => setFlow(null)} />}
    </div>
  );
}
