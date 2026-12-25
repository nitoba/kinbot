import type { EN_UNREAD_QUEUE } from "../en/unread-queue.mts";

export const PT_UNREAD_QUEUE: Record<keyof typeof EN_UNREAD_QUEUE, string> = {
  "unread.key": "U",
  "unread.done": "Marcada como não lida",
  "unread.nothing": "Ainda não há nada para ler aqui",
  "unread.failed": "Não deu para mudar. Tente de novo.",
  "queue.now": "Enviar agora",
  "queue.held": "{from}Guardada na fila: só vai com “Enviar agora” ou depois da sua próxima mensagem",
  "queue.edit": "Editar",
  "queue.remove": "Remover",
  "queue.sending": "Enviando…",
  "queue.save": "Salvar",
  "queue.saving": "Salvando…",
  "queue.cancel": "Cancelar",
  "queue.editLabel": "Editar a mensagem que está na fila",
  "queue.gone": "Já foi enviada",
  "queue.goneEdit": "Já foi enviada como estava. A sua mudança não foi salva.",
  "queue.sent": "Enviada",
  "queue.saved": "Mudada",
  "queue.removed": "Removida",
  "queue.refused": "Não deu para fazer isso agora. Ela segue na fila.",
  "queue.unknown": "Ainda sem resposta. Tente de novo: ela não vai duas vezes.",
};
