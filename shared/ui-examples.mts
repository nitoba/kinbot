// (#204) The six cards of board 26 · Generative UI · Examples, written as a bot would write them: one spec each, composed
// from the catalog (`ui-spec.mts`). The fixture shows them, the tests check that the catalog can say all of them, and the
// tool's description points a bot at the same shapes. The words are Portuguese, like the board: they are the bot's, not
// Kinbot's (the card's own words, like "Show options", are in the catalogs).
import type { UiSpec } from "./ui-spec.mts";

type Element = UiSpec["elements"][string];
const el = (type: string, props: Record<string, unknown> = {}, children?: string[], footer?: string[]): Element => ({
  type,
  props,
  ...(children ? { children } : {}),
  ...(footer ? { slots: { footer } } : {}),
});

const plan = (
  key: string,
  name: string,
  price: string,
  summary: string,
  cpu: [string, number],
  memory: [string, number],
  disk: [string, number],
  badge?: string,
) => ({
  [key]: el(
    "Option",
    {
      value: name.slice(-1).toLowerCase(),
      label: name,
      description: summary,
      trailing: `R$ ${price}`,
      ...(badge ? { badge } : {}),
    },
    [`${key}-price`, `${key}-cpu`, `${key}-mem`, `${key}-disk`],
  ),
  [`${key}-price`]: el("Stat", { prefix: "R$", value: price, suffix: "por mês" }),
  [`${key}-cpu`]: el("Progress", { label: "Processador", valueLabel: cpu[0], value: cpu[1] }),
  [`${key}-mem`]: el("Progress", { label: "Memória", valueLabel: memory[0], value: memory[1] }),
  [`${key}-disk`]: el("Progress", { label: "Disco", valueLabel: disk[0], value: disk[1] }),
});

/** Choose and compare: three plans side by side, the one the bot recommends already marked. */
export const PLANS: UiSpec = {
  root: "card",
  elements: {
    card: el(
      "Card",
      {
        title: "Escolha um plano de servidor",
        subtitle: "Comparei com o que você usa hoje",
        icon: "server",
        hint: "Dá para trocar de plano depois",
      },
      ["plans", "note"],
      ["go"],
    ),
    plans: el("Choice", { name: "plan", layout: "cards", default: ["b"] }, ["a", "b", "c"]),
    ...plan("a", "Plano A", "29", "1 vCPU, 2 GB", ["1 vCPU", 25], ["2 GB", 25], ["40 GB", 25]),
    ...plan("b", "Plano B", "42", "2 vCPU, 4 GB", ["2 vCPU", 50], ["4 GB", 50], ["80 GB", 50], "Indicado"),
    ...plan("c", "Plano C", "89", "4 vCPU, 8 GB", ["4 vCPU", 100], ["8 GB", 100], ["160 GB", 100]),
    note: el("Note", {
      text: "Em dezembro você chega perto de 3 GB de memória. O B passa com folga, e o A ficaria no limite.",
    }),
    go: el("Button", {
      label: "Continuar com o B",
      variant: "primary",
      answer: "Vou com o {plan}",
      receipt: "{plan} escolhido",
    }),
  },
};

const days = [
  ["seg", "8", 0, true],
  ["ter", "9", 3, false],
  ["qua", "10", 1, false],
  ["qui", "11", 3, false],
  ["sex", "12", 3, false],
  ["sáb", "13", 1, false],
  ["dom", "14", 0, true],
] as const;
const slots = [
  ["Manhã", "8h", false],
  ["Manhã", "10h", false],
  ["Manhã", "11h", false],
  ["Tarde", "14h", false],
  ["Tarde", "15h", false],
  ["Tarde", "16h", true],
] as const;

