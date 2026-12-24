// a bot's "Always allow" and "Never allow" rules (issue #62) as this page holds them. They live on the gateway
// (server/approval-rules.mts), which also answers T3's approvals with them; this file loads them, keeps them in step with
// another tab or device (`approval-rules` on /api/events) and sends each change. The model (what a scope covers, Never wins)
// is shared/approval-rules.mts, so the page and the gateway never disagree about what a rule means.
import { inPersonMode } from "./people/mode";
import { create } from "zustand";
import {
  decide,
  describeScope as describeScopeIn,
  factsOf,
  parseRules,
  type ApprovalRule,
  type RequestFacts,
  type RuleEffect,
  type RuleScope,
} from "../../../../shared/approval-rules.mts";
import { apiRequest } from "../api";
import { getLocale } from "../i18n.ts";

export { type ApprovalRule, type RuleEffect, type RuleScope };

/** What a scope covers, in the current language. */
export const describeScope = (scope: RuleScope): string => describeScopeIn(scope, getLocale());

/** What the gateway answered for a request on its own: the card says it ("Blocked by your Never rule"). */
export type GatewayDecision = { effect: "never" | "allow" | "level"; scope: RuleScope | null; at: string };

type Store = {
  rules: Record<string, readonly ApprovalRule[]>;
  decisions: Record<string, GatewayDecision>;
  /** The gateway answered once: before that a bot looks as if it had no rules. */
  loaded: boolean;
};
export const useApprovalRules = create<Store>(() => ({ rules: {}, decisions: {}, loaded: false }));

const NONE: readonly ApprovalRule[] = [];
/** The bot's rules; the same empty list every time when it has none, so a selector doesn't re-render. */
export const rulesOf = (state: Pick<Store, "rules">, slug: string | undefined) =>
  slug ? (state.rules[slug] ?? NONE) : NONE;

let loading: Promise<void> | null = null;

/** `GET /api/approval-rules` and the gateway's recent answers. Callers that ask while it is on its way share it. */
export function loadApprovalRules(slug?: string): Promise<void> {
  // Somebody whose role manages the bot reads its rules alone: the list of every bot's is the owner's.
  if (inPersonMode())
    return slug
      ? apiRequest<{ rules: unknown }>(path(slug), { cache: "no-store" }).then(
          ({ rules }) => put(slug, rules),
          () => {},
        )
      : Promise.resolve();
  loading ??= Promise.all([
    apiRequest<{ rules: Record<string, unknown> }>("/api/approval-rules", { cache: "no-store" }),
    apiRequest<{ decisions: Record<string, GatewayDecision> }>("/api/approval-decisions", { cache: "no-store" }).catch(
      () => ({ decisions: {} }),
    ),
  ])
    .then(([{ rules }, { decisions }]) =>
      useApprovalRules.setState({
        rules: Object.fromEntries(Object.entries(rules ?? {}).map(([bot, list]) => [bot, parseRules(list)])),
        decisions: decisions ?? {},
        loaded: true,
      }),
    )
    // A gateway without the route has no rules: nothing is hidden and nothing is promised.
    .catch(() => {
      if (!useApprovalRules.getState().loaded) useApprovalRules.setState({ loaded: true });
    })
    .finally(() => {
      loading = null;
    });
  return loading;
}

/** Another tab or device changed a bot's rules, or the gateway answered a request. */
export function receiveApprovalRules() {
  void loadApprovalRules();
}

const put = (slug: string, rules: unknown) =>
  useApprovalRules.setState((state) => ({ rules: { ...state.rules, [slug]: parseRules(rules) } }));

const path = (slug: string, id?: string) =>
  `/api/bots/${encodeURIComponent(slug)}/approval-rules${id ? `/${encodeURIComponent(id)}` : ""}`;

/**
 * The gateway saved the change but couldn't make it active (the bot's threads didn't move to the mode where T3 asks): `not-applied`.
 * The list is read again so the rule shows as saved, and the caller says it isn't active yet, never that it is.
 */
export const notApplied = (error: unknown) => (error as { code?: string } | null)?.code === "not-applied";

async function change(slug: string, send: () => Promise<{ rules: unknown }>) {
  try {
    return await send();
  } catch (error) {
    if (notApplied(error)) await loadApprovalRules(slug);
    throw error;
  }
}

/** Saves a rule. Rejects with the gateway's own words (for example, that a Never rule blocks that scope, or `not-applied`). */
export async function addApprovalRule(slug: string, effect: RuleEffect, scope: RuleScope) {
  const { rules } = await change(slug, () =>
    apiRequest<{ rules: unknown }>(path(slug), { method: "POST", body: JSON.stringify({ effect, scope }) }),
  );
  put(slug, rules);
}
export async function editApprovalRule(slug: string, id: string, patch: { effect?: RuleEffect; scope?: RuleScope }) {
  const { rules } = await change(slug, () =>
    apiRequest<{ rules: unknown }>(path(slug, id), { method: "PATCH", body: JSON.stringify(patch) }),
  );
  put(slug, rules);
}
export async function removeApprovalRule(slug: string, id: string) {
  const { rules } = await change(slug, () => apiRequest<{ rules: unknown }>(path(slug, id), { method: "DELETE" }));
  put(slug, rules);
}

/** What the bot's rules say about a request, by the same judgement the gateway makes. */
export function ruleFor(rules: readonly ApprovalRule[], item: unknown) {
  return decide(rules, factsOf(item));
}
export type { RequestFacts };
