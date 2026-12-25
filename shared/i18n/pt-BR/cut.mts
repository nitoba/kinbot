// "A resposta parou aqui" (seção 54). O arquivo em inglês é o tipo.
import type { EN_CUT } from "../en/cut.mts";

export const PT_CUT: Record<keyof typeof EN_CUT, string> = {
  "cut.here": "A resposta parou aqui",
  "cut.restart": "O Kinbot reiniciou {when}.",
  "cut.connection": "A conexão com a IA caiu {when}.",
  "cut.you": "Você parou esta resposta",
  "cut.youText": "{bot} continua do ponto em que estava, se você quiser.",
  "cut.long": "A resposta ficou longa demais",
  "cut.longText": "Ela bateu no tamanho máximo do modelo.",
  "cut.mailTo": "{bot} estava enviando um e-mail para {to}, e não dá para saber se saiu.",
  "cut.mail": "{bot} estava enviando um e-mail, e não dá para saber se saiu.",
  "cut.call": "{bot} estava usando {tool}, e não dá para saber se deu certo.",
  "cut.calls": "{bot} estava usando {tools}, e não dá para saber se deu certo. Ao continuar, nada disso é repetido.",
  "cut.gap": "Pode haver algo que {bot} começou e não dá para saber se deu certo. Ao continuar, nada disso é repetido.",
  "cut.look": "Conferir no {app}",
  "cut.mailNot": "Não saiu, enviar",
  "cut.mailWent": "Saiu, continuar",
  "cut.not": "Não deu certo, refazer",
  "cut.went": "Deu certo, continuar",
  "cut.goOn": "Continuar daqui",
  "cut.goOnCareful": "Continuar sem repetir",
  "cut.going": "Continuando…",
  "cut.leave": "Deixar assim",
  "cut.moved": "Esta resposta já continuou, ou veio algo depois dela.",
  "cut.failed": "Ainda sem resposta. Tente de novo: não vai duas vezes.",
  "cut.phoneLine": "parou no meio",
};
