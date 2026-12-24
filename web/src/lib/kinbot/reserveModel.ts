// What the reserve model's screens say (#423), decided in one pure place from what the accounts report and what the owner chose:
// the plans that can have a reserve, the models to choose from, and the line under each. The components draw it.
import { sameModel, type ModelSelection } from "../../../../shared/model.mts";
import {
  choiceProblem,
  companyOf,
  modelName,
  nearEnd,
  paidByUse,
  readPlan,
  type PlanProvider,
  type ReserveChoice,
  type ReserveSettings,
  type Covered,
} from "../../../../shared/reserve.mts";
import { reserveWhen } from "../../../../shared/reserve-words.mts";
import { fmt, getLocale, t } from "../i18n.ts";

const connected = (provider: PlanProvider) =>
  provider.enabled !== false && provider.installed !== false && !!provider.models?.length;
const signedIn = (provider: PlanProvider) => provider.auth?.status !== "unauthenticated";
export const planName = (provider: PlanProvider | undefined, id: string) => provider?.displayName ?? id;

/** The accounts a reserve can go on in, and the plans that can have one: an account paid by use never runs out. */
export const accountsOf = (plans: readonly PlanProvider[]) => plans.filter((plan) => connected(plan) && signedIn(plan));
export const plansOf = (plans: readonly PlanProvider[], settings: ReserveSettings) =>
  plans.filter((plan) => !!settings.plans[plan.instanceId] || (connected(plan) && signedIn(plan) && !paidByUse(plan)));

export const usedPercent = (plan: PlanProvider, model: string, now = Date.now()) => {
  const { percent } = readPlan(plan, model, 90, now);
  return percent === null ? null : Math.round(percent);
};

export type Line = { text: string; tone?: "warn" | "danger"; fix?: "sign-in" | "other" };

/** The line under "When <plan> runs out": who else gets the conversations, or what keeps the reserve from taking over. */
export function planLine(
  plan: PlanProvider,
  choice: ReserveChoice | undefined,
  plans: readonly PlanProvider[],
  { covered, at }: { covered: Covered; at: ReserveSettings["at"] },
  now = Date.now(),
): Line {
  if (!choice) return { text: t("reserve.plan.none") };
  const to = plans.find((entry) => entry.instanceId === choice.model.instanceId);
  const name = planName(to, choice.model.instanceId);
  const model = modelName(plans, choice.model);
  const problem = choiceProblem(plan, choice, plans, covered);
  if (problem === "sign-in") return { text: t("reserve.plan.signIn", { name }), tone: "danger", fix: "sign-in" };
  if (problem === "isolation") return { text: t("reserve.plan.isolation"), tone: "warn", fix: "other" };
  if (problem === "no-meter") return { text: t("reserve.plan.noMeter", { name }), tone: "warn", fix: "other" };
  if (problem || !to) return { text: t("reserve.plan.gone", { model }), tone: "danger", fix: "other" };
  if (to.instanceId === plan.instanceId) return { text: t("reserve.plan.same"), tone: "warn" };
  if (nearEnd(readPlan(to, choice.model.model, at, now), at))
    return { text: t("reserve.plan.alsoOut", { name }), tone: "warn" };
  if (choice.limit) return { text: t("reserve.plan.paid", { limit: money(choice.limit) }) };
  if (companyOf(to) !== companyOf(plan)) return { text: t("reserve.plan.company", { company: companyOf(to) }) };
  return { text: t("reserve.plan.ready", { model }) };
}

export const money = (limit: { amount: number; currency: string }) =>
  fmt.money(limit.amount, limit.currency, { maximumFractionDigits: Number.isInteger(limit.amount) ? 0 : 2 });

export type Candidate = {
  choice: ReserveChoice;
  name: string;
  line: string;
  tone?: "warn";
  paid: boolean;
  blocked: boolean;
};

/** One model per account to choose from: the account's usual one, and what is chosen now. */
export function candidatesFor(
  from: PlanProvider | undefined,
  chosen: ReserveChoice | null,
  plans: readonly PlanProvider[],
  covered: Covered,
  avoid: ModelSelection | null,
): Candidate[] {
  const picks: ReserveChoice[] = [];
  const add = (choice: ReserveChoice) => {
    if (!picks.some((pick) => sameModel(pick.model, choice.model))) picks.push(choice);
  };
  const usual = (plan: PlanProvider): ReserveChoice | null => {
    const models = plan.models as { slug: string; isDefault?: boolean }[];
    const open = models.filter((model) => plan.instanceId !== avoid?.instanceId || model.slug !== avoid.model);
    const model = open.find((entry) => entry.isDefault) ?? open[0];
    return model ? { model: { instanceId: plan.instanceId, model: model.slug } } : null;
  };
  const accounts = accountsOf(plans).toSorted(
    (a, b) => Number(a.instanceId === from?.instanceId) - Number(b.instanceId === from?.instanceId),
  );
  if (chosen) add(chosen);
  for (const account of accounts) {
    if (chosen?.model.instanceId === account.instanceId) continue;
    const choice = usual(account);
    if (choice) add(choice);
  }
  return picks.map((choice) => describe(choice, from, plans, covered));
}

export function describe(
  choice: ReserveChoice,
  from: PlanProvider | undefined,
  plans: readonly PlanProvider[],
  covered: Covered,
): Candidate {
  const to = plans.find((entry) => entry.instanceId === choice.model.instanceId);
  const account = planName(to, choice.model.instanceId);
  const paid = !!to && paidByUse(to);
  const problem = choiceProblem(from, choice, plans, covered);
  const used = to ? usedPercent(to, choice.model.model) : null;
  const line = (): Pick<Candidate, "line" | "tone"> => {
    if (problem === "isolation") return { line: t("reserve.pick.isolation"), tone: "warn" };
    if (problem === "no-meter") return { line: t("reserve.pick.noMeter"), tone: "warn" };
    if (problem === "sign-in") return { line: t("reserve.pick.signIn", { account }), tone: "warn" };
    if (problem) return { line: t("reserve.plan.gone", { model: modelName(plans, choice.model) }), tone: "warn" };
    if (from && to?.instanceId === from.instanceId)
      return { line: t("reserve.pick.same", { plan: planName(from, from.instanceId) }), tone: "warn" };
    if (paid) return { line: t("reserve.pick.paid", { account }) };
    return {
      line: used === null ? t("reserve.pick.account", { account }) : t("reserve.pick.used", { account, percent: used }),
    };
  };
  return { choice, name: modelName(plans, choice.model), ...line(), paid, blocked: !!problem };
}

/** The company the conversations would also go to, when it isn't the one that has them. */
export function otherCompany(
  from: PlanProvider | undefined,
  choice: ReserveChoice,
  plans: readonly PlanProvider[],
): string | null {
  const to = plans.find((entry) => entry.instanceId === choice.model.instanceId);
  if (!to) return null;
  return from && companyOf(from) === companyOf(to) ? null : companyOf(to);
}

/** "at 15:00", "tomorrow at 9:00"; `until`: "15:00", as after "until". */
export const when = (at: number, after: "at" | "until" = "at") =>
  reserveWhen(getLocale(), at, Date.now(), undefined, after);
