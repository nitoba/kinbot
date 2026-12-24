// Settings › Usage and limits › Reserve model (#423, board wQHxQ and the states in kRZJr): the switch, where bots go on when each
// plan runs out, at which percent, and how many bots have a rule of their own. Off, or with one account only, it says what
// happens and what to do, instead of rows that do nothing.
import { useState } from "react";
import type { PlanProvider } from "../../../../shared/reserve.mts";
import { ArrowLeftRightIcon, ChevronDownIcon, CpuIcon, PlugIcon, UnplugIcon } from "../../icons";
import { t } from "../../lib/i18n";
import { modelName } from "../../../../shared/reserve.mts";
import { loadReserve, saveReserve, usePlans, useReserve } from "../../lib/kinbot/reserve";
import { accountsOf, planLine, planName, plansOf } from "../../lib/kinbot/reserveModel";
import { useFieldSave } from "./useFieldSave";
import { openSettings, useApp } from "../../store";
import type { Bot } from "../../lib/types";
import { Avatar } from "../Avatar";
import { Modal, Pill } from "../ui";
import { BoneRows, ErrorNote, Row, Rows, Section, Tile } from "./finish";
import { ProviderFlowDialog } from "./ProviderFlow";
import { BotReserveSheet, botRule } from "./ReserveBot";
import { AtChoices, StateCard } from "./ReserveParts";
import { ReservePick } from "./ReservePick";
import { Setting, SwitchSetting, Target } from "./SettingRows";

const HUES: Record<string, string> = { claudeAgent: "#e8824a", codex: "#22c58b" };

// The model the bots of this plan are on: it can't be its own reserve.
const usualModel = (plan: PlanProvider) => {
  const { bots, threads } = useApp.getState();
  const models = Object.values(bots).map(
    (bot) => (bot.mainThreadId && threads[bot.mainThreadId]?.modelSelection) || bot.model,
  );
  return models.find((model) => model?.instanceId === plan.instanceId) ?? null;
};

function PlanRow({
  plan,
  plans,
  onChoose,
  onSignIn,
}: {
  plan: PlanProvider;
  plans: readonly PlanProvider[];
  onChoose: () => void;
  onSignIn: (id: string) => void;
}) {
  const { settings, isolated } = useReserve((state) => state.view)!;
  const choice = settings.plans[plan.instanceId];
  const line = planLine(plan, choice, plans, { isolated, at: settings.at });
  const name = planName(plan, plan.instanceId);
  return (
    <Row
      data-reserve-plan={plan.instanceId}
      lead={
        <Tile tint={HUES[plan.driver ?? ""] ?? "var(--action)"}>
          {line.tone === "danger" ? <UnplugIcon size={19} /> : <CpuIcon size={19} />}
        </Tile>
      }
      title={t("reserve.when", { plan: name })}
      detail={line.text}
      detailTone={line.tone}
      end={
        <span className="rsv-row-end">
          {line.fix === "sign-in" && choice && (
            <Pill variant="soft" onClick={() => onSignIn(choice.model.instanceId)}>
              {t("reserve.signIn")}
            </Pill>
          )}
          <button type="button" className="rsv-model" aria-haspopup="dialog" onClick={onChoose}>
            {choice && <CpuIcon size={16} aria-hidden="true" />}
            <span>{choice ? modelName(plans, choice.model) : t("reserve.choose")}</span>
            <ChevronDownIcon size={14} aria-hidden="true" />
          </button>
        </span>
      }
    />
  );
}

/** Every bot with what it does when the plan runs out; one opens its own choice. */
function BotsSheet({
  bots,
  plans,
  onClose,
}: {
  bots: readonly Bot[];
  plans: readonly PlanProvider[];
  onClose: () => void;
}) {
  const [open, setOpen] = useState<Bot | null>(null);
  const settings = useReserve((state) => state.view)!.settings;
  return (
    <>
      <Modal onClose={onClose} title={t("reserve.bots.title")} className="rsv-sheet w-full sm:w-[520px]">
        <div className="rsv-body">
          <Rows>
            {bots.map((bot) => (
              <Row
                key={bot.slug}
                data-bot={bot.slug}
                lead={<Avatar shape={bot.shape} color={bot.color} picture={bot.avatarImage} size={38} />}
                title={bot.name}
                detail={botRule(bot, settings, plans).line}
                onClick={() => setOpen(bot)}
              />
            ))}
          </Rows>
        </div>
      </Modal>
      {open && <BotReserveSheet bot={open} onClose={() => setOpen(null)} />}
    </>
  );
}

