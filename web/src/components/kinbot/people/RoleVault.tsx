// Settings › Vault for somebody whose role has the Vault: the owner's page over the logins they are told of (`VaultSection`, which leaves
// out what is the server owner's), and the one thing it has no word for: which bots in reach use a login.
import { useEffect, useState } from "react";
import { t } from "../../../lib/i18n";
import { forgetRoleVault, setLoginBots, useRoleVault } from "../../../lib/kinbot/people/roleVault";
import type { VaultLogin } from "../../../lib/vault";
import type { RoleBot } from "../../../../../shared/role-routines.mts";
import { toast, useApp } from "../../../store";
import { Avatar } from "../../Avatar";
import { Switch } from "../../ui";
import { VaultSection } from "../SettingsVault";

export function RoleVaultSection() {
  const hidden = useRoleVault((state) => state.view?.hidden ?? 0);
  // Nothing of the Vault stays in the page once it is left.
  useEffect(
    () => () => {
      forgetRoleVault();
      useApp.setState({ vault: null });
    },
    [],
  );
  return (
    <>
      <VaultSection />
      {hidden > 0 && (
        <p data-testid="vault-hidden" className="px-1.5 text-[12px] text-muted">
          {t("roleVault.hidden", { count: hidden })}
        </p>
      )}
    </>
  );
}

/** One switch per bot in reach. `locked`: off can't be turned on (a login somebody else typed). */
export function BotChoices({
  value,
  onChange,
  locked = () => false,
  busy = null,
}: {
  value: readonly string[];
  onChange: (bot: RoleBot, on: boolean) => void;
  locked?: (bot: RoleBot) => boolean;
  busy?: string | null;
}) {
  const bots = useRoleVault((state) => state.view?.bots) ?? [];
  const shown = bots.filter((bot) => !locked(bot));
  if (shown.length === 0) return <p className="text-[12.5px] text-muted">{t("roleVault.noBots")}</p>;
  return (
    <ul className="flex flex-col gap-1">
      {shown.map((bot) => (
        <li key={bot.slug} className="flex min-h-11 items-center gap-3">
          <Avatar shape={bot.shape ?? "sphere"} color={bot.color ?? "teal"} picture={bot.avatarImage} size={28} />
          <span className="min-w-0 flex-1 truncate text-[13.5px]">{bot.name}</span>
          <Switch
            checked={value.includes(bot.slug)}
            busy={busy === bot.slug}
            disabled={busy !== null}
            onChange={(on) => onChange(bot, on)}
            label={t("roleVault.uses", { bot: bot.name })}
          />
        </li>
      ))}
    </ul>
  );
}

/** Under a login's row: which bots use it. A login somebody else typed is only taken away from one. */
export function LoginBots({ item }: { item: VaultLogin }) {
  const [busy, setBusy] = useState<string | null>(null);
  const using = item.bots ?? [];
  const choose = (bot: RoleBot, on: boolean) => {
    setBusy(bot.slug);
    setLoginBots(item.id, on ? [...using, bot.slug] : using.filter((slug) => slug !== bot.slug))
      .then((vault) => useApp.setState({ vault }))
      .catch((error: Error) => toast(error.message))
      .finally(() => setBusy(null));
  };
  return (
    <div className="kin-vault-ask" data-login-bots={item.id}>
      <div className="kin-vault-ask-row flex-col items-stretch!">
        <div>
          <strong>{t("roleVault.who")}</strong>
          <span>{t(item.mine ? "roleVault.whoMine" : "roleVault.whoOthers")}</span>
        </div>
        <BotChoices
          value={using}
          busy={busy}
          onChange={choose}
          locked={(bot) => !item.mine && !using.includes(bot.slug)}
        />
      </div>
      {item.others && <p className="kin-vault-ask-last">{t("roleVault.othersToo")}</p>}
    </div>
  );
}
