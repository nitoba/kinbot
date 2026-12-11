// Settings › Models › "Add account". The person picks what to connect, sees what is connected already, and goes on to the end: turned on,
// installed and signed in (ProviderFlow, the guide's own), or another account of one that is here (a second Claude: its own name and
// folder, provider-accounts.mts). What can't be done from here says how to do it in T3 Code.
import { clsx } from "clsx";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { ChevronRightIcon, CircleCheckIcon, PlusIcon } from "../../icons";
import { t } from "../../lib/i18n";
import {
  addAccount,
  cancelSignIn,
  providerStates,
  removeAccount,
  turnOnProvider,
  useProviders,
  useWatchProviders,
} from "../../lib/kinbot/providers";
import {
  byDriver,
  canRun,
  isActive,
  rowOf,
  whoOf,
  type FlowKind,
  type ProviderInfo,
} from "../../lib/kinbot/providersModel";
import { Modal, Pill } from "../ui";
import { accountTint, AccountTile, InT3, Paper, plainLine } from "./AccountParts";
import { Card, Chip } from "./finish";
import { ProviderFlow } from "./ProviderFlow";
import { Problem, Waiting } from "./ProviderFlowParts";

type Step =
  | { at: "pick" }
  /** One that is connected: who is in, and another account. */
  | { at: "have"; driver: string; id: string }
  /** It can't be set up from here. */
  | { at: "stuck"; id: string }
  | { at: "turning-on"; id: string }
  /** `fresh`: the account was made by this dialog, so leaving before it is signed in takes it out again. */
  | { at: "flow"; id: string; kind: FlowKind; fresh: boolean };

const messageOf = (cause: unknown) => {
  const code = (cause as { code?: string } | null)?.code;
  if (code === "name-taken") return t("accounts.name.taken");
  if (code === "bad-name") return t("accounts.name.bad");
  return cause instanceof Error ? cause.message : t("provider.wrong");
};

const stateOf = (id: string) => providerStates()?.find((provider) => provider.id === id);
const isIn = (id: string) => {
  const provider = stateOf(id);
  return provider?.signedIn === true || provider?.task?.phase === "succeeded";
};

/** What picking one leads to, from how it is now. */
function next(provider: ProviderInfo): Step {
  const { status, action } = rowOf(provider);
  if (action) return { at: "flow", id: provider.id, kind: action.kind, fresh: false };
  if (status === "off") return { at: "turning-on", id: provider.id };
  return { at: "stuck", id: provider.id };
}

