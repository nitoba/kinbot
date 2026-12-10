// Step 3, "Meet your first bot" ("09 · Onboarding · First bot"). The "New bot" form, inline: the same draft, the same name
// rule and the same create call (useNewBotForm.ts), drawn on one page with the face, the name and what it helps with. With no AI
// account connected the step is locked and says what to do; with bots already there (Set up again) it offers to keep them.
import { t } from "../../lib/i18n";
import { LockIcon } from "../../icons";
import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { FullAccessConfirm } from "./AccessLevel";
import { ModelPicker, modelDisplayName } from "../ModelPicker";
import { Pill } from "../ui";
import { botTokens } from "../../lib/kinbot/botTokens";
import { roleLabel } from "../../lib/kinbot/newBot";
import { toast, useApp } from "../../store";
import { Card, StepFrame, useStep } from "./OnboardingParts";
import { FaceStep, PreviewCard } from "./NewBotFace";
import { RoleChips } from "./NewBotRole";
import { useNewBotForm } from "./useNewBotForm";

const changeLink = (open: () => void) => (
  <button type="button" className="kin-ob-link" onClick={open}>
    {t("onboarding.bot.change")}
  </button>
);

export function FirstBotStep() {
  const step = useStep();
  const bots = Object.values(useApp((state) => state.bots)).filter((bot) => !bot.hidden);
  // Decided once, when the step opens: creating the bot publishes it before the step is done, and "your bots are already here"
  // must never replace the form that is making this very bot.
  const [hadBots] = useState(() => Object.values(useApp.getState().bots).some((bot) => !bot.hidden));
  const [another, setAnother] = useState(false);
  const locked = step.live.providersKnown && step.live.connected.length === 0;
  if (locked) return <LockedBot />;
  if (hadBots && !step.state.botSlug && !another)
    return (
      <StepFrame
        step="bot"
        lede={t("onboarding.bot.have")}
        footer={{
          back: true,
          secondary: { label: t("onboarding.bot.makeAnother"), onClick: () => setAnother(true) },
          primary: { label: t("onboarding.continue"), onClick: () => step.next("bot") },
        }}
      >
        <Card className="kin-ob-existing">
          <p className="kin-ob-card-title">{t("onboarding.bot.already", { count: bots.length })}</p>
          <p className="kin-ob-card-text">{bots.map((bot) => bot.name).join(", ")}</p>
        </Card>
      </StepFrame>
    );
  return <Form />;
}

/** No AI account to think with: the step waits, and says how to fix it (wDD7r's locked sibling, "First bot · locked"). */
function LockedBot() {
  const step = useStep();
  return (
    <StepFrame
      step="bot"
      lede={t("onboarding.bot.lockedLede")}
      footer={{
        back: true,
        secondary: { label: t("onboarding.bot.skipToo"), onClick: () => step.skip("bot") },
        note: t("onboarding.bot.lockedNote"),
        primary: { label: t("onboarding.continue"), onClick: () => {}, disabled: true },
      }}
    >
      <Card tone="warn" className="kin-ob-locked">
        <p className="kin-ob-card-title">
          <LockIcon size={14} aria-hidden="true" /> {t("onboarding.bot.needsAccount")}
        </p>
        <Pill className="kin-ob-light" onClick={() => step.go("providers")}>
          {t("onboarding.bot.connectAccount")}
        </Pill>
      </Card>
    </StepFrame>
  );
}

function Form() {
  const step = useStep();
  // What T3 didn't do is said the way the New bot dialog says it (a toast), and the last step doesn't claim a chat the bot lacks.
  const form = useNewBotForm({
    onCreated: (bot, problem) => {
      if (problem) toast(problem);
      step.next("bot", bot.slug);
    },
  });
  const { draft, set, name, nameProblem, nameInput, busy, error, created, locked, confirming } = form;
  const providers = useApp((state) => state.providers);
  const model = modelDisplayName(draft.model, providers);
  // The crew works while the bot is being made, and is startled when it can't be.
  const asked = useRef(false);
  const { send } = step;
  useEffect(() => {
    if (busy) {
      asked.current = true;
      send({ type: "working" });
    } else if (asked.current && error) send({ type: "failed", bubble: { title: t("crew.failed.title"), sub: error } });
  }, [busy, error, send]);
  const create = () => {
    if (!form.validate()) return;
    void form.run(draft);
  };
  // Enter makes the bot from a choice or the name; a button keeps its own Enter, and so does the model's sheet.
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== "Enter" || event.nativeEvent.isComposing || event.defaultPrevented) return;
    const target = event.target as HTMLElement;
    if (!event.currentTarget.contains(target) || target.closest("[data-action]") || target.closest("button")) return;
    event.preventDefault();
    create();
  };
  const label = roleLabel(draft);
  // The whole page glows in the colour being picked.
  const { setTint } = step;
  const color = draft.avatar.color;
  useEffect(() => {
    setTint(color);
    return () => setTint(null);
  }, [color, setTint]);
  return (
    <StepFrame
      step="bot"
      footer={{
        back: true,
        // "Not now" (#138): a first bot can wait. Gone once the bot exists and only its access is left to set.
        ...(created ? {} : { secondary: { label: t("onboarding.app.notNow"), onClick: () => step.skip("bot") } }),
        primary: {
          label: created
            ? t("onboarding.bot.setAccess")
            : t("onboarding.bot.create", { name: name || t("onboarding.bot.yourBot") }),
          onClick: create,
          busy,
          disabled: !draft.model && !created,
        },
      }}
    >
      <div className="kin-ob-bot" style={botTokens(draft.avatar.color)} onKeyDown={onKeyDown}>
        <div className="kin-ob-bot-card">
          <PreviewCard draft={draft} size={step.narrow ? 92 : 148}>
            {label ? (
              <span className="kin-ob-chip">{label}</span>
            ) : (
              <span className="kin-ob-quiet">{t("onboarding.bot.noRole")}</span>
            )}
          </PreviewCard>
          <div className="kin-ob-bot-form">
            <FaceStep draft={draft} setDraft={set} error={nameProblem} nameRef={nameInput} disabled={locked} compact />
            <RoleChips draft={draft} setDraft={set} disabled={locked} label={t("onboarding.bot.helpsWith")} />
          </div>
        </div>
        <p className="kin-ob-thinks">
          {draft.model ? (
            <>
              {t("onboarding.bot.thinks", { model })}{" "}
              <span data-action>
                <ModelPicker
                  value={draft.model}
                  onChange={(next) => set({ model: next })}
                  title={t("onboarding.bot.modelTitle")}
                  trigger={changeLink}
                />
              </span>
            </>
          ) : (
            t("onboarding.bot.noModel")
          )}
        </p>
        {error && (
          <p role="alert" className="kin-ob-error">
            {error}
          </p>
        )}
      </div>
      {confirming && (
        <FullAccessConfirm
          bot={{ name: name || t("onboarding.bot.thisBot"), shape: draft.avatar.shape, color: draft.avatar.color }}
          onClose={() => form.setConfirming(null)}
          onConfirm={form.confirmFull}
        />
      )}
    </StepFrame>
  );
}
