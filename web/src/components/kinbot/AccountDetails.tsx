// What an account's card opens in Settings › Models: whose it is, why it isn't working when it isn't, what is left of the plan, its models, and
// what can be done with it (sign in again, sign out, another account, take it out).
import { clsx } from "clsx";
import { useState, type ReactNode } from "react";
import { LogInIcon, LogOutIcon, TrashIcon, UserPlusIcon } from "../../icons";
import { t } from "../../lib/i18n";
import { removeAccount, signOutAccount, useProviders } from "../../lib/kinbot/providers";
import { canRun, isActive, rowOf, type FlowKind, type ProviderInfo } from "../../lib/kinbot/providersModel";
import type { QuotaRow } from "../../lib/kinbot/quota";
import { useApp } from "../../store";
import { Modal, Pill } from "../ui";
import { AccountTile, InT3, plainLine } from "./AccountParts";
import { PlanMeter } from "./PlanMeter";
import { Problem, Waiting } from "./ProviderFlowParts";

const MODELS_SHOWN = 8;

/** Why bots can't use it now, in plain words, or null when they can. */
function whyNot(provider: ProviderInfo): string | null {
  const { status, detail } = rowOf(provider);
  const { name } = provider;
  if (provider.task?.phase === "failed") return detail;
  if (isActive(provider.task)) return null;
  if (status === "needs-sign-in") return t("accounts.why.signedOut", { name });
  if (status === "not-installed") return t("accounts.why.missing", { name });
  if (status === "off") return t("accounts.why.off", { name });
  // It is signed in and T3 still has something against it: T3's own words.
  return provider.status === "error" || provider.status === "warning"
    ? (provider.message ?? t("accounts.why.unknown", { name }))
    : null;
}

