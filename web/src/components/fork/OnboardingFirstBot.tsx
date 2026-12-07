// fork: step 3, "Meet your first bot" ("09 · Onboarding · First bot"). The "New bot" form, inline: the same draft, the same name
// rule and the same create call (useNewBotForm.ts), drawn on one page with the face, the name and what it helps with. With no AI
// account connected the step is locked and says what to do; with bots already there (Set up again) it offers to keep them.
import { Lock } from "lucide-react";
import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { FullAccessConfirm } from "./AccessLevel";
import { ModelPicker, modelDisplayName } from "../ModelPicker";
import { Pill } from "../ui";
import { botTokens } from "../../lib/fork/botTokens";
import { roleLabel } from "../../lib/fork/newBot";
import { toast, useApp } from "../../store";
import { Card, StepFrame, useStep } from "./OnboardingParts";
import { FaceStep, PreviewCard } from "./NewBotFace";
import { RoleChips } from "./NewBotRole";
import { useNewBotForm } from "./useNewBotForm";

const changeLink = (open: () => void) => (
  <button type="button" className="kin-ob-link" onClick={open}>
    Change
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
        lede="Your bots are already here. Make another one, or keep going."
        footer={{
          back: true,
          secondary: { label: "Make another bot", onClick: () => setAnother(true) },
          primary: { label: "Continue", onClick: () => step.next("bot") },
        }}
      >
        <Card className="kin-ob-existing">
          <p className="kin-ob-card-title">{bots.length === 1 ? "1 bot" : `${bots.length} bots`} you already have</p>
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
      lede="A bot thinks with an AI account. Connect one first, and your bot can start working right away."
      footer={{
        back: true,
        secondary: { label: "Skip this step too", onClick: () => step.skip("bot") },
        note: "Connect an AI account to continue",
        primary: { label: "Continue", onClick: () => {}, disabled: true },
      }}
    >
      <Card tone="warn" className="kin-ob-locked">
        <p className="kin-ob-card-title">
          <Lock size={14} aria-hidden="true" /> Needs an AI account
        </p>
        <Pill className="kin-ob-light" onClick={() => step.go("providers")}>
          Connect an AI account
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
    } else if (asked.current && error) send({ type: "failed", bubble: { title: "That didn't work.", sub: error } });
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
  return (
    <StepFrame
      step="bot"
      footer={{
        back: true,
        primary: {
          label: created ? "Set access" : `Create ${name || "your bot"}`,
          onClick: create,
          busy,
          disabled: !draft.model && !created,
        },
      }}
    >
      <div className="kin-ob-bot" style={botTokens(draft.avatar.color)} onKeyDown={onKeyDown}>
        <div className="kin-ob-bot-card">
          <PreviewCard draft={draft}>
            {label ? <span className="kin-ob-chip">{label}</span> : <span className="kin-ob-quiet">No role yet</span>}
          </PreviewCard>
          <div className="kin-ob-bot-form">
            <FaceStep draft={draft} setDraft={set} error={nameProblem} nameRef={nameInput} disabled={locked} compact />
            <RoleChips draft={draft} setDraft={set} disabled={locked} label="Helps with" />
          </div>
        </div>
        <p className="kin-ob-thinks">
          {draft.model ? (
            <>
              Thinks with {model}.{" "}
              <span data-action>
                <ModelPicker
                  value={draft.model}
                  onChange={(next) => set({ model: next })}
                  title="Model for this bot"
                  trigger={changeLink}
                />
              </span>
            </>
          ) : (
            "Connect an AI account first, so this bot has a model to think with."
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
          bot={{ name: name || "this bot", shape: draft.avatar.shape, color: draft.avatar.color }}
          onClose={() => form.setConfirming(null)}
          onConfirm={form.confirmFull}
        />
      )}
    </StepFrame>
  );
}
