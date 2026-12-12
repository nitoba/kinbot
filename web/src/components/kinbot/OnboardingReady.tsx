// The last step ("41 · First wave · What have you been putting off?", issue #287): one question, a box for the answer, four
// everyday ideas that fill it in, and "Start with <bot>", which opens the bot's first chat with that answer and ends the guide.
// "Skip" ends it too and goes to Home. Nothing is sent until the person presses Start.
import { useRef, useState } from "react";
import { ArrowRightIcon, CalendarDaysIcon, MailIcon, PlaneIcon, ReceiptIcon } from "../../icons";
import { t } from "../../lib/i18n";
import { askBot } from "../../lib/kinbot/homeActions";
import { onboard } from "../../lib/kinbot/onboarding";
import { openHome, toast, useApp } from "../../store";
import { Avatar } from "../Avatar";
import { Pill } from "../ui";
import { botColor } from "../../lib/character";
import { Card } from "./finish";
import { StepFrame, useStep } from "./OnboardingParts";

const IDEAS = [
  { id: "bills", icon: ReceiptIcon },
  { id: "dentist", icon: CalendarDaysIcon },
  { id: "bank", icon: MailIcon },
  { id: "trip", icon: PlaneIcon },
] as const;

/** How long an answer may be: a first message, not a document. */
const ANSWER_MAX = 2_000;

export function ReadyStep() {
  const step = useStep();
  const { state } = step;
  // The bot this guide made; with none (Set up again on an install that has bots) the main bot is the one to start with.
  const bot = useApp((s) =>
    state.botSlug ? s.bots[state.botSlug] : Object.values(s.bots).find((entry) => entry.primary),
  );
  const [answer, setAnswer] = useState("");
  const [sending, setSending] = useState(false);
  // One chat per answer: a second press in the same instant (a double click) finds it taken before the page redraws.
  const taken = useRef(false);
  // A bot T3 never gave a project can't open a chat: the step only says where to go.
  const canAsk = !!bot?.projectId;
  const finish = () => {
    step.send({ type: "click" });
    void onboard({ op: "finish" });
  };
  const skip = () => {
    finish();
    openHome();
  };
  const start = async () => {
    const text = answer.trim();
    if (!bot || !text || taken.current) return;
    taken.current = true;
    setSending(true);
    try {
      // askBot opens the new chat only from Home. The chat is made first: if it can't be, the person stays here with the answer.
      openHome();
      await askBot(bot, text, []);
      finish();
    } catch (error) {
      toast(error instanceof Error ? error.message : t("home.ask.failed", { bot: bot.name }));
      taken.current = false;
      setSending(false);
    }
  };
  return (
    <StepFrame
      step="ready"
      lede={canAsk ? t("onboarding.later.lede", { name: bot.name }) : t("onboarding.ready.noBot")}
      footer={{
        back: true,
        primary: canAsk
          ? { label: t("onboarding.later.skip"), onClick: skip, quiet: true, disabled: sending }
          : { label: t("onboarding.ready.home"), onClick: skip },
      }}
    >
      {canAsk && (
        <Card tint={botColor(bot.color)} className="kin-ob-later">
          <textarea
            className="kin-ob-later-box"
            aria-label={t("onboarding.later.label")}
            placeholder={t("onboarding.later.placeholder")}
            value={answer}
            maxLength={ANSWER_MAX}
            rows={3}
            disabled={sending}
            onChange={(event) => setAnswer(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) void start();
            }}
          />
          <p className="kin-ob-later-ideas">{t("onboarding.later.ideas")}</p>
          <div className="kin-ob-later-chips">
            {IDEAS.map(({ id, icon: Icon }) => {
              const text = t(`onboarding.later.idea.${id}.text`);
              return (
                <button
                  key={id}
                  type="button"
                  data-idea={id}
                  aria-pressed={answer === text}
                  disabled={sending}
                  onClick={() => setAnswer(text)}
                >
                  <Icon size={14} aria-hidden="true" />
                  {t(`onboarding.later.idea.${id}.label`)}
                </button>
              );
            })}
          </div>
          <div className="kin-ob-later-foot">
            <Avatar
              shape={bot.shape}
              color={bot.color}
              material={bot.material}
              picture={bot.avatarImage}
              size={26}
              state={sending ? "working" : answer.trim() ? "happy" : "idle"}
            />
            <span className="kin-ob-later-note">{t("onboarding.later.note", { name: bot.name })}</span>
            <Pill
              className="kin-ob-later-go"
              disabled={!answer.trim()}
              loading={sending}
              onClick={() => void start()}
              aria-label={t("onboarding.later.start", { name: bot.name })}
            >
              <ArrowRightIcon size={15} aria-hidden="true" />
              <span className="truncate">
                {sending ? t("onboarding.later.starting") : t("onboarding.later.start", { name: bot.name })}
              </span>
            </Pill>
          </div>
        </Card>
      )}
    </StepFrame>
  );
}
