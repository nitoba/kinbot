// Português do Brasil. O glossário (docs/design/GLOSSARY-pt-BR.md) vale mais que qualquer outro texto.
import type { EN_REST_WORDS } from "../en/rest-words.mts";

export const PT_REST_WORDS: Record<keyof typeof EN_REST_WORDS, string> = {
  "wd.imageWhere": "{index} de {total} arquivos nesta conversa",
  "wd.oneFile": "1 arquivo",
  "wd.pdfPage": "{title}, página {number} de {total}",
  "wd.todosDone": "{done} de {total} tarefas feitas",
  "wd.lockedNowMore": "Só leitura: as suas configurações, o início do terminal e mais {count} lugares",
  "wd.lockedNowTools": "Só leitura: as suas configurações, o início do terminal e ferramentas",
  "wd.lockedLaterMore":
    "Só leitura quando o motor do Kinbot usar o sandbox: as suas configurações, o início do terminal e mais {count} lugares",
  "wd.lockedLaterTools":
    "Só leitura quando o motor do Kinbot usar o sandbox: as suas configurações, o início do terminal e ferramentas",
  "wd.tokensUnknown": "{count} tokens usados; o tamanho deste modelo é desconhecido",
  "wd.otherTab": " ou em outra aba",
  "wd.waitingForYou": "{count} esperando você",
  "wd.phoneWorking": "trabalhando",
  "wd.phoneFailed": "algo deu errado",
  "wd.phoneWaits": "espera por você",
  "wd.stuckWaiting": "{name} ainda espera por você",
  "wd.stuckMaybe": "{name} pode estar travado",
  "wd.dotNeeds": "precisa da sua resposta",
  "wd.dotFailed": "falhou",
  "wd.dotUnread": "não lida",
  "wd.uploadFailedCode": "o envio falhou ({status})",
  "wd.uploadFailed": "o envio falhou",
};
