// What the Home page reads from the app: the bots, their chats, what waits on the user (a sign-in, a limit and a helper bot too), what Work shows, the
// routines and the zone they run on (the Routines page's, `routineZone`), and the user's name, handed to the pure
// `homeModel`. The clock ticks every half minute so "in 38 min" stays true.
import { useMemo } from "react";
import { useNeedsItems, useNow } from "../../components/kinbot/useNeedsYou";
import { useBudgetNeeds } from "./spendHooks";
import { useHealthNeeds } from "./health";
import { useWorkRows } from "../../components/useWorkOverview";
import { useSignInNeeds } from "../../components/kinbot/useSignInNeeds";
import { useAutomaticBots } from "./approvalNotice";
import { useLostBots } from "./botHomes";
import { useHelperRequests } from "./helperBots";
import { useApp } from "../../store";
import { displayTimezone } from "../routines";
import { allChatRows } from "./allChats";
import { useQuietPass } from "./useQuietPass";
import { isOpen, useSkillOffers } from "./skillOffers";
import { extraId, homeModel } from "./home";
import { useRoutineHealth } from "./routineHealthStore";
import { routineZone } from "./routines";

export function useHomeModel() {
  const bots = useApp((state) => state.bots);
  const threads = useApp((state) => state.threads);
  const previews = useApp((state) => state.previews);
  const quiet = useQuietPass();
  const tasks = useApp((state) => state.tasks);
  const userName = useApp((state) => state.settings?.userName);
  const needs = useNeedsItems();
  const budgetNeeds = useBudgetNeeds(); // a bot its cap paused, or one near its limit: waiting on the person too
  const healthNeeds = useHealthNeeds(); // a size or memory past its limit: no bot, but waiting on the person too
  const signIns = useSignInNeeds().length > 0 ? 1 : 0; // every sign-in is one item (#72)
  const helpers = useHelperRequests((state) => state.requests);
  const allOffers = useSkillOffers((state) => state.offers);
  const offers = useMemo(() => allOffers.filter(isOpen), [allOffers]); // what a bot offers to learn (section 51)
  const automatic = useAutomaticBots().length > 0 ? 1 : 0; // every bot to look at is one item (#197)
  const lost = useLostBots().length > 0 ? 1 : 0; // every bot whose conversation is in question is one item (#237)
  const health = useRoutineHealth((state) => state.tasks); // how each routine's last runs ended
  const work = useWorkRows();
  const now = useNow();
  const viewerZone = displayTimezone(useApp((state) => state.settings?.timezone ?? ""));
  const zone = routineZone(
    useApp((state) => state.tasksTimeZone),
    viewerZone,
  );
  const visible = useMemo(() => Object.values(bots).filter((bot) => !bot.hidden), [bots]);
  // Open chats are enough here: Home never lists an archived one, so it doesn't wait for the archive sweep.
  const chats = useMemo(
    () =>
      allChatRows(
        visible.filter((bot) => bot.projectId),
        threads,
        previews,
        quiet,
      ),
    [visible, threads, previews, quiet],
  );
  const budget = useMemo(
    () => [
      ...healthNeeds.map(({ id }) => ({ id: extraId("health", id), bot: null, kind: "health" as const })),
      ...Array.from({ length: signIns }, () => ({ id: extraId("signin"), bot: null, kind: "signin" as const })),
      ...Array.from({ length: automatic }, () => ({ id: extraId("approvals"), bot: null, kind: "approvals" as const })),
      ...Array.from({ length: lost }, () => ({ id: extraId("homes"), bot: null, kind: "homes" as const })),
      ...offers.map((offer) => ({
        id: extraId("offer", offer.id),
        bot: bots[offer.bot.slug] ?? null,
        kind: "offer" as const,
      })),
      ...helpers.map(({ id }) => ({ id: extraId("helper", id), bot: null, kind: "helper" as const })),
      ...budgetNeeds.map((need) => ({
        id: extraId("limit", need.key),
        kind: "limit" as const,
        bot:
          need.scope === "bot"
            ? (bots[need.subject] ?? null)
            : (Object.values(bots).find(
                (bot) => bot.projectId === tasks.find((task) => task.id === need.subject)?.projectId,
              ) ?? null),
      })),
    ],
    [budgetNeeds, healthNeeds, signIns, automatic, lost, helpers, offers, bots, tasks],
  );
  const routineDots = useMemo(
    () => Object.fromEntries(Object.entries(health).map(([id, { dots }]) => [id, dots])),
    [health],
  );
  return useMemo(
    () => ({
      model: homeModel({
        now,
        userName,
        bots: visible,
        chats,
        needs,
        budget,
        work,
        tasks,
        routineDots,
        zone,
        viewerZone,
      }),
      bots: visible,
    }),
    [now, userName, visible, chats, needs, budget, work, tasks, routineDots, zone, viewerZone],
  );
}