export function ReserveSection() {
  const view = useReserve((state) => state.view);
  const error = useReserve((state) => state.error);
  const plans = usePlans();
  const roster = useApp((state) => state.bots);
  const [picking, setPicking] = useState<PlanProvider | null>(null);
  const [listing, setListing] = useState(false);
  const [signingIn, setSigningIn] = useState<string | null>(null);
  const [anyway, setAnyway] = useState(false);
  const atSave = useFieldSave();

  const body = () => {
    if (!view)
      return error ? (
        <ErrorNote title={t("reserve.failed")} onRetry={() => void loadReserve()}>
          {error}
        </ErrorNote>
      ) : (
        <BoneRows rows={4} lead="tile" end={120} />
      );
    if (!plans) return <BoneRows rows={4} lead="tile" end={120} />;
    const { settings } = view;
    const listed = plansOf(plans, settings);
    const chosen = Object.keys(settings.plans).length > 0;
    const accounts = accountsOf(plans);
    if (!chosen && !settings.on && !Object.keys(settings.bots).length) {
      if (accounts.length < 2 && !anyway)
        return (
          <StateCard
            state="one-account"
            icon={<PlugIcon size={20} />}
            title={t("reserve.one.title")}
            actions={
              <>
                <Pill onClick={() => openSettings("models")}>{t("reserve.one.connect")}</Pill>
                {listed[0] && (
                  <Pill
                    variant="soft"
                    onClick={() => {
                      setAnyway(true);
                      setPicking(listed[0]!);
                    }}
                  >
                    {t("reserve.one.anyway")}
                  </Pill>
                )}
              </>
            }
          >
            {t("reserve.one.text")}
          </StateCard>
        );
      return (
        <StateCard
          state="off"
          icon={<ArrowLeftRightIcon size={20} />}
          title={t("reserve.off.title")}
          actions={listed[0] && <Pill onClick={() => setPicking(listed[0]!)}>{t("reserve.off.action")}</Pill>}
        >
          {t("reserve.off.text")}
        </StateCard>
      );
    }
    const bots = Object.values(roster).filter((bot) => !bot.hidden);
    const counted = { own: 0, never: 0 };
    for (const bot of bots) {
      const mode = settings.bots[bot.slug]?.mode;
      if (mode) counted[mode] += 1;
    }
    return (
      <div className="kf-rows settings-card rsv-card" data-on={settings.on || undefined}>
        <SwitchSetting
          id="usage.reserve"
          label={t("reserve.row.auto")}
          checked={settings.on}
          save={(on) => saveReserve({ on })}
        />
        {listed.map((plan) => (
          <PlanRow
            key={plan.instanceId}
            plan={plan}
            plans={plans}
            onChoose={() => setPicking(plan)}
            onSignIn={setSigningIn}
          />
        ))}
        <Setting id="usage.reserveAt" field={atSave}>
          <AtChoices
            value={settings.at}
            busy={atSave.state.kind === "saving"}
            onChange={(at) => void atSave.run(() => saveReserve({ at }))}
          />
        </Setting>
        {bots.length > 0 && (
          <Setting
            id="usage.reserveBots"
            detail={t("reserve.bots.count", { follow: bots.length - counted.own - counted.never, ...counted })}
          >
            <Pill variant="soft" onClick={() => setListing(true)}>
              {t("reserve.bots.see")}
            </Pill>
          </Setting>
        )}
        {listing && <BotsSheet bots={bots} plans={plans} onClose={() => setListing(false)} />}
      </div>
    );
  };

  return (
    <Target id="usage.reservePlans">
      <Section title={t("reserve.title")} hint={t("reserve.hint")}>
        {body()}
      </Section>
      {picking && view && plans && (
        <ReservePick
          target={{ plan: picking, model: usualModel(picking) }}
          settings={view.settings}
          plans={plans}
          isolated={view.isolated}
          onClose={() => setPicking(null)}
        />
      )}
      {signingIn && <ProviderFlowDialog providerId={signingIn} kind="sign-in" onClose={() => setSigningIn(null)} />}
    </Target>
  );
}
