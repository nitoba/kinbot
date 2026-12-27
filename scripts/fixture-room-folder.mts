// Seeds a room whose bots work in one project folder (beta, `roomFolder`), in the "rooms" scenario: eight bots that make videos, their
// folder on disk, and topics in each group of the room's panel (one waits for an answer, two are at work, one is idle, one resolved).
// Everything goes through the gateway's own routes; what the bots answer is `folderReply`, which the fake T3 asks. Invented data only.
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import type { SeedFixture } from "./fixture-room-discussions.mts";

type Json = Record<string, any>;
export type FolderReply = {
  text: string;
  /** It stays at work, with nothing said. */
  works?: boolean;
  /** It stops for the person's answer. */
  asks?: { id: string; question: string; options: { label: string; value: string }[] };
};

const TOPICS = {
  yawn: "Por que o bocejo passa de um para o outro",
  bread: "Como o pão de queijo conquistou o país",
  lighthouse: "O farol que ninguém consegue apagar no fim do mundo",
  rain: "De onde vem o cheiro da chuva",
  cats: "Por que os gatos amassam pãozinho",
};
const REPLIES: Record<string, Record<string, FolderReply>> = {
  [TOPICS.yawn]: {
    Coordenador: { text: "Combinado. @Pesquisador, comece pelos estudos sobre bocejo em grupo." },
    Pesquisador: {
      text: "Achei 6 fontes boas. A melhor filmou 300 pessoas no metrô. Está tudo em `videos/bocejo/dossie.md`, e separei uma imagem em `videos/bocejo/metro.svg`.\n\n@Roteirista, é com você.",
    },
    Roteirista: {
      text: "Escrevi o roteiro em `videos/bocejo/roteiro.md`. Abre com um bocejo no meio de uma reunião.\n\n@user, leia antes de eu passar para o Diretor.",
      asks: {
        id: "script",
        question: "Aprovar este roteiro?",
        options: [
          { label: "Aprovar", value: "yes" },
          { label: "Pedir mudança", value: "no" },
        ],
      },
    },
  },
  [TOPICS.bread]: { Animador: { text: "", works: true } },
  [TOPICS.lighthouse]: { Pesquisador: { text: "", works: true } },
  [TOPICS.rain]: {
    Empacotador: {
      text: "Título e thumbnail prontos. O vídeo está em `videos/chuva/final.mp4` e a narração em `videos/chuva/narracao.wav`.",
    },
  },
  [TOPICS.cats]: { Revisor: { text: "Revisei tudo e não achei erro." } },
};
/** What a bot answers in one of the seeded topics; null anywhere else. */
export const folderReply = (thread: string, bot: string): FolderReply | null =>
  REPLIES[thread.split(" › ").slice(1).join(" › ")]?.[bot] ?? null;

const BOTS = [
  ["Coordenador", "Distribui o trabalho", "violet", "blob"],
  ["Pesquisador", "Acha e confere as fontes", "blue", "sphere"],
  ["Roteirista", "Escreve o roteiro", "orange", "blob"],
  ["Diretor", "Divide o vídeo em cenas", "pink", "sphere"],
  ["Animador", "Anima e renderiza", "yellow", "sphere"],
  ["Sonoplasta", "Narração e trilha", "teal", "blob"],
  ["Revisor", "Confere cada quadro", "red", "blob"],
  ["Empacotador", "Título e thumbnail", "green", "sphere"],
] as const;

/** A second of a tone, as a player reads it. */
function tone(): Buffer {
  const rate = 8000;
  const wav = Buffer.alloc(44 + rate * 4);
  wav.write("RIFF", 0);
  wav.writeUInt32LE(wav.length - 8, 4);
  wav.write("WAVEfmt ", 8);
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20);
  wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(rate, 24);
  wav.writeUInt32LE(rate, 28);
  wav.writeUInt16LE(1, 32);
  wav.writeUInt16LE(8, 34);
  wav.write("data", 36);
  wav.writeUInt32LE(wav.length - 44, 40);
  for (let at = 44; at < wav.length; at += 1) wav[at] = 128 + Math.round(40 * Math.sin(at / 6));
  return wav;
}

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

const ok = async (label: string, call: Promise<{ status: number; body: any }>): Promise<Json> => {
  const answer = await call;
  if (answer.status >= 300)
    throw new Error(`Seeding ${label} failed (${answer.status}): ${JSON.stringify(answer.body)}`);
  return answer.body;
};

