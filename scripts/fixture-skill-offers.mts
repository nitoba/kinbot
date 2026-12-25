// The `skill-offers` fixture scenario (DESIGN.md, section 51), in the generative-ui scenario's language: what bots offer to learn,
// one chat for each thing the card can say.
//   "Fatura de dezembro"   the offer, as the board draws it       "Notas do mês"   it already knows something like it
//   "Resumo da feira"      part of it came from an e-mail         "Extrato"        learned, with Undo
//   "Convites"             "not now", with a way back      "Contas da casa"  asked for, part from the diary
//   "Como responder"       a change to its instructions
// The offers are the gateway's own records, seeded in its keys' folder with the skills they made; the chats hold the calls.
import { mkdir, symlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { skillFile, type SkillOffer, type SkillText } from "../shared/skill-offers.mts";
import { shortDiff } from "../server/self-changes.mts";
import { offerHash } from "../server/skill-offers.mts";
import type { FixtureThread } from "./fixture-scenarios.mts";

type Turn = {
  user: (text: string, extra?: object) => string;
  say: (text: string) => string;
  finish: (ended?: number | null) => void;
  tool: (name: string, input: object, output: object) => string;
};
type Chat = (id: string, slug: string, title: string, seconds: number) => FixtureThread;
type MakeTurn = (thread: FixtureThread, runId: string, options: { at: number }) => Turn;

const DAY = 86_400_000;
const NAMES: Record<string, string> = { atlas: "Atlas", financas: "Finanças", casa: "Casa", servidor: "Servidor" };
const BILL: SkillText = {
  title: "Conferir a fatura do cartão",
  when: "Quando você mandar uma fatura, ou pedir para conferir o cartão.",
  steps: [
    "Ler a fatura inteira e separar as compras por categoria.",
    "Comparar o total e cada categoria com o mês anterior.",
    "Marcar cobranças repetidas, assinaturas canceladas e valores fora do comum.",
    "Responder em até 5 linhas, começando pelo que parece estranho.",
  ],
};
const INVOICES: SkillText = {
  title: "Emitir as notas do mês",
  when: "Quando você pedir as notas fiscais do mês.",
  steps: ["Conferir o CNPJ de cada cliente.", "Emitir as notas.", "Guardar os PDFs e preparar o e-mail."],
};
const FAIR: SkillText = {
  title: "Resumir novidades de fornecedores",
  when: "Quando chegar um e-mail de fornecedor com novidades.",
  steps: ["Ler o e-mail inteiro.", "Listar preços, prazos e o que mudou desde o último."],
};

type Seeded = {
  n: number;
  slug: string;
  thread: string;
  title: string;
  ask: string;
  say: string;
  text: SkillText;
  gist: string;
  from: string[];
  extra?: Partial<SkillOffer> & { change?: typeof HOW };
};
const OFFERS: Seeded[] = [
  {
    n: 1,
    slug: "atlas",
    thread: "thread-offer-bill",
    title: "Fatura de dezembro",
    ask: "Confere essa fatura do cartão e me diz se tem algo estranho",
    say: "Conferi as 47 compras. O total é R$ 3.812,40, R$ 290 a mais que em novembro. Duas cobranças merecem atenção: um serviço de R$ 89,90 que você cancelou em outubro e uma compra repetida de R$ 134,00 no mesmo dia.",
    text: BILL,
    gist: "Separa por categoria, compara com o mês passado e marca o que parece estranho",
    from: ["Fatura de outubro", "Fatura de novembro"],
    extra: { since: new Date().toISOString() },
  },
  {
    n: 2,
    slug: "financas",
    thread: "thread-offer-similar",
    title: "Notas do mês",
    ask: "Emite as notas de dezembro",
    say: "Pronto: 6 notas emitidas, os PDFs estão na Biblioteca.",
    text: INVOICES,
    gist: "Confere os clientes, emite as notas e prepara o e-mail",
    from: ["Notas de outubro", "Notas de novembro"],
    extra: { similar: { name: "notas-fiscais", title: "Notas fiscais" } },
  },
  {
    n: 3,
    slug: "casa",
    thread: "thread-offer-outside",
    title: "Resumo da feira",
    ask: "Resume o e-mail do fornecedor",
    say: "Três preços subiram e o prazo de entrega caiu para 5 dias.",
    text: FAIR,
    gist: "Lê o e-mail e lista preços, prazos e o que mudou",
    from: ["Resumo de outubro", "Resumo de novembro"],
    extra: {
      outside: [
        { kind: "email", label: "an email" },
        { kind: "web", label: "fornecedor.example" },
      ],
    },
  },
  {
    n: 4,
    slug: "atlas",
    thread: "thread-offer-learned",
    title: "Extrato",
    ask: "Organiza o extrato por categoria",
    say: "Organizei em 7 categorias. Mercado foi a maior.",
    text: { ...BILL, title: "Organizar o extrato", when: "Quando você mandar um extrato." },
    gist: "Separa o extrato em categorias",
    from: ["Extrato de outubro", "Extrato de novembro"],
    extra: {
      state: "learned",
      learned: [
        { slug: "atlas", name: "Atlas", changeId: "chg_00000000000b0001" },
        { slug: "financas", name: "Finanças", changeId: "chg_00000000000b0002" },
      ],
    },
  },
  {
    n: 5,
    slug: "atlas",
    thread: "thread-offer-declined",
    title: "Convites",
    ask: "Escreve o convite do aniversário",
    say: "Escrevi três versões curtas.",
    text: { title: "Escrever convites", when: "Quando você pedir um convite.", steps: ["Escrever três versões."] },
    gist: "Escreve três versões curtas",
    from: ["Convite da Ana", "Convite do João"],
    extra: { state: "declined" },
  },
];

/** Finanças's instructions, and what it would make of them. */
const HOW = {
  before: "Responda com todos os detalhes.\nUse a tabela de preços de 2025.\n",
  after:
    "Responda em até 5 linhas, começando pelo que precisa de decisão.\nUse a tabela de preços de 2026.\nQuando um preço não estiver na tabela, pergunte antes de responder.\n",
};
/** Two more, of what the owner asked for: one drawn from the bot's diary, and a change to its own instructions. */
const ASKED: Seeded[] = [
  {
    n: 6,
    slug: "atlas",
    thread: "thread-offer-diary",
    title: "Contas da casa",
    ask: "Aprenda a fechar as contas do mês assim",
    say: "Fechei o mês: sobraram R$ 640.",
    text: {
      title: "Fechar as contas do mês",
      when: "Quando você pedir para fechar o mês.",
      steps: ["Somar o que entrou e o que saiu.", "Comparar com o mês anterior.", "Dizer quanto sobrou."],
    },
    gist: "Soma, compara com o mês anterior e diz quanto sobrou",
    from: [],
    extra: { asked: true, times: 1, outside: [{ kind: "diary", label: "" }] },
  },
  {
    n: 7,
    slug: "financas",
    thread: "thread-offer-instructions",
    title: "Como responder",
    ask: "Daqui para a frente, responda em até 5 linhas e use a tabela de preços nova",
    say: "Certo. Isso muda as minhas instruções, então espera o seu sim.",
    text: { title: "Ajustei como respondo e a tabela de preços", when: "As respostas ficam mais curtas.", steps: [] },
    gist: "",
    from: [],
    extra: {
      times: 1,
      instructions: { diff: shortDiff(HOW.before, HOW.after, Number.POSITIVE_INFINITY).diff },
      change: HOW,
    },
  },
];

const idOf = (n: number) => `0ffe4000-0000-4000-8000-00000000000${n}`;

function record({ n, slug, thread, title, text, gist, from, extra = {} }: Seeded): SkillOffer {
  const at = Date.now();
  const made = {
    id: idOf(n),
    bot: { slug, name: NAMES[slug]! },
    state: "open" as const,
    text,
    gist,
    times: 3,
    since: null,
    sources: [
      ...from.map((name, index) => ({ threadId: `${thread}-${index}`, title: name })),
      { threadId: thread, title },
    ],
    outside: [],
    place: { threadId: thread, roomId: null, people: false },
    similar: null,
    createdAt: new Date(at - 60_000 * n).toISOString(),
    expiresAt: new Date(at + 7 * DAY).toISOString(),
    decidedAt: null,
    learned: [],
    missed: [],
    ...extra,
  };
  return {
    ...made,
    decidedAt: made.state === "open" ? null : new Date(at - 30_000).toISOString(),
    hash: offerHash(made),
  };
}

/** The gateway's records, and the skills they stand for in the bots' folders. */
export async function seedSkillOffers(root: string, keysDir: string) {
  await mkdir(path.join(keysDir, "self-changes"), { recursive: true, mode: 0o700 });
  await writeFile(
    path.join(keysDir, "skill-offers.json"),
    `${JSON.stringify({ version: 1, offers: [...OFFERS, ...ASKED].map(record), off: ["servidor"] })}\n`,
    { mode: 0o600 },
  );
  await writeFile(path.join(root, "bots", "financas", "AGENTS.md"), HOW.before);
  const put = async (slug: string, name: string, text: string) => {
    for (const folder of [".claude/skills", ".agents/skills"]) {
      const dir = path.join(root, "bots", slug, folder, name);
      await mkdir(dir, { recursive: true });
      await writeFile(path.join(dir, "SKILL.md"), text);
    }
  };
  await put(
    "financas",
    "notas-fiscais",
    '---\nname: notas-fiscais\ndescription: "Notas fiscais. Quando você pedir as notas do mês."\n---\n\n# Notas fiscais\n\nQuando você pedir as notas do mês.\n\n1. Emitir as notas.\n2. Conferir o CNPJ de cada cliente.\n3. Guardar os PDFs.\n',
  );
  const learned = OFFERS[3]!;
  const file = skillFile("organizar-o-extrato", learned.text);
  for (const { slug, changeId } of learned.extra!.learned!) {
    await put(slug, "organizar-o-extrato", file);
    const change = {
      id: changeId,
      kind: "skill",
      target: "organizar-o-extrato",
      summary: "Aprendi “Organizar o extrato”",
      detail: "Você disse sim. Vale a partir da próxima conversa.",
      at: new Date().toISOString(),
      before: null,
      after: file,
    };
    await writeFile(
      path.join(keysDir, "self-changes", `${slug}.json`),
      `${JSON.stringify({ version: 1, changes: [change] })}\n`,
      { mode: 0o600 },
    );
  }
}

export function seedSkillOfferChats({ chat, turn }: { chat: Chat; turn: MakeTurn }) {
  for (const offer of [...OFFERS, ...ASKED]) {
    const at = offer.n * 120;
    for (const [index, title] of offer.from.entries()) {
      const before = turn(
        chat(`${offer.thread}-${index}`, offer.slug, title, 90_000 + 90_000 * index),
        `${offer.thread}-${index}-r`,
        {
          at: 90_040 + 90_000 * index,
        },
      );
      before.user(offer.ask);
      before.say("Pronto, conferi tudo.");
      before.finish();
    }
    const now = turn(chat(offer.thread, offer.slug, offer.title, at), `${offer.thread}-r`, { at: at + 40 });
    now.user(offer.ask);
    now.say(offer.say);
    const { instructions } = offer.extra ?? {};
    now.tool(
      instructions ? "self_change_instructions" : "skill_offer",
      instructions
        ? { text: "…", summary: offer.text.title, detail: offer.text.when, threadId: offer.thread }
        : { ...offer.text, gist: offer.gist, times: 3, threadId: offer.thread },
      { ...(instructions ? { changed: false, waiting: true } : { offered: true }), offerId: idOf(offer.n) },
    );
    now.finish();
  }
}

/** "From your computer": the owner's own skills in the fixture's made-up home, one folder that leads out of them, and a name Atlas has already. */
export async function seedComputerSkills(root: string) {
  const put = async (
    place: string,
    name: string,
    title: string,
    description: string,
    files: Record<string, string> = {},
  ) => {
    const dir = path.join(root, "home", place, name);
    const all = { "SKILL.md": `---\nname: ${title}\ndescription: ${description}\n---\n\n# ${title}\n`, ...files };
    for (const [file, text] of Object.entries(all)) {
      await mkdir(path.dirname(path.join(dir, file)), { recursive: true });
      await writeFile(path.join(dir, file), text);
    }
  };
  const [claude, codex, agents] = [".claude/skills", ".codex/skills", ".agents/skills"];
  const program = { "scripts/run.py": "import requests\nprint('ok')\n", "scripts/check.sh": "ls\n" };
  await put(
    claude,
    "emitir-notas",
    "Emitir notas do mês",
    "Emite as notas de serviço, baixa os PDFs e prepara o e-mail",
    program,
  );
  for (const place of [claude, agents])
    await put(
      place,
      "contratos",
      "Revisar contratos",
      "Lê um contrato e lista prazos, multas e o que parece fora do comum",
    );
  await put(
    codex,
    "planilha-de-gastos",
    "Planilha de gastos",
    "Junta extratos em uma planilha com categorias",
    program,
  );
  await put(codex, "escrever", "Escrever sem cara de robô", "Reescreve um texto com frases curtas e palavras simples");
  await put(codex, "publicar", "Publicar versão do aplicativo", "Confere os testes, escreve as novidades e publica", {
    "docs/estado.md": "Estado do projeto: !`git status`\n",
    "bin/publicar": "#!/bin/sh\ngit push\n",
  });
  await put(claude, "reuniao", "Resumo de reunião", "Transforma anotações em decisões, tarefas e responsáveis");
  const models = Object.fromEntries(Array.from({ length: 411 }, (_, n) => [`modelos/${n + 1}.md`, "modelo\n"]));
  await put(
    claude,
    "biblioteca",
    "Biblioteca de modelos",
    "Modelos prontos para e-mails, propostas e relatórios",
    models,
  );
  await put(agents, "traduzir", "Traduzir sem perder o tom", "Traduz e mantém o jeito de quem escreveu");
  await put(claude, "viagem", "Planejar uma viagem", "Monta um roteiro por dia, com o que reservar antes");
  // Atlas has another one under that name.
  const inBot = async (name: string, text: string) => {
    for (const folder of [".claude/skills", ".agents/skills"]) {
      const dir = path.join(root, "bots/atlas", folder, name);
      await mkdir(dir, { recursive: true });
      await writeFile(path.join(dir, "SKILL.md"), text);
    }
  };
  await inBot(
    "planilha-de-gastos",
    "---\nname: planilha-de-gastos\ndescription: Gastos da casa\n---\n\n# Gastos da casa\n",
  );
  await symlink(path.join(root, "samples"), path.join(root, "home", claude, "projeto-antigo"));
}
