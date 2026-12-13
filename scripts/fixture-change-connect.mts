// (#297, #300, board 42) The `generative-ui` scenario's chats for a bot's change to itself and the app a request needs:
//   "E-mails do banco"     the design's chat: "Connect Gmail", connected and carrying on, then a change with Undo
//   "Conectar o Gmail"     the card waiting for the person                "Agora não": they wrote something else
//   "Continuando"          connected, the bot's run still going
//   "Mudanças"             a skill, a setting, an undone change and one that can't be undone any more
// The changes the cards read are the gateway's own records, seeded in its keys' folder (`seedChangeLedger`).
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { appConnectedMessageId } from "../shared/app-connect.mts";
import type { FixtureThread } from "./fixture-scenarios.mts";

type Turn = {
  user: (text: string, extra?: object) => string;
  say: (text: string) => string;
  finish: (ended?: number | null) => void;
  tool: (name: string, input: object, output: object) => string;
};
type Chat = (id: string, slug: string, title: string, seconds: number) => FixtureThread;
type MakeTurn = (
  thread: FixtureThread,
  runId: string,
  options: { at: number; status?: string; userMessageId?: string },
) => Turn;

const BEFORE = "Resuma os e-mails com todos os detalhes.";
const AFTER = "Resuma os e-mails do banco em até 3 linhas, com a cobrança mais estranha primeiro.";
const ago = (seconds: number) => new Date(Date.now() - seconds * 1000).toISOString();

/** The gateway's records of Atlas's changes, by id (server/self-changes.mts keeps them whole, the page gets a diff). */
const CHANGES = [
  {
    id: "chg_000000000000a001",
    kind: "instructions",
    target: "",
    summary: "Ajustei minhas instruções",
    detail: "Resumir e-mails do banco em até 3 linhas, como você prefere.",
    at: ago(240),
    before: BEFORE,
    after: AFTER,
  },
  {
    id: "chg_000000000000a002",
    kind: "skill",
    target: "notas-fiscais",
    summary: "Corrigi a habilidade “Notas fiscais”",
    detail: "Agora ela confere o CNPJ antes de emitir.",
    at: ago(1800),
    before: "---\nname: notas-fiscais\n---\nEmita a nota com os dados do pedido.\n",
    after: "---\nname: notas-fiscais\n---\nConfira o CNPJ na Receita.\nEmita a nota com os dados do pedido.\n",
  },
  {
    id: "chg_000000000000a003",
    kind: "setting",
    target: "label",
    summary: "Mudei a minha descrição",
    detail: "Agora diz “Contas e e-mails da casa”.",
    at: ago(1700),
    before: "Assistente",
    after: "Contas e e-mails da casa",
  },
  {
    id: "chg_000000000000a004",
    kind: "instructions",
    target: "",
    summary: "Ajustei minhas instruções",
    detail: "Falar sempre em português.",
    at: ago(1600),
    before: "Seja breve.",
    after: "Seja breve. Fale sempre em português.",
    undoneAt: ago(1500),
  },
] as const;

export async function seedChangeLedger(keysDir: string) {
  const dir = path.join(keysDir, "self-changes");
  await mkdir(dir, { recursive: true, mode: 0o700 });
  await writeFile(path.join(dir, "atlas.json"), `${JSON.stringify({ version: 1, changes: CHANGES })}\n`, {
    mode: 0o600,
  });
}

const changed = (id: string) => ({ changed: true, changeId: id, note: "The person sees this change as one line." });
const shown = { shown: true, note: "The card asking to connect Gmail is in the chat. Stop here." };