export async function seedRoomFolder(
  fixture: SeedFixture & { t3Port?: number },
  log: (line: string) => void = () => {},
) {
  const home = path.join(fixture.root, "home");
  const folder = path.join(home, "Documentos", "video");
  const files: Record<string, string | Buffer> = {
    "CLAUDE.md": "# Canal de vídeos\n\nCada vídeo tem uma pasta em `videos/`.\n",
    "videos/bocejo/dossie.md":
      "# Dossiê: por que o bocejo pega\n\n1. Estudo com **300 pessoas** no metrô.\n2. Bocejo e empatia em famílias.\n\n> A melhor fonte é a primeira.\n",
    "videos/bocejo/roteiro.md":
      "# Roteiro\n\n## Abertura\n\nUma reunião longa. Alguém boceja, e a mesa inteira vai atrás.\n\n## Cena 2\n\nO metrô às sete da manhã.\n",
    "videos/bocejo/metro.svg":
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 640 360"><rect width="640" height="360" fill="#f59e0b"/><circle cx="320" cy="180" r="110" fill="#fde68a"/><ellipse cx="320" cy="215" rx="34" ry="46" fill="#7c2d12"/><circle cx="280" cy="150" r="10"/><circle cx="360" cy="150" r="10"/></svg>',
    "videos/chuva/narracao.wav": tone(),
    "videos/chuva/final.mp4": Buffer.alloc(2048),
  };
  for (const [name, content] of Object.entries(files)) {
    await mkdir(path.dirname(path.join(folder, name)), { recursive: true });
    await writeFile(path.join(folder, name), content);
  }
  const projects = [
    ["video", folder],
    ["site-da-padaria-do-bairro", path.join(home, "Documentos", "sites", "site-da-padaria-do-bairro")],
    ["receitas", path.join(home, "Projetos", "receitas")],
    ["Minha pasta", home],
  ];
  for (const [, at] of projects) await mkdir(at!, { recursive: true });
  await fetch(`http://127.0.0.1:${fixture.t3Port}/fixture/projects`, {
    method: "POST",
    body: JSON.stringify(projects.map(([title, workspaceRoot]) => ({ title, workspaceRoot }))),
  });

  await ok("the switch", fixture.request("/api/settings", "PUT", { beta: { roomFolder: true } }));
  const slugs: Record<string, string> = {};
  for (const [name, label, color, shape] of BOTS)
    slugs[name] = (
      await ok(
        name,
        fixture.request("/api/bots", "POST", {
          name,
          label,
          color,
          shape,
          ...(name === "Revisor" ? { model: { instanceId: "other", model: "gpt-5" } } : {}),
        }),
      )
    ).slug;
  const { room } = await ok(
    "the room",
    fixture.request("/api/rooms", "POST", {
      name: "Vídeos",
      description: "Do tema ao vídeo pronto",
      members: BOTS.map(([name]) => slugs[name]),
      settings: {
        mode: "roundtable",
        lead: slugs.Coordenador,
        maxReplies: 20,
        memberTimeoutMin: 60,
        turnDeadlineMin: 120,
      },
    }),
  );
  const given = await ok("the folder", fixture.request(`/api/rooms/${room.id}/folder`, "PUT", { path: folder }));
  const topic = async (title: string, members: string[], text: string) =>
    (
      await ok(
        title,
        fixture.request(`/api/rooms/${room.id}/discussions`, "POST", {
          title,
          members: members.map((one) => slugs[one]),
          text,
        }),
      )
    ).discussion as Json;
  const settled = async (id: string) => {
    for (let i = 0; i < 200; i += 1) {
      const { turns } = (await fixture.request(`/api/rooms/${id}`)).body.room as { turns: Json[] };
      if (turns.length && turns.every((turn) => turn.status === "done")) return;
      await wait(100);
    }
    throw new Error("Timed out seeding the room's topics");
  };
  const cats = await topic(TOPICS.cats, ["Revisor"], "@Revisor confira o vídeo dos gatos.");
  await settled(cats.id);
  await ok(
    "resolving",
    fixture.request(`/api/rooms/${room.id}/discussions/${cats.id}`, "PATCH", {
      state: "resolved",
      summary: "aprovado por você",
    }),
  );
  await settled((await topic(TOPICS.rain, ["Empacotador"], "@Empacotador faça o título e a thumbnail.")).id);
  await topic(TOPICS.lighthouse, ["Pesquisador"], "@Pesquisador junte as fontes sobre o farol.");
  await topic(TOPICS.bread, ["Animador"], "@Animador renderize o vídeo inteiro.");
  const yawn = await topic(
    TOPICS.yawn,
    ["Coordenador", "Pesquisador", "Roteirista"],
    "@Coordenador vamos fazer um vídeo sobre por que o bocejo pega. Uns 8 minutos.",
  );
  for (let i = 0; i < 200; i += 1) {
    const { turns } = (await fixture.request(`/api/rooms/${yawn.id}`)).body.room as { turns: Json[] };
    if (turns[0]?.runs.length === 3) break;
    await wait(100);
  }
  log(`Seeded: #Vídeos in ${folder}, with ${BOTS.length} bots and ${Object.keys(TOPICS).length} topics.`);
  return {
    roomId: room.id as string,
    folder: given.room.folder as Json,
    slugs,
    yawn: yawn.id as string,
    rain: TOPICS.rain,
  };
}