export function AccountDetails({
  provider,
  quota,
  onClose,
  onFlow,
  onAnother,
}: {
  provider: ProviderInfo;
  quota: QuotaRow | undefined;
  onClose: () => void;
  onFlow: (kind: FlowKind, again: boolean) => void;
  onAnother: () => void;
}) {
  const models = useApp((state) => state.providers).find((entry) => entry.instanceId === provider.id)?.models ?? [];
  // The only account, to say what signing out of it leaves.
  const last = useProviders((state) => state.list?.filter(canRun).length === 1) && canRun(provider);
  const [asking, setAsking] = useState<"sign-out" | "remove" | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const row = rowOf(provider);
  const why = whyNot(provider);
  const usable = canRun(provider);
  const who = [provider.account?.label, provider.account?.email].filter((line): line is string => !!line);

  const run = async (work: () => Promise<void>, after?: () => void) => {
    setBusy(true);
    setError("");
    try {
      await work();
      setAsking(null);
      after?.();
    } catch (cause) {
      const code = (cause as { code?: string } | null)?.code;
      if (code === "cannot-check") setError(t("accounts.remove.cannotCheck"));
      else if (code === "login-left") setError(t("accounts.remove.loginLeft"));
      else setError(cause instanceof Error ? cause.message : t("provider.wrong"));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal onClose={onClose} title={provider.name} className="kin-account-details w-full sm:w-[480px]">
      <div className="flex min-h-0 flex-col gap-4 overflow-y-auto px-5 pt-1 pb-5" data-account-details={provider.id}>
        <div className="flex items-center gap-3.5">
          <AccountTile provider={provider} size={14} />
          <div className="min-w-0 flex-1 text-[13px] leading-[19px] text-text-subtle">
            <div className={clsx("font-medium", usable && !why ? "text-success-text" : "text-warn-text")}>
              {usable ? t(`provider.status.${row.status}`) : row.label}
            </div>
            {(who.length > 0 ? who : [plainLine(provider.driver)]).map((line) => (
              <div key={line} className="wrap-anywhere">
                {line}
              </div>
            ))}
          </div>
        </div>

        {why && (
          <div className="rounded-2xl bg-warn-bg px-4 py-3 text-[13.5px] leading-5 text-warn-text" data-why>
            <div className="font-semibold">{t("accounts.why")}</div>
            <div className="wrap-anywhere">{why}</div>
          </div>
        )}

        {usable && quota && quota.rings.length > 0 && (
          <div className="flex flex-col gap-3" style={{ ["--bot" as string]: "var(--success)" }}>
            {quota.rings.map((ring) => (
              <div key={ring.id}>
                <div className="mb-1 text-[12.5px] text-text-subtle">{ring.label}</div>
                <PlanMeter name={`${provider.name}, ${ring.label}`} percent={ring.percent} resetsAt={ring.resetsAt} />
              </div>
            ))}
          </div>
        )}

        {usable && models.length > 0 && (
          <div>
            <div className="mb-2 text-[13px] font-semibold">{t("models.count", { count: models.length })}</div>
            <ul className="flex flex-wrap gap-1.5">
              {models.slice(0, MODELS_SHOWN).map((model) => (
                <li key={model.slug} className="max-w-full truncate rounded-lg bg-fill-2 px-2.5 py-1 text-[12.5px]">
                  {model.name}
                </li>
              ))}
              {models.length > MODELS_SHOWN && (
                <li className="px-1.5 py-1 text-[12.5px] text-text-subtle">
                  {t("accounts.more", { count: models.length - MODELS_SHOWN })}
                </li>
              )}
            </ul>
          </div>
        )}

        {error && <Problem>{error}</Problem>}

        {asking ? (
          <div className="kin-swap flex flex-col gap-3 rounded-2xl border border-line p-4" data-asking={asking}>
            <p className="text-[13.5px] leading-5">
              {asking === "remove"
                ? t("accounts.remove.ask", { name: provider.name })
                : t(last ? "accounts.signOut.askLast" : "accounts.signOut.ask", { name: provider.name })}
            </p>
            {busy ? (
              <Waiting>{t(asking === "remove" ? "accounts.removing" : "accounts.signingOut")}</Waiting>
            ) : (
              <div className="flex flex-wrap gap-2">
                <Pill
                  variant="danger"
                  className="max-md:h-11 max-md:px-4"
                  onClick={() =>
                    void (asking === "remove"
                      ? run(() => removeAccount(provider.id), onClose)
                      : run(() => signOutAccount(provider.id)))
                  }
                >
                  {t(asking === "remove" ? "accounts.remove" : "accounts.signOut")}
                </Pill>
                <Pill variant="soft" className="max-md:h-11 max-md:px-4" onClick={() => setAsking(null)}>
                  {t("words.cancel")}
                </Pill>
              </div>
            )}
          </div>
        ) : (
          <div className="-mx-2 flex flex-col">
            {row.action && (
              <Action icon={<LogInIcon size={17} />} onClick={() => onFlow(row.action!.kind, false)}>
                {row.action.label}
              </Action>
            )}
            {!row.action && usable && provider.signIn !== "none" && (
              <Action
                icon={<LogInIcon size={17} />}
                onClick={() => onFlow("sign-in", provider.signedIn)}
                hint={t("accounts.again.hint")}
              >
                {t("accounts.again")}
              </Action>
            )}
            {usable && provider.canAddAnother && (
              <Action icon={<UserPlusIcon size={17} />} onClick={onAnother}>
                {t("accounts.another", { name: provider.name })}
              </Action>
            )}
            {provider.canSignOut && !isActive(provider.task) && (
              <Action icon={<LogOutIcon size={17} />} onClick={() => setAsking("sign-out")}>
                {t("accounts.signOut")}
              </Action>
            )}
            {provider.canRemove && !provider.signedIn && (
              <Action icon={<TrashIcon size={17} />} onClick={() => setAsking("remove")} danger>
                {t("accounts.remove")}
              </Action>
            )}
          </div>
        )}

        {!asking && !row.action && (provider.signIn === "none" || row.status === "off") && (
          <InT3>{t(row.status === "off" ? "accounts.stuck.off" : "accounts.elsewhere", { name: provider.name })}</InT3>
        )}
      </div>
    </Modal>
  );
}

function Action({
  icon,
  children,
  hint,
  danger,
  onClick,
}: {
  icon: ReactNode;
  children: ReactNode;
  hint?: string;
  danger?: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={clsx(
        "kin-press flex min-h-11 items-center gap-3 rounded-xl px-2 py-2 text-left text-[14px] hover:bg-hover",
        danger && "text-danger-text",
      )}
    >
      <span className="grid size-8 shrink-0 place-items-center rounded-[10px] bg-fill-2" aria-hidden="true">
        {icon}
      </span>
      <span className="min-w-0 flex-1">
        <span className="block font-medium">{children}</span>
        {hint && <span className="block text-[12.5px] leading-[17px] text-text-subtle">{hint}</span>}
      </span>
    </button>
  );
}
