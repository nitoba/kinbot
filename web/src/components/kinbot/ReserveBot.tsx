// What one bot does when its plan runs out (#423): use the plan's reserve, a model of its own, or never switch and wait. The
// same sheet opens from Settings and from the bot's Details.
import { useState } from "react";
import {
  choiceFor,
  modelName,
  type BotReserve,
  type PlanProvider,
  type ReserveSettings,
  type ReserveView,
} from "../../../../shared/reserve.mts";
import { ArrowLeftRightIcon, CalendarClockIcon, CpuIcon, HourglassIcon, ShieldCheckIcon } from "../../icons";
import { t } from "../../lib/i18n";
import { botTokens } from "../../lib/kinbot/botTokens";
import { chatModelFrom, scheduleText } from "../../lib/routines";
import { saveReserve, usePlans, useReserve } from "../../lib/kinbot/reserve";
import { planName } from "../../lib/kinbot/reserveModel";
import type { Bot, ModelSelection } from "../../lib/types";
import { toast, useApp } from "../../store";
import { Avatar } from "../Avatar";
import { Modal } from "../ui";
import { Row, Rows, Tile } from "./finish";
import { Choice, ReservePick } from "./ReservePick";

/** The model the bot runs on when it isn't on its reserve. */
function useBotModel(bot: Bot): ModelSelection | null {
  const shell = useApp((state) => (bot.mainThreadId ? state.threads[bot.mainThreadId] : undefined));
  const project = useApp((state) => (bot.projectId ? state.projects[bot.projectId] : undefined));
  const away = useReserve((state) => (bot.mainThreadId ? state.view?.threads[bot.mainThreadId]?.on?.from : undefined));
  return away ?? chatModelFrom(bot, shell, project);
}

/** One line on what a bot does, and the choice it follows. */
export function botRule(
  bot: Bot,
  settings: ReserveSettings,
  plans: readonly PlanProvider[],
  instanceId = bot.model?.instanceId,
) {
  const mode = settings.bots[bot.slug]?.mode ?? "follow";
  if (mode === "never") return { mode, line: t("reserve.bot.never") } as const;
  const choice = instanceId ? choiceFor(settings, bot.slug, instanceId) : null;
  if (!choice || choice === "never")
    return { mode, line: t(mode === "own" ? "reserve.bot.own" : "reserve.bot.follow") } as const;
  const model = modelName(plans, choice.model);
  const line =
    settings.at === 100
      ? t("reserve.bot.followEnd", { model })
      : t("reserve.bot.followAt", { model, percent: settings.at });
  return { mode, line } as const;
}