export function AddAccount({
  initial,
  onClose,
  onConnected,
}: {
  /** Opens on another account of this one. */
  initial?: ProviderInfo;
  onClose: () => void;
  /** An account was connected: its card says so. */
  onConnected: (id: string) => void;
}) {
  useWatchProviders();
  const list = useProviders((state) => state.list) ?? [];
  const [step, setStep] = useState<Step>(
    initial ? { at: "have", driver: initial.driver, id: initial.id } : { at: "pick" },
  );
  const [party, setParty] = useState(false);
  const groups = byDriver(list);
  const provider = "id" in step ? list.find((entry) => entry.id === step.id) : undefined;

  const close = () => {
    if (step.at === "flow" && isIn(step.id)) onConnected(step.id);
    onClose();
  };
  /** × and Cancel: what was started stops, and an account made here that nobody signed in to is gone again. */
  const leave = () => {
    if (step.at === "flow") void undo(step.id, step.fresh);
    close();
  };
  const pick = (accounts: ProviderInfo[]) => {
    const there = accounts.find(canRun);
    if (there) setStep({ at: "have", driver: there.driver, id: there.id });
    else setStep(next(accounts[0]));
  };

  const back = step.at === "have" || step.at === "stuck" ? () => setStep({ at: "pick" }) : undefined;
  const title =
    step.at === "pick" || !provider
      ? t("accounts.add.title")
      : party
        ? provider.name
        : step.at === "flow"
          ? step.kind === "install"
            ? t("provider.flow.installTitle", { name: provider.name })
            : t("provider.flow.signInTo", { name: provider.name })
          : step.at === "have"
            ? t("accounts.have.title", { name: groupName(groups, provider) })
            : provider.name;

  return (
    <Modal
      onClose={leave}
      onDismiss={close}
      onBack={initial ? undefined : back}
      title={title}
      className="kin-add-account w-full sm:w-[520px]"
    >
      <div className="relative min-h-0 overflow-y-auto px-5 pt-1 pb-5" data-add-step={step.at}>
        {party && <Paper />}
        <div key={step.at + ("id" in step ? step.id : "")} className="kin-swap">
          {step.at === "pick" && <Pick groups={groups} onPick={pick} />}
          {step.at === "have" && (
            <Have
              accounts={list.filter((entry) => entry.driver === step.driver && canRun(entry))}
              onMade={(id) => setStep({ at: "flow", id, kind: "sign-in", fresh: true })}
            />
          )}
          {step.at === "stuck" && provider && (
            <InT3>{t(provider.enabled ? "accounts.stuck" : "accounts.stuck.off", { name: provider.name })}</InT3>
          )}
          {step.at === "turning-on" && (
            <TurnOn
              id={step.id}
              name={provider?.name ?? step.id}
              onOn={(now) =>
                canRun(now) ? setStep({ at: "have", driver: now.driver, id: now.id }) : setStep(next(now))
              }
              onStuck={() => setStep({ at: "stuck", id: step.id })}
            />
          )}
          {step.at === "flow" && provider && (
            <div className="flex flex-col gap-4">
              <div className="flex items-center gap-3.5">
                <span className={clsx("inline-flex", party && "kin-account-hop")}>
                  <AccountTile provider={provider} />
                </span>
                <p className="min-w-0 flex-1 text-[13.5px] leading-5 text-muted">
                  {party
                    ? t("accounts.done")
                    : step.fresh
                      ? t("accounts.fresh", { name: provider.name })
                      : step.kind === "install"
                        ? t("provider.flow.installLede", { name: provider.name })
                        : t("provider.flow.signInLede", { name: provider.name })}
                </p>
              </div>
              <ProviderFlow
                providerId={step.id}
                kind={step.kind}
                onDone={() => {
                  // An install ends here too, with the sign-in still to do.
                  const now = stateOf(step.id);
                  if (isIn(step.id) && (now?.task?.kind !== "install" || now.signedIn)) setParty(true);
                }}
                onClose={() => {
                  if (step.fresh && !isIn(step.id)) void undo(step.id, true);
                  close();
                }}
              />
            </div>
          )}
        </div>
      </div>
    </Modal>
  );
}

/** Stops a sign-in that waits, and takes out an account that was made for it. An account that got in stays. */
async function undo(id: string, fresh: boolean) {
  const task = stateOf(id)?.task;
  if (task?.kind === "sign-in" && isActive(task)) await cancelSignIn(id).catch(() => {});
  if (fresh && !isIn(id)) await removeAccount(id).catch(() => {});
}

const groupName = (groups: ReturnType<typeof byDriver>, provider: ProviderInfo) =>
  groups.find(({ driver }) => driver === provider.driver)?.accounts[0].name ?? provider.name;