export function seedChangeConnect({ chat, turn }: { chat: Chat; turn: MakeTurn }) {
  // The design's chat (01-chat-app-e-desfazer): connect, carried on, and a change with Undo.
  const bank = chat("thread-chg-bank", "atlas", "E-mails do banco", 200);
  const ask = turn(bank, "thread-chg-bank-r1", { at: 420 });
  ask.user("Resume os e-mails do banco desta semana e me diz se tem cobrança estranha");
  ask.say("Para isso eu preciso ler o seu Gmail. Conecta aqui e eu continuo sozinho.");
  const card = ask.tool("app_connect", { app: "Gmail", why: "Para ler os e-mails do banco." }, shown);
  ask.finish(400);
  const go = turn(bank, "thread-chg-bank-r2", { at: 300, userMessageId: appConnectedMessageId(card) });
  go.user("Conectei o Gmail. Pode continuar o que eu pedi.");
  go.say(
    "Achei 6 e-mails do banco. Uma cobrança parece estranha: R$ 89,90 de um serviço que você cancelou em outubro.",
  );
  go.tool(
    "self_change_instructions",
    { text: AFTER, summary: CHANGES[0].summary, detail: CHANGES[0].detail, threadId: "thread-atlas" },
    changed(CHANGES[0].id),
  );
  go.finish(240);

  // Waiting for the person.
  const waiting = chat("thread-chg-ask", "atlas", "Conectar o Gmail", 260);
  const w = turn(waiting, "thread-chg-ask-r1", { at: 300 });
  w.user("Resume meus e-mails de hoje");
  w.say("Para isso eu preciso ler o seu Gmail. Conecta aqui e eu continuo sozinho.");
  w.tool("app_connect", { app: "Gmail", why: "Para ler os e-mails de hoje. Dá para mudar depois." }, shown);
  w.finish(280);

  // Connected, and the bot is still on it.
  const going = chat("thread-chg-going", "atlas", "Continuando", 320);
  const g1 = turn(going, "thread-chg-going-r1", { at: 380 });
  g1.user("Marca a reunião com a Ana na minha agenda");
  g1.say("Preciso da sua agenda para isso.");
  const cal = g1.tool("app_connect", { app: "Google Calendar", why: "Para ver e marcar horários." }, shown);
  g1.finish(360);
  const g2 = turn(going, "thread-chg-going-r2", {
    at: 30,
    status: "running",
    userMessageId: appConnectedMessageId(cal),
  });
  g2.user("Conectei o Google Calendar. Pode continuar o que eu pedi.");
  g2.finish(null);

  // They wrote something else instead.
  const no = chat("thread-chg-no", "atlas", "Agora não", 380);
  const n1 = turn(no, "thread-chg-no-r1", { at: 460 });
  n1.user("Resume os e-mails do banco");
  n1.say("Para isso eu preciso ler o seu Gmail. Conecta aqui e eu continuo sozinho.");
  n1.tool("app_connect", { app: "Gmail", why: "Para ler os e-mails do banco." }, shown);
  n1.finish(440);
  const n2 = turn(no, "thread-chg-no-r2", { at: 420 });
  n2.user("deixa, eu colo o texto aqui");
  n2.say("Combinado: cole aqui e eu resumo.");
  n2.finish(410);

  // Every state of a change.
  const all = chat("thread-chg-all", "atlas", "Mudanças", 440);
  const a1 = turn(all, "thread-chg-all-r1", { at: 1820 });
  a1.user("A nota de ontem saiu com o CNPJ errado. Corrige isso.");
  a1.tool(
    "self_change_skill",
    { name: "notas-fiscais", text: CHANGES[1].after, summary: CHANGES[1].summary, detail: CHANGES[1].detail },
    changed(CHANGES[1].id),
  );
  a1.say("Pronto: daqui em diante eu confiro o CNPJ antes de emitir.");
  a1.finish(1790);
  const a2 = turn(all, "thread-chg-all-r2", { at: 1720 });
  a2.user("Muda a sua descrição para contas e e-mails da casa");
  a2.tool(
    "self_change_setting",
    { setting: "label", value: CHANGES[2].after, summary: CHANGES[2].summary, detail: CHANGES[2].detail },
    changed(CHANGES[2].id),
  );
  a2.say("Feito.");
  a2.finish(1690);
  const a3 = turn(all, "thread-chg-all-r3", { at: 1620 });
  a3.user("Fala sempre em português comigo");
  a3.tool(
    "self_change_instructions",
    { text: CHANGES[3].after, summary: CHANGES[3].summary, detail: CHANGES[3].detail },
    changed(CHANGES[3].id),
  );
  a3.say("Combinado.");
  a3.finish(1590);
  const a4 = turn(all, "thread-chg-all-r4", { at: 900 });
  a4.user("Lembra de chamar a Ana de Aninha");
  a4.tool(
    "self_change_instructions",
    { text: "…", summary: "Ajustei minhas instruções", detail: "Chamar a Ana de Aninha." },
    changed("chg_00000000000000ff"),
  );
  a4.say("Anotado.");
  a4.finish(880);
}