export function BotReserveSheet({ bot, onClose }: { bot: Bot; onClose: () => void }) {
  const view = useReserve((state) => state.view);
  const plans = usePlans() ?? [];
  const model = useBotModel(bot);
  const tasks = useApp((state) => state.tasks);
  const [picking, setPicking] = useState(false);
  const [saving, setSaving] = useState(false);
  if (!view) return null;
  const { settings, covered } = view;
  const own = settings.bots[bot.slug] as BotReserve | undefined;
  const mode = own?.mode ?? "follow";
  const from = plans.find((plan) => plan.instanceId === model?.instanceId);
  const plan = planName(from, model?.instanceId ?? "");
  const followed = model ? settings.plans[model.instanceId] : undefined;
  const at = (name: string) =>
    settings.at === 100
      ? t("reserve.bot.followEnd", { model: name })
      : t("reserve.bot.followAt", { model: name, percent: settings.at });
  const waiting = tasks.filter(
    (task) => task.enabled && !task.environmentId && !!bot.projectId && task.projectId === bot.projectId,
  );

  const save = async (rule: null | { mode: "never" }) => {
    setSaving(true);
    await saveReserve({ bots: { [bot.slug]: rule } }).catch(() => toast(t("reserve.refused")));
    setSaving(false);
  };
  return (
    <>
      <Modal
        onClose={onClose}
        title={
          <span className="rsv-bot-head">
            <Avatar shape={bot.shape} color={bot.color} picture={bot.avatarImage} size={32} />
            <span>
              {t("reserve.bot.title")}
              <small>{bot.name}</small>
            </span>
          </span>
        }
        label={t("reserve.bot.title")}
        className="rsv-sheet w-full sm:w-[480px]"
      >
        <div className="rsv-body" style={botTokens(bot.color)} data-bot-colour="" aria-busy={saving || undefined}>
          <h3 className="rsv-label">{t("reserve.bot.what", { bot: bot.name })}</h3>
          <div role="radiogroup" aria-label={t("reserve.bot.what", { bot: bot.name })} className="rsv-choices">
            <Choice
              name={t("reserve.bot.follow")}
              line={
                !settings.on
                  ? t("reserve.bot.followOff")
                  : followed
                    ? at(modelName(plans, followed.model))
                    : t("reserve.bot.followNone")
              }
              icon={<ArrowLeftRightIcon size={20} />}
              tint="#4a9eea"
              checked={mode === "follow"}
              onPick={() => void save(null)}
            />
            <Choice
              name={t("reserve.bot.own")}
              line={
                own?.mode === "own"
                  ? at(modelName(plans, own.choice.model))
                  : t("reserve.bot.ownHint", { bot: bot.name })
              }
              icon={<CpuIcon size={20} />}
              tint="#a07be8"
              checked={mode === "own"}
              onPick={() => setPicking(true)}
            />
            <Choice
              name={t("reserve.bot.never")}
              line={t("reserve.bot.neverHint", { bot: bot.name })}
              icon={<HourglassIcon size={20} />}
              tint="warn"
              checked={mode === "never"}
              onPick={() => void save({ mode: "never" })}
            />
          </div>
          {mode === "never" && plan && (
            <p className="rsv-note kin-swap" data-reserve-note="privacy">
              <ShieldCheckIcon size={18} aria-hidden="true" />
              <span>{t("reserve.bot.privacy", { bot: bot.name, plan })}</span>
            </p>
          )}
          {mode === "never" && waiting.length > 0 && (
            <>
              <h3 className="rsv-label">{t("reserve.bot.waits")}</h3>
              <Rows>
                {waiting.map((task) => (
                  <Row
                    key={task.id}
                    lead={
                      <Tile>
                        <CalendarClockIcon size={19} />
                      </Tile>
                    }
                    title={task.title}
                    detail={t("reserve.bot.routine", { when: scheduleText(task) })}
                  />
                ))}
              </Rows>
            </>
          )}
        </div>
      </Modal>
      {picking && (
        <ReservePick
          target={{ bot, from, model }}
          settings={settings}
          plans={plans}
          covered={covered}
          onClose={() => setPicking(false)}
        />
      )}
    </>
  );
}

/** The row in a bot's Details that says its rule and opens the sheet. The server's owner's, like the setting itself. */
export function BotReserveRow({ bot }: { bot: Bot }) {
  const view = useReserve((state) => state.view);
  // The accounts are only asked for when there is a rule to say.
  return view && (view.settings.on || view.settings.bots[bot.slug]) ? <RuleRow bot={bot} view={view} /> : null;
}
function RuleRow({ bot, view }: { bot: Bot; view: ReserveView }) {
  const plans = usePlans();
  const model = useBotModel(bot);
  const [open, setOpen] = useState(false);
  if (!plans) return null;
  const { mode, line } = botRule(bot, view.settings, plans, model?.instanceId);
  return (
    <>
      <Rows className="mt-2">
        <Row
          data-reserve-bot={mode}
          lead={<Tile>{mode === "never" ? <HourglassIcon size={19} /> : <ArrowLeftRightIcon size={19} />}</Tile>}
          title={t("reserve.bot.title")}
          detail={line}
          onClick={() => setOpen(true)}
        />
      </Rows>
      {open && <BotReserveSheet bot={bot} onClose={() => setOpen(false)} />}
    </>
  );
}