function Pick({ groups, onPick }: { groups: ReturnType<typeof byDriver>; onPick: (accounts: ProviderInfo[]) => void }) {
  return (
    <div className="flex flex-col gap-3">
      <p className="text-[14px] leading-5 text-muted">{t("accounts.add.lede")}</p>
      <ul className="flex flex-col gap-2.5">
        {groups.map(({ driver, accounts }, index) => {
          const on = accounts.filter(canRun);
          const main = accounts[0];
          const row = rowOf(main);
          const busy = accounts.find((account) => isActive(account.task));
          const state = busy
            ? rowOf(busy).label
            : on.length > 0
              ? t("accounts.connected", { count: on.length })
              : (row.action?.label ?? t(row.status === "off" ? "accounts.turnOn" : "accounts.see"));
          return (
            <li key={driver + main.id}>
              <Card
                tint={accountTint(driver)}
                data-pick={main.id}
                style={{ animationDelay: `${index * 35}ms` }}
                className="kin-account-pick"
                onClick={() => onPick(busy ? [busy] : accounts)}
              >
                <AccountTile provider={main} />
                <span className="kf-row-copy">
                  <span className="block truncate text-[14.5px] leading-5 font-semibold">{main.name}</span>
                  <span className="kf-row-detail block">{plainLine(driver)}</span>
                </span>
                {on.length > 0 && !busy ? (
                  <Chip tone="ok" className="max-w-[40%]">
                    <CircleCheckIcon size={14} aria-hidden="true" className="shrink-0" />
                    <span className="truncate">{state}</span>
                  </Chip>
                ) : (
                  <span className="max-w-[40%] shrink-0 truncate text-[13px] font-medium">{state}</span>
                )}
                <ChevronRightIcon size={18} aria-hidden="true" className="kin-account-go" />
              </Card>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

function Have({ accounts, onMade }: { accounts: ProviderInfo[]; onMade: (id: string) => void }) {
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  // Left (×, Back, a click outside) while the account is being made: nobody is here to sign in to it, so it goes again.
  const here = useRef(true);
  useEffect(() => {
    here.current = true;
    return () => void (here.current = false);
  }, []);
  const first = accounts[0];
  if (!first) return null;
  const another = accounts.some((account) => account.canAddAnother);
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!name.trim() || busy) return;
    setBusy(true);
    setError("");
    try {
      const id = await addAccount(first.driver, name.trim());
      if (here.current) onMade(id);
      else await removeAccount(id).catch(() => {});
    } catch (cause) {
      setError(messageOf(cause));
      setBusy(false);
    }
  };
  return (
    <div className="flex flex-col gap-4">
      <ul className="kf-rows settings-card" aria-label={t("accounts.have.list")}>
        {accounts.map((account) => (
          <li key={account.id} className="kf-row">
            <span className="kf-row-main">
              <AccountTile provider={account} size={38} />
              <span className="kf-row-copy">
                <span className="kf-row-title">
                  <span className="truncate">{account.name}</span>
                </span>
                <span className="kf-row-detail block truncate">
                  {whoOf(account.account) ?? t("provider.status.connected")}
                </span>
              </span>
            </span>
            <span className="kf-row-end">
              <CircleCheckIcon
                size={19}
                className="shrink-0 text-success-text"
                aria-label={t("provider.status.connected")}
              />
            </span>
          </li>
        ))}
      </ul>
      {another ? (
        <form onSubmit={(event) => void submit(event)} className="flex flex-col gap-3">
          <label className="flex flex-col gap-1.5">
            <span className="flex items-center gap-1.5 text-[14px] font-semibold">
              <PlusIcon size={14} aria-hidden="true" />
              {t("accounts.another", { name: first.name })}
            </span>
            <span className="text-[13px] leading-[18px] text-muted">{t("accounts.another.hint")}</span>
            <input
              value={name}
              onChange={(event) => setName(event.target.value)}
              disabled={busy}
              maxLength={40}
              placeholder={t("accounts.name.example")}
              aria-label={t("accounts.name")}
              autoComplete="off"
              className="kf-input mt-1.5 h-11! w-full text-[16px] disabled:opacity-50 md:text-[14px]"
            />
          </label>
          {error && <Problem>{error}</Problem>}
          {busy ? (
            <Waiting>{t("accounts.making")}</Waiting>
          ) : (
            <div>
              <Pill type="submit" className="max-md:h-11" disabled={!name.trim()}>
                {t("provider.flow.continue")}
              </Pill>
            </div>
          )}
        </form>
      ) : (
        <InT3>{t("accounts.another.inT3", { name: first.name })}</InT3>
      )}
    </div>
  );
}

function TurnOn({
  id,
  name,
  onOn,
  onStuck,
}: {
  id: string;
  name: string;
  onOn: (provider: ProviderInfo) => void;
  onStuck: () => void;
}) {
  const asked = useRef(false);
  useEffect(() => {
    if (asked.current) return;
    asked.current = true;
    turnOnProvider(id).then(
      () => {
        const now = stateOf(id);
        if (now?.enabled) onOn(now);
        else onStuck();
      },
      () => onStuck(),
    );
  });
  return <Waiting>{t("accounts.turningOn", { name })}</Waiting>;
}
