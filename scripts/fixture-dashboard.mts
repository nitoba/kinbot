// The `dashboard` fixture scenario (#307, board "43 · Painel de cartões"): the generative-ui scenario's bots and chats (so every
// card there has "Pin to dashboard"), and a dashboard kept the way the gateway keeps it (<appDir>/dashboard.json) with three tabs
// and a card in each state: up to date, updating, stale because the computer was off, stale because an app is disconnected,
// pinned as it is, wide and small, three of them on Home. Its routines are not in the fake T3: only the cards are.
import { writeFile } from "node:fs/promises";
import path from "node:path";
import type { UiSpec } from "../shared/ui-spec.mts";

type Words = { en: string; pt: string };
const w = (en: string, pt: string): Words => ({ en, pt });

type Seed = {
  id: string;
  tab: 0 | 1 | 2;
  bot: string;
  title: Words;
  ask: Words;
  size: "small" | "wide";
  home?: boolean;
  /** How long ago it was updated, in minutes. */
  ago: number;
  routine: boolean;
  refreshing?: boolean;
  stale?: { reason: "off" | "app"; app?: string };
  spec: (pt: boolean) => UiSpec;
};

const card = (title: string, children: string[], elements: UiSpec["elements"]): UiSpec => ({
  root: "c",
  elements: { c: { type: "Card", props: { title }, children }, ...elements },
});

const TABS: Words[] = [w("Home", "Casa"), w("Money", "Dinheiro"), w("Health", "Saúde")];

const SEEDS: Seed[] = [
  {
    id: "card_fixture0001",
    tab: 0,
    bot: "financas",
    title: w("Spending this month", "Gastos do mês"),
    ask: w("How much have I spent this month?", "Quanto eu gastei este mês até agora?"),
    size: "wide",
    home: true,
    ago: 4 * 60,
    routine: true,
    spec: (pt) =>
      card(pt ? "Gastos do mês" : "Spending this month", ["s", "chart"], {
        s: {
          type: "Stat",
          props: {
            prefix: pt ? "R$" : "$",
            value: pt ? "3.184" : "3,184",
            note: pt ? "gastos de dezembro · R$ 412 a menos que novembro" : "December · $412 less than November",
          },
        },
        chart: {
          type: "Chart",
          props: {
            kind: "line",
            label: pt ? "Gastos por dia em dezembro" : "Spending per day in December",
            series: [
              {
                name: pt ? "Gastos" : "Spending",
                values: [80, 120, 95, 160, 130, 170, 140, 150, 110, 210, 160, 190],
                color: "orange",
              },
            ],
          },
        },
      }),
  },
  {
    id: "card_fixture0002",
    tab: 0,
    bot: "atlas",
    title: w("Weather today", "Tempo hoje"),
    ask: w("What's the weather today?", "Como está o tempo hoje?"),
    size: "wide",
    home: true,
    ago: 20,
    routine: true,
    spec: (pt) =>
      card(pt ? "Tempo hoje" : "Weather today", ["now", "hours"], {
        now: { type: "Stat", props: { value: "27°", note: pt ? "Sol, chuva às 17:00" : "Sunny, rain at 5 pm" } },
        hours: { type: "Grid", props: { columns: 4, gap: "sm" }, children: ["h9", "h12", "h15", "h17"] },
        h9: { type: "Stat", props: { label: "9:00", value: "24°" } },
        h12: { type: "Stat", props: { label: "12:00", value: "27°" } },
        h15: { type: "Stat", props: { label: "15:00", value: "28°" } },
        h17: { type: "Stat", props: { label: "17:00", value: "22°" } },
      }),
  },
  {
    id: "card_fixture0003",
    tab: 0,
    bot: "financas",
    title: w("Bills due", "Contas em aberto"),
    ask: w("Which bills are still open?", "Quais contas ainda estão em aberto?"),
    size: "small",
    ago: 4 * 60,
    routine: true,
    refreshing: true,
    spec: (pt) =>
      card(pt ? "Contas em aberto" : "Bills due", ["t"], {
        t: {
          type: "Table",
          props: {
            columns: [
              { label: pt ? "Conta" : "Bill" },
              { label: pt ? "Valor" : "Amount", align: "end" },
              { label: pt ? "Vence" : "Due", align: "end" },
            ],
            rows: pt
              ? [
                  ["Luz", "R$ 184,20", "sex"],
                  ["Internet", "R$ 119,90", "seg"],
                  ["Condomínio", "R$ 820,00", "dia 15"],
                  ["Cartão", "R$ 1.240,00", "dia 20"],
                ]
              : [
                  ["Electricity", "$184.20", "Fri"],
                  ["Internet", "$119.90", "Mon"],
                  ["Rent", "$820.00", "15th"],
                  ["Card", "$1,240.00", "20th"],
                ],
          },
        },
      }),
  },
  {
    id: "card_fixture0004",
    tab: 0,
    bot: "casa",
    title: w("Packages", "Encomendas"),
    ask: w("Where are my packages?", "Onde estão as minhas encomendas?"),
    size: "small",
    ago: 26 * 60,
    routine: true,
    stale: { reason: "off" },
    spec: (pt) =>
      card(pt ? "Encomendas" : "Packages", ["l"], {
        l: {
          type: "List",
          props: {
            items: pt
              ? [
                  { title: "Fone Bluetooth", description: "saiu para entrega", trailing: "hoje", icon: "package" },
                  { title: "Capa do celular", description: "em trânsito", trailing: "qui", icon: "package" },
                  { title: "Livro", description: "postado", trailing: "seg", icon: "package" },
                ]
              : [
                  {
                    title: "Bluetooth headphones",
                    description: "out for delivery",
                    trailing: "today",
                    icon: "package",
                  },
                  { title: "Phone case", description: "in transit", trailing: "Thu", icon: "package" },
                  { title: "Book", description: "shipped", trailing: "Mon", icon: "package" },
                ],
          },
        },
      }),
  },
  {
    id: "card_fixture0005",
    tab: 0,
    bot: "viagens",
    title: w("Monitor price", "Preço do monitor"),
    ask: w("How much is the monitor now?", "Quanto está o monitor agora?"),
    size: "small",
    home: true,
    ago: 3 * 24 * 60,
    routine: false,
    spec: (pt) =>
      card(pt ? "Preço do monitor" : "Monitor price", ["s"], {
        s: {
          type: "Stat",
          props: {
            prefix: pt ? "R$" : "$",
            value: pt ? "1.899" : "1,899",
            note: pt ? "era R$ 2.159" : "was $2,159",
            tone: "good",
            trend: [2159, 2159, 2120, 2080, 2080, 1990, 1899],
          },
        },
      }),
  },
  {
    id: "card_fixture0006",
    tab: 1,
    bot: "financas",
    title: w("Investments", "Investimentos"),
    ask: w("How are my investments doing?", "Como estão os meus investimentos?"),
    size: "wide",
    ago: 2 * 60,
    routine: true,
    stale: { reason: "app", app: "Nubank" },
    spec: (pt) =>
      card(pt ? "Investimentos" : "Investments", ["b"], {
        b: {
          type: "BarList",
          props: {
            items: [
              {
                label: pt ? "Tesouro" : "Bonds",
                value: 18200,
                valueLabel: pt ? "R$ 18.200" : "$18,200",
                color: "teal",
              },
              { label: pt ? "Ações" : "Stocks", value: 9400, valueLabel: pt ? "R$ 9.400" : "$9,400", color: "orange" },
              { label: pt ? "Reserva" : "Savings", value: 6100, valueLabel: pt ? "R$ 6.100" : "$6,100", color: "blue" },
            ],
          },
        },
      }),
  },
];

