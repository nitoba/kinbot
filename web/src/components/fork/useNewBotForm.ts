// fork: the "New bot" form's state and its create call, shared by the dialog (NewBot.tsx) and the onboarding's first-bot step
// (OnboardingSteps.tsx), so the bot is made in one place: the same draft, the same name rule, the same retried create with one
// request key per form, and the same access level set once the bot exists. The hook draws nothing; each host draws its own form.
import { useRef, useState } from "react";
import { effectiveAccessLevel, globalRuntimeMode, type AccessLevel } from "../../../../shared/access-level.mts";
import { defaultModel, useApp } from "../../store";
import { uuid } from "../../lib/t3";
import { needsConfirmation } from "../../lib/fork/accessActions";
import { needsFullAccessConfirm } from "../../lib/fork/access";
import {
  chosenHost,
  initialDraft,
  instructionsTooLong,
  isDirty,
  nameError,
  newBotHosts,
  type NewBotDraft,
} from "../../lib/fork/newBot";
import { createNewBot, giveAccess } from "../../lib/fork/newBotActions";
import { useProviders } from "../../lib/fork/providers";
import { runs } from "../../lib/fork/providersModel";
import type { Bot } from "../../lib/types";

export function useNewBotForm({ onCreated }: { onCreated: (bot: Bot, problem: string) => void }) {
  const bots = useApp((state) => state.bots);
  const settings = useApp((state) => state.settings);
  const first = Object.keys(bots).length === 0;
  const [initial] = useState(() => initialDraft(defaultModel()));
  const [typed, setWhole] = useState<NewBotDraft>(initial);
  // One key per form: every try sends it, so the gateway makes one bot for this form however often it's retried.
  const [requestId] = useState(uuid);
  const [attempted, setAttempted] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  // The bot once it exists: a retry after a failed access level must not make a second one.
  const [created, setCreated] = useState<Bot | null>(null);
  const [confirming, setConfirming] = useState<{ create: boolean } | null>(null);
  const nameInput = useRef<HTMLInputElement>(null);
  const globalLevel = effectiveAccessLevel(null, globalRuntimeMode(settings));
  const set = (patch: Partial<NewBotDraft>) => setWhole((current) => ({ ...current, ...patch }));
  // fork: with no provider able to run a bot the model starts empty; once one is signed in it fills in. The form can also
  // open before the gateway has said who can run, with the usual model: when the list arrives and that provider is signed
  // out, the model the person never touched is the default again. None of it is a change the person made (closing the form
  // doesn't ask about it), so it is read here and never written into what they typed.
  useApp((state) => state.providers);
  const states = useProviders((state) => state.list);
  const stale = !!typed.model && typed.model === initial.model && !runs(states, typed.model.instanceId);
  // The machine picked is only taken while it can still host (one that went offline since falls back to this one).
  const hosts = newBotHosts(useApp((state) => state.machines));
  const hostId = chosenHost(typed, hosts)?.environmentId ?? null;
  const draft = { ...(typed.model && !stale ? typed : { ...typed, model: defaultModel() }), environmentId: hostId };
  const name = draft.name.trim();
  const nameProblem = created ? "" : nameError(draft.name, bots, attempted);

  /** Whether the name is good; when it isn't, says so and puts the cursor in the field. */
  const validate = () => {
    // The bot exists and only its access is left: its own name is taken now, and that is no reason to stop the retry.
    if (created) return true;
    setAttempted(true);
    if (!nameError(draft.name, bots, true)) return true;
    nameInput.current?.focus();
    return false;
  };

  const run = async (current: NewBotDraft) => {
    if (busy) return;
    if (!current.model && !created) {
      setError("Sign in to a provider first, so this bot has a model to think with.");
      return;
    }
    if (instructionsTooLong(current)) {
      setError("The instructions are too long. Shorten them and create again.");
      return;
    }
    setBusy(true);
    setError("");
    let problem = "";
    let bot = created;
    try {
      if (!bot) {
        const made = await createNewBot(current, first, requestId);
        bot = made.bot;
        setCreated(bot);
        problem = made.problem ?? "";
      }
      await giveAccess(bot, current);
      // The bot is there and its level is set; what T3 didn't do is said by the host.
      onCreated(bot, problem);
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : "";
      // The gateway wants the Full access question answered (the page didn't know the bot wasn't there).
      if (bot && needsConfirmation(cause)) setConfirming({ create: true });
      else if (bot)
        setError(
          `${current.name.trim()} is made, but its access isn't set: ${message || "the gateway didn't answer"}. Try again to set it.`,
        );
      else setError(message || "Couldn't create the bot");
      setBusy(false);
    }
  };

  const chooseAccess = (level: AccessLevel) => {
    if (
      level === "full-access" &&
      !draft.fullAccessConfirmed &&
      needsFullAccessConfirm(globalLevel, level, globalLevel)
    ) {
      setConfirming({ create: false });
      return;
    }
    set({ access: level, fullAccessConfirmed: level === "full-access" && draft.fullAccessConfirmed });
  };
  const confirmFull = () => {
    const wasCreating = confirming?.create;
    setConfirming(null);
    const confirmed = { ...draft, access: "full-access" as const, fullAccessConfirmed: true };
    setWhole(confirmed);
    if (wasCreating) void run(confirmed);
  };

  return {
    bots,
    initial,
    typed,
    draft,
    /** The other machines a bot can be made on (none: no picker). */
    hosts,
    set,
    setWhole,
    name,
    nameProblem,
    nameInput,
    validate,
    busy,
    error,
    created,
    /** The form can't be edited: a create is out, or the bot exists and only its access is left. */
    locked: busy || !!created,
    dirty: !created && isDirty(typed, initial),
    confirming,
    setConfirming,
    globalLevel,
    run,
    chooseAccess,
    confirmFull,
  };
}