/** Book a time: days with their openings, times in two runs, a reminder, two buttons. */
export const SCHEDULE: UiSpec = {
  root: "card",
  elements: {
    card: el(
      "Card",
      {
        title: "Agendar a revisão do carro",
        subtitle: "Oficina do Beto · leva uns 40 minutos",
        icon: "calendar",
        value: "R$ 180",
        hint: "Sexta, 12 de dezembro, às 10h",
      },
      ["day", "slot", "remind"],
      ["later", "book"],
    ),
    day: el(
      "Choice",
      { name: "day", layout: "days", default: ["12"] },
      days.map(([, number]) => `d${number}`),
    ),
    ...Object.fromEntries(
      days.map(([weekday, number, dots, off]) => [
        `d${number}`,
        el("Option", { value: number, label: number, description: weekday, dots, disabled: off }),
      ]),
    ),
    slot: el(
      "Choice",
      { name: "slot", layout: "chips", default: ["10h"] },
      slots.map(([, time]) => `s${time}`),
    ),
    ...Object.fromEntries(
      slots.map(([group, time, off]) => [
        `s${time}`,
        el("Option", {
          value: time,
          label: time,
          group,
          groupIcon: group === "Manhã" ? "sun" : "cloud",
          disabled: off,
        }),
      ]),
    ),
    remind: el("Toggle", {
      name: "remind",
      label: "Me lembrar no dia anterior",
      description: "Mando uma mensagem na quinta, às 18h",
      icon: "bell",
      default: true,
    }),
    later: el("Button", { label: "Agora não", variant: "quiet", answer: "Agora não" }),
    book: el("Button", {
      label: "Agendar",
      variant: "primary",
      answer: "Agendar para o dia {day}, às {slot}. Lembrete: {remind}",
      receipt: "Agendado: dia {day}, às {slot}",
    }),
  },
};

/** Follow a problem: a figure, a chart with the cause marked, three small figures, the slowest pages. */
export const INCIDENT: UiSpec = {
  root: "card",
  elements: {
    card: el(
      "Card",
      {
        title: "Servidor de produção",
        subtitle: "Atualizado agora",
        icon: "server",
        hint: "Voltar a versão leva uns 2 minutos",
      },
      ["time", "chart", "figures", "slow"],
      ["logs", "revert"],
    ),
    time: el("Stat", { label: "Tempo de resposta", value: "820 ms", delta: "4 vezes mais lento", tone: "warning" }),
    chart: el("Chart", {
      kind: "area",
      label: "Tempo de resposta nas últimas 24 horas: estável até as 18h02, quando o deploy o multiplicou por quatro",
      series: [
        {
          name: "Tempo de resposta",
          color: "amber",
          values: [
            190, 180, 210, 185, 200, 195, 205, 190, 198, 200, 192, 205, 196, 188, 530, 640, 590, 700, 620, 760, 700,
            790, 740, 820,
          ],
        },
      ],
      ticks: ["ontem 11h", "18h", "agora"],
      marker: { index: 14, label: "Deploy às 18h02" },
      unit: "ms",
    }),
    figures: el("Grid", { columns: 3 }, ["errors", "cpu", "disk"]),
    errors: el("Stat", {
      label: "Erros por hora",
      value: "12",
      delta: "9 a mais que ontem",
      tone: "bad",
      trend: [3, 3, 4, 3, 6, 5, 9, 12],
    }),
    cpu: el("Stat", { label: "Processador", value: "38%", delta: "normal", trend: [40, 36, 41, 37, 39, 38] }),
    disk: el("Stat", { label: "Disco", value: "72%", delta: "sobram 22 GB", trend: [64, 66, 68, 70, 71, 72] }),
    slow: el("Group", { label: "Páginas mais lentas" }, ["pages"]),
    pages: el("BarList", {
      mono: true,
      items: [
        { label: "/api/orders", value: 820, valueLabel: "820 ms", color: "red" },
        { label: "/api/search", value: 310, valueLabel: "310 ms", color: "gray" },
        { label: "/api/login", value: 140, valueLabel: "140 ms", color: "gray" },
      ],
    }),
    logs: el("Button", { label: "Ver registros", variant: "quiet", answer: "Mostre os registros do servidor" }),
    revert: el("Button", {
      label: "Reverter o deploy",
      variant: "primary",
      icon: "refresh",
      answer: "Reverta o deploy das 18h02",
      receipt: "Reverter o deploy",
    }),
  },
};

/** Pick a flight: each option a row with the times, the stops and the price. */
export const FLIGHTS: UiSpec = {
  root: "card",
  elements: {
    card: el(
      "Card",
      {
        title: "Ida para Florianópolis",
        subtitle: "Sexta, 19 de dezembro · 1 pessoa",
        icon: "plane",
        hint: "Só compro depois que você confirmar",
      },
      ["flight", "note"],
      ["more", "buy"],
    ),
    flight: el("Choice", { name: "flight", layout: "rows", default: ["f1"] }, ["f1", "f2", "f3"]),
    f1: el("Option", {
      value: "f1",
      label: "08:10 → 09:25",
      description: "CGH → FLN · 1h15 · direto",
      badge: "Melhor horário",
      trailing: "R$ 412",
      icon: "plane",
    }),
    f2: el("Option", {
      value: "f2",
      label: "06:00 → 09:40",
      description: "CGH → FLN · 3h40 · 1 parada",
      trailing: "R$ 368",
      icon: "plane",
    }),
    f3: el("Option", {
      value: "f3",
      label: "19:30 → 20:45",
      description: "CGH → FLN · 1h15 · direto",
      trailing: "R$ 540",
      icon: "plane",
    }),
    note: el("Note", {
      text: "Esse preço costuma subir na próxima semana. Nos últimos três anos, subiu uns 18%.",
      icon: "info",
    }),
    more: el("Button", { label: "Ver mais 9", variant: "quiet", answer: "Mostre os outros 9 voos" }),
    buy: el("Button", {
      label: "Reservar por R$ 412",
      variant: "primary",
      answer: "Reserve o voo das {flight}",
      receipt: "Voo das {flight}",
    }),
  },
};

