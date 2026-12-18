// What a person reaches by an invite (organizations stage 2, proposal's "O que os cargos não protegem"): whoever talks to a
// bot uses everything the bot reaches, so the invite shows, room by room, what each bot of those rooms can use, and which
// bots can't be shared yet because nothing keeps them apart from the machine: Codex, Windows, macOS, bots not isolated, an
// adopted project, another machine. Those are left out for invitees. Pure: the gateway hands in the facts.
import type { InviteReach, ReachBot, ReachRoom } from "../shared/people.mts";
import { guestBlockers } from "./organizations.mts";

/** What is known of a bot here: where it runs and on what. */
export type ReachFacts = {
  slug: string;
  name: string;
  adopted?: boolean;
  environmentId?: string | null;
  /** The T3 provider instance it runs on (`claudeAgent`, `claudeAgent_kinbot-ana`, `codex`...). Absent: the default one. */
  instanceId?: string | null;
};

/** A bot as the registry has it, as what the invite needs to know of it. */
export const shareFacts = (bot: {
  slug: string;
  name: string;
  adopted?: boolean;
  environmentId?: string | null;
  model?: { instanceId?: unknown } | null;
}): ReachFacts => ({
  slug: bot.slug,
  name: bot.name,
  adopted: bot.adopted === true,
  environmentId: bot.environmentId ?? null,
  instanceId: typeof bot.model?.instanceId === "string" ? bot.model.instanceId : null,
});

/** The driver an instance id names: the part before the first `_`. */
export const driverOf = (instanceId: string | null | undefined) => (instanceId ?? "claudeAgent").split("_")[0]!;

/** Why a bot can't be shared, in the words the app translates. Empty: it can. */
export function shareBlockers(
  bot: ReachFacts,
  { platform, isolated }: { platform: string; isolated: boolean },
): string[] {
  const driver = driverOf(bot.instanceId);
  return [
    ...(driver === "codex" ? ["codex"] : driver === "claudeAgent" ? [] : [driver]),
    ...(platform === "win32" ? ["windows"] : platform === "darwin" ? ["macos"] : []),
    // Linux with the isolation off (or failing) keeps nothing of the machine from the bot.
    ...(platform !== "win32" && platform !== "darwin" && !isolated ? ["not-isolated"] : []),
    ...guestBlockers({ slug: bot.slug, adopted: bot.adopted === true, environmentId: bot.environmentId ?? null }),
  ];
}

export async function reachOfRooms({
  rooms,
  bot,
  platform = process.platform,
  isolated,
  apps,
  vaultItems,
}: {
  rooms: ReadonlyArray<{ id: string; name: string; members: ReadonlyArray<{ slug: string }> }>;
  bot: (slug: string) => ReachFacts | null;
  platform?: string;
  /** Isolation is on, working, and wraps the bot's provider. */
  isolated: (slug: string) => boolean | Promise<boolean>;
  /** How many connected apps (MCP servers, Executor) the bot may use. */
  apps: (slug: string) => number | Promise<number>;
  /** How many Vault items the bot may use inside its organization. */
  vaultItems: (slug: string) => number | Promise<number>;
}): Promise<ReachRoom[]> {
  const out: ReachRoom[] = [];
  for (const room of rooms) {
    const bots: ReachBot[] = [];
    for (const member of room.members) {
      const facts = bot(member.slug);
      if (!facts) continue; // a member whose bot is gone reaches nothing
      const blockers = shareBlockers(facts, { platform, isolated: await isolated(member.slug) });
      bots.push({
        slug: facts.slug,
        name: facts.name,
        shareable: blockers.length === 0,
        blockers,
        apps: await apps(member.slug),
        vaultItems: await vaultItems(member.slug),
      });
    }
    out.push({ id: room.id, name: room.name, bots });
  }
  return out;
}

/** What an AI account says of itself (providers.mts `ProviderAccount`): its sign-in method, and who it is. */
export type AiAccount = {
  signedIn: boolean;
  account: { email: string | null; label: string | null; type: string | null } | null;
};

/**
 * Whether an organization's AI account is somebody's own subscription: a signed-in account with a person behind it that isn't
 * an API key. The Anthropic and OpenAI terms don't let other people use one, so the invite sheet warns from the second person.
 * It warns, never stops: the admin decides. `accounts` are those the organization may use (`organization-connections`).
 */
export function subscriptionWarning(accounts: ReadonlyArray<AiAccount>): boolean {
  return accounts.some(({ signedIn, account }) => {
    if (!signedIn || !account) return false;
    const kind = `${account.type ?? ""} ${account.label ?? ""}`;
    if (/api[\s_-]?key|bedrock|vertex|enterprise/i.test(kind)) return false;
    return Boolean(account.email || account.label);
  });
}

export const withWarning = (rooms: ReachRoom[], warning: boolean): InviteReach => ({
  rooms,
  subscriptionWarning: warning,
});
