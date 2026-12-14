// (#307) The `dashboard` scenario's chats for the bot's side of the dashboard, in the generative-ui scenario's language:
//   "Encomendas"     the person asks to pin a card: the bot pins it (`dashboard_pin`), one line with Undo
//   "Conta de luz"   the third time the same question: the bot offers to pin it (`dashboard_suggest`), Pin and No
import type { UiSpec } from "../shared/ui-spec.mts";
import { seededSpec } from "./fixture-dashboard.mts";
import type { FixtureThread } from "./fixture-scenarios.mts";

type Turn = {
  user: (text: string, extra?: object) => string;
  say: (text: string) => string;
  card: (spec: unknown) => string;
  finish: (ended?: number | null) => void;
  tool: (name: string, input: object, output: object) => string;
};
type Chat = (id: string, slug: string, title: string, seconds: number) => FixtureThread;
type MakeTurn = (thread: FixtureThread, runId: string, options: { at: number }) => Turn;

const LIGHT: UiSpec = {
  root: "c",
  elements: {
    c: { type: "Card", props: { title: "Conta de luz" }, children: ["v"] },
    v: { type: "Stat", props: { value: "R$ 184,20", note: "vence sexta · 12% a menos que outubro" } },
  },
};

export function seedDashboardChats({ chat, turn }: { chat: Chat; turn: MakeTurn }) {
  const packages = chat("thread-dash-pin", "casa", "Encomendas", 260);
  const spec = seededSpec("card_fixture0004", true);
  const first = turn(packages, "thread-dash-pin-run1", { at: 420 });
  first.user("Onde estão as minhas encomendas?");
  first.say("Duas a caminho e uma postada:");
  first.card(spec);
  first.finish();
  const second = turn(packages, "thread-dash-pin-run2", { at: 300 });
  second.user("Fixa isso no meu painel, na aba Casa.");
  second.tool(
    "dashboard_pin",
    { threadId: packages.id, spec, ask: "Onde estão as minhas encomendas?", tabName: "Casa" },
    { pinned: true, cardId: "card_fixture0004", tab: "Casa", keptUpToDate: true },
  );
  second.say("Pronto, atualizo todo dia às 8h.");
  second.finish();

  const light = chat("thread-dash-suggest", "financas", "Conta de luz", 160);
  for (const [index, at] of [3000, 1500].entries()) {
    const before = turn(light, `thread-dash-suggest-run${index}`, { at });
    before.user("Quanto veio a conta de luz?");
    before.say(index ? "R$ 184,20, vence sexta." : "R$ 209,10, vence dia 10.");
    before.finish();
  }
  const third = turn(light, "thread-dash-suggest-run2", { at: 220 });
  third.user("E a conta de luz, quanto veio?");
  third.say("Veio menor este mês:");
  third.card(LIGHT);
  third.tool(
    "dashboard_suggest",
    { threadId: light.id, spec: LIGHT, ask: "Quanto veio a conta de luz?" },
    { shown: true, note: "The chat shows the offer." },
  );
  third.finish();
}