/** Follow a process: the steps, the one running with its progress, and a question about what comes next. */
export const MIGRATION: UiSpec = {
  root: "card",
  elements: {
    card: el(
      "Card",
      {
        title: "Mudar o site de servidor",
        subtitle: "Passo 3 de 5 · faltam uns 20 minutos",
        icon: "route",
        hint: "Dá para mudar até a hora da troca",
      },
      ["steps", "line", "when"],
      ["confirm"],
    ),
    steps: el("Steps", {
      items: [
        { title: "Copiar os arquivos", meta: "2 min", state: "done" },
        { title: "Copiar o banco de dados", meta: "6 min", state: "done" },
        {
          title: "Testar no endereço provisório",
          meta: "agora",
          state: "now",
          text: "novo.meusite.com/contato",
          progress: 75,
          progressLabel: "18 de 24 páginas conferidas",
        },
        { title: "Trocar o domínio", meta: "uns 5 min", state: "next" },
        { title: "Desligar o servidor antigo", state: "next" },
      ],
    }),
    line: el("Divider"),
    when: el("Group", { label: "Quando eu troco o domínio?" }, ["timing"]),
    timing: el("Choice", { name: "timing", layout: "rows", default: ["night"] }, ["now", "night", "tell"]),
    now: el("Option", {
      value: "now",
      label: "Assim que o teste passar",
      description: "O site pode piscar por uns segundos",
      icon: "zap",
    }),
    night: el("Option", {
      value: "night",
      label: "Hoje à noite, às 2h",
      description: "Quase ninguém acessa nesse horário",
      icon: "moon",
    }),
    tell: el("Option", { value: "tell", label: "Só me avise", description: "Você decide depois", icon: "bell" }),
    confirm: el("Button", {
      label: "Confirmar horário",
      variant: "primary",
      answer: "Troque o domínio: {timing}",
      receipt: "{timing}",
    }),
  },
};

/** Understand spending: a total, where it went, and one thing worth doing about it. */
export const SPENDING: UiSpec = {
  root: "card",
  elements: {
    card: el(
      "Card",
      {
        title: "Para onde foi seu dinheiro",
        subtitle: "Novembro · cartão e conta",
        icon: "wallet",
        hint: "Posso cuidar disso por você",
      },
      ["total", "parts", "tip"],
      ["look", "cancel"],
    ),
    total: el("Stat", {
      label: "Você gastou",
      value: "R$ 4.280",
      delta: "↓ R$ 620 a menos que outubro",
      deltaAt: "end",
      tone: "good",
    }),
    parts: el("BarList", {
      stacked: true,
      items: [
        {
          label: "Casa",
          detail: "aluguel, luz, internet",
          value: 1990,
          valueLabel: "R$ 1.990",
          color: "orange",
          icon: "home",
        },
        { label: "Mercado", detail: "14 compras", value: 1100, valueLabel: "R$ 1.100", color: "teal", icon: "receipt" },
        { label: "Saúde", detail: "plano e farmácia", value: 690, valueLabel: "R$ 690", color: "pink", icon: "heart" },
        { label: "Outros", detail: "9 compras", value: 500, valueLabel: "R$ 500", color: "gray", icon: "box" },
      ],
    }),
    tip: el("Note", {
      text: "Duas assinaturas de vídeo não são abertas desde agosto. Cancelar as duas economiza R$ 74 por mês.",
      icon: "lightbulb",
    }),
    look: el("Button", { label: "Ver as compras", variant: "quiet", answer: "Mostre as compras de novembro" }),
    cancel: el("Button", {
      label: "Cancelar as duas",
      variant: "primary",
      answer: "Cancele as duas assinaturas de vídeo",
      receipt: "Assinaturas: cancelar as duas",
    }),
  },
};

