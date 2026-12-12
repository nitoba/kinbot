// What Home's "To read" (#292) shows in the fixture: three results of routines, one of each kind of card (words, a table, a
// figure), kept the way the gateway keeps them (<appDir>/to-read.json). The routines' own runs are not in the fake T3.
import { writeFile } from "node:fs/promises";
import path from "node:path";

type Seed = { title: string; at: number; en: string; pt: string };
const SEEDS: Seed[] = [
  {
    title: "Resumo da manhã",
    at: 3 * 3_600_000,
    en: "Good morning! Three things today: the dentist moved to 4:30 pm, the electricity bill is due Friday and Ana answered about the trip.",
    pt: "Bom dia! Três coisas hoje: o dentista mudou para 16h30, a conta de luz vence sexta e a Ana respondeu sobre a viagem.",
  },
  {
    title: "Contas da semana",
    at: 2.4 * 3_600_000,
    en: "| Bill | Amount | Due |\n| --- | --- | --- |\n| Electricity | **$184.20** | Fri |\n| Internet | **$119.90** | Mon |\n| Rent | **$820.00** | 15th |",
    pt: "| Conta | Valor | Vence |\n| --- | --- | --- |\n| Luz | **R$ 184,20** | sex |\n| Internet | **R$ 119,90** | seg |\n| Condomínio | **R$ 820,00** | dia 15 |",
  },
  {
    title: "Preço do monitor",
    at: 1.4 * 3_600_000,
    en: "# $1,899 was $2,159\n\nDown 12% at the store you bookmarked. Want me to buy it?",
    pt: "# R$ 1.899 era R$ 2.159\n\nCaiu 12% na loja que você marcou. Quer que eu compre?",
  },
];

/** Writes the file for the first bots of the scenario, newest last in the list (the gateway sorts them itself). */
export async function seedToRead(root: string, slugs: readonly string[], locale: "en" | "pt" = "en"): Promise<void> {
  const now = Date.now();
  const items = SEEDS.slice(0, slugs.length).map((seed, index) => {
    const bot = slugs[index]!;
    return {
      id: `thread-${bot}:fixture-run-${index}`,
      taskId: `fixture-task-${index}`,
      title: seed.title,
      bot,
      threadId: `thread-${bot}`,
      runId: `fixture-run-${index}`,
      at: new Date(now - seed.at).toISOString(),
      text: locale === "pt" ? seed.pt : seed.en,
      readAt: null,
    };
  });
  await writeFile(path.join(root, "bots/.botapp/to-read.json"), JSON.stringify({ version: 1, items }, null, 2) + "\n");
}
