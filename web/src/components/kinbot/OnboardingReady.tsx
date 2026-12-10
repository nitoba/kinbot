// The last step ("35 · First run · Ready"): a celebration, three first requests to send to the new bot with one tap, and
// "Say hi". What was set up and what was skipped is under "What's set up". A request is sent only when its card is pressed.
import { useState, type CSSProperties } from "react";
import {
  ArrowRightIcon,
  CalendarDaysIcon,
  CheckIcon,
  ChevronDownIcon,
  MailIcon,
  MessageCircleIcon,
  MinusIcon,
  PlaneIcon,
} from "../../icons";
import { t } from "../../lib/i18n";
import { askBot } from "../../lib/kinbot/homeActions";
import { onboard } from "../../lib/kinbot/onboarding";
import { summaryOf } from "../../lib/kinbot/onboardingModel";
import { useProviders } from "../../lib/kinbot/providers";
import { statusOf } from "../../lib/kinbot/providersModel";
import type { Bot } from "../../lib/types";
import { openHome, select, toast, useApp } from "../../store";
import { modelDisplayName } from "../ModelPicker";
import { Spinner } from "../ui";
import { Card, StepFrame, useStep } from "./OnboardingParts";

const REQUESTS = [
  { id: "week", icon: CalendarDaysIcon, tint: "#3b8cff" },
  { id: "mail", icon: MailIcon, tint: "#ef5350" },
  { id: "trip", icon: PlaneIcon, tint: "#9b6bff" },
] as const;

/** Eight bits of paper, once. Decoration: gone under reduced motion. */
function Confetti() {
  return (
    <span className="kin-ob-confetti" aria-hidden="true">
      {Array.from({ length: 8 }, (_, index) => (
        <i key={index} style={{ "--i": index } as CSSProperties} />
      ))}
    </span>
  );
}

function Requests({ bot, finish }: { bot: Bot; finish: () => void }) {
  const [sending, setSending] = useState<string | null>(null);
  const ask = async (id: (typeof REQUESTS)[number]["id"]) => {
    setSending(id);
    try {
      // askBot opens the new chat only from Home. The chat is made first: if it can't be, the person stays here with the cards.
      openHome();
      await askBot(bot, t(`onboarding.ready.request.${id}.message`), []);
      finish();
    } catch (error) {
      toast(error instanceof Error ? error.message : t("home.ask.failed", { bot: bot.name }));
      setSending(null);
    }
  };
  return (
    <ul className="kin-ob-requests">
      {REQUESTS.map(({ id, icon: Icon, tint }) => (
        <li key={id}>
          <button
            type="button"
            data-request={id}
            disabled={sending !== null}
            aria-busy={sending === id || undefined}
            onClick={() => void ask(id)}
            style={{ ["--tint" as string]: tint }}
          >
            <span className="kin-ob-request-tile" aria-hidden="true">
              {sending === id ? <Spinner size={16} /> : <Icon size={20} />}
            </span>
            <b>{t(`onboarding.ready.request.${id}.title`)}</b>
            <span>{t(`onboarding.ready.request.${id}.text`)}</span>
            <em>
              {t("onboarding.ready.ask", { name: bot.name })} <ArrowRightIcon size={14} aria-hidden="true" />
            </em>
          </button>
        </li>
      ))}
    </ul>
  );
}

export function ReadyStep() {
  const step = useStep();
  const { state, live } = step;
  // The bot this guide made; with none (Set up again on an install that has bots) the main bot is the one to say hi to.
  const bot = useApp((s) =>
    state.botSlug ? s.bots[state.botSlug] : Object.values(s.bots).find((entry) => entry.primary),
  );
  const person = useApp((s) => s.settings?.userName?.trim());
  const providers = useApp((s) => s.providers);
  const list = useProviders((s) => s.list);
  const connectedProvider = list?.find((provider) => statusOf(provider) === "connected");
  const rows = summaryOf(
    state,
    { ...live, botName: bot?.name ?? null },
    {
      account: connectedProvider?.account?.email ?? connectedProvider?.account?.label ?? null,
      botRole: bot?.label || null,
      botModel: bot?.model ? modelDisplayName(bot.model, providers) : null,
    },
  );
  // The page asks the crew to celebrate when it gets here.
  const name = bot?.name ?? null;
  // T3 made the bot but never started its conversation (the dialog toasts the same): there is no chat to say hi in.
  const chatless = bot?.mainThreadId === null;
  const finish = () => {
    step.send({ type: "click" });
    void onboard({ op: "finish" });
  };
  const sayHi = () => {
    finish();
    if (bot && !chatless) select(bot.slug);
    else openHome();
  };
  return (
    <StepFrame
      step="ready"
      eyebrow={t("onboarding.ready.eyebrow")}
      heading={person ? t("onboarding.ready.title", { name: person }) : undefined}
      lede={
        name
          ? chatless
            ? t("onboarding.ready.chatless", { name })
            : t("onboarding.ready.waiting", { name })
          : t("onboarding.ready.noBot")
      }
      footer={{
        note: t("onboarding.ready.note"),
        primary: {
          label: name && !chatless ? t("onboarding.ready.hi", { name }) : t("onboarding.ready.home"),
          onClick: sayHi,
          icon: name && !chatless ? <MessageCircleIcon size={15} aria-hidden="true" /> : undefined,
          arrow: !name || chatless,
        },
      }}
    >
      <Confetti />
      {chatless && (
        <Card tone="warn" className="kin-ob-warn-chat">
          <p className="kin-ob-card-title">{t("onboarding.ready.warn", { name: name ?? "" })}</p>
          <p className="kin-ob-card-text">{t("onboarding.ready.warnText")}</p>
        </Card>
      )}
      {bot?.projectId && !chatless && <Requests bot={bot} finish={finish} />}
      <details className="kin-ob-recap">
        <summary>
          {t("onboarding.ready.summary")} <ChevronDownIcon size={14} aria-hidden="true" />
        </summary>
        <Card className="kin-ob-summary" aria-label={t("onboarding.ready.summary")}>
          {rows.map((row) => (
            <div key={row.id} className="kin-ob-sumrow" data-status={row.status}>
              {row.status === "done" ? (
                <CheckIcon size={14} aria-hidden="true" />
              ) : (
                <MinusIcon size={14} aria-hidden="true" />
              )}
              <b>{row.name}</b>
              <span>{row.text}</span>
            </div>
          ))}
        </Card>
      </details>
    </StepFrame>
  );
}