/** A seeded card's spec, for the chats where its bot pins it (fixture-dashboard-chats.mts). */
export function seededSpec(id: string, pt: boolean): UiSpec {
  return SEEDS.find((seed) => seed.id === id)!.spec(pt);
}

/** Writes the file the gateway reads, in the fixture's language. */
export async function seedDashboard(root: string, locale: "en" | "pt" = "en"): Promise<void> {
  const pt = locale === "pt";
  const now = Date.now();
  const at = (minutes: number) => new Date(now - minutes * 60_000).toISOString();
  const tabs = TABS.map((name, index) => ({ id: `tab_fixture${index}`, name: pt ? name.pt : name.en }));
  const cards = SEEDS.map((seed) => ({
    id: seed.id,
    tabId: tabs[seed.tab]!.id,
    bot: seed.bot,
    threadId: `thread-${seed.bot}`,
    itemId: null,
    title: pt ? seed.title.pt : seed.title.en,
    spec: seed.spec(pt),
    ask: pt ? seed.ask.pt : seed.ask.en,
    size: seed.size,
    home: seed.home === true,
    pinnedAt: at(seed.ago + 7 * 24 * 60),
    updatedAt: at(seed.ago),
    routine: seed.routine ? { taskId: `fixture-dash-${seed.id}`, time: "08:00" } : null,
    refreshing: seed.refreshing ? at(0.2) : null,
    stale: seed.stale
      ? { reason: seed.stale.reason, at: at(60), ...(seed.stale.app ? { app: seed.stale.app } : {}) }
      : null,
  }));
  await writeFile(
    path.join(root, "bots/.botapp/dashboard.json"),
    JSON.stringify({ version: 1, tabs, cards, removed: [], declined: [] }, null, 2) + "\n",
  );
}