/** A form: what a card with fields looks like, including the one a person can get wrong. */
export const FORM: UiSpec = {
  root: "card",
  elements: {
    card: el(
      "Card",
      {
        title: "Quase lá",
        subtitle: "Preciso de três coisas para reservar",
        icon: "mail",
        hint: "Só uso para esta reserva",
      },
      ["name", "city", "email", "copy"],
      ["send"],
    ),
    name: el("TextField", { name: "name", label: "Nome", placeholder: "Como te chamam?", required: true }),
    city: el("Choice", { name: "city", label: "Cidade", layout: "select", default: ["sp"] }, ["sp", "rj", "bh"]),
    sp: el("Option", { value: "sp", label: "São Paulo" }),
    rj: el("Option", { value: "rj", label: "Rio de Janeiro" }),
    bh: el("Option", { value: "bh", label: "Belo Horizonte" }),
    email: el("TextField", { name: "email", label: "E-mail", kind: "email", required: true }),
    copy: el("Toggle", { name: "copy", label: "Fazer cópia", style: "checkbox" }),
    send: el("Button", {
      label: "Enviar",
      variant: "primary",
      answer: "Meu nome é {name}, moro em {city} e meu e-mail é {email}",
      receipt: "Dados enviados",
    }),
  },
};

/** Every piece that isn't in the six cards: a long table (the rest on demand), an empty one, a bar chart, a picture, a link, badges, the buttons. */
export const PIECES: UiSpec = {
  root: "card",
  elements: {
    card: el(
      "Card",
      {
        title: "Compras de novembro",
        subtitle: "Cartão e conta · 12 compras",
        icon: "receipt",
        hint: "Mostrando as maiores",
      },
      ["badges", "table", "empty", "chart", "picture", "link"],
      ["delete", "keep", "go"],
    ),
    badges: el("Stack", { direction: "row", gap: "sm" }, ["b1", "b2", "b3", "b4", "b5"]),
    b1: el("Badge", { text: "Indicado", tone: "success" }),
    b2: el("Badge", { text: "Pago", tone: "success", icon: "check" }),
    b3: el("Badge", { text: "Lento", tone: "warning", icon: "warning" }),
    b4: el("Badge", { text: "Falhou", tone: "danger" }),
    b5: el("Badge", { text: "9 compras" }),
    table: el("Table", {
      caption: "Compras",
      columns: [{ label: "Compra" }, { label: "Dia" }, { label: "Valor", align: "end" }],
      rows: [
        ["Mercado da esquina", "28 nov", "R$ 184"],
        ["Farmácia", "26 nov", "R$ 62"],
        ["Posto", "25 nov", "R$ 210"],
        ["Padaria", "24 nov", "R$ 18"],
        ["Livraria", "22 nov", "R$ 96"],
        ["Cinema", "21 nov", "R$ 54"],
        ["Mercado da esquina", "19 nov", "R$ 131"],
        ["Posto", "18 nov", "R$ 198"],
        ["Feira", "16 nov", "R$ 47"],
        ["Farmácia", "15 nov", "R$ 33"],
        ["Padaria", "14 nov", "R$ 21"],
        ["Mercado da esquina", "12 nov", "R$ 152"],
      ],
    }),
    empty: el("Table", {
      columns: [{ label: "Compra" }, { label: "Valor", align: "end" }],
      rows: [],
      empty: "Nenhuma compra nesse dia",
    }),
    chart: el("Chart", {
      kind: "bar",
      label: "Gasto por semana em novembro",
      series: [{ name: "Gasto", color: "teal", values: [820, 1240, 960, 1260] }],
      ticks: ["sem 1", "sem 2", "sem 3", "sem 4"],
      unit: "R$",
    }),
    picture: el("Image", {
      src: "https://images.example.com/cupom.png",
      alt: "Foto do cupom do mercado",
      caption: "Cupom de 28 de novembro",
    }),
    link: el("Link", { label: "Abrir o extrato completo", href: "https://example.com/extrato" }),
    delete: el("Button", { label: "Apagar", variant: "danger", answer: "Apague essas compras" }),
    keep: el("Button", { label: "Manter", variant: "soft", answer: "Mantenha tudo como está" }),
    go: el("Button", { label: "Ver mais", variant: "quiet", answer: "Mostre as próximas compras" }),
  },
};

export const UI_EXAMPLES = {
  plans: PLANS,
  schedule: SCHEDULE,
  incident: INCIDENT,
  flights: FLIGHTS,
  migration: MIGRATION,
  spending: SPENDING,
  form: FORM,
  pieces: PIECES,
} as const;
