// Português do Brasil. O glossário (docs/design/GLOSSARY-pt-BR.md) vale mais que qualquer outro texto.
import type { EN_REST_SMALL } from "../en/rest-small.mts";

export const PT_REST_SMALL: Record<keyof typeof EN_REST_SMALL, string> = {
  "sm.undo": "Desfazer",
  "sm.signTimeout": "A assinatura do endereço demorou demais",
  "sm.noPicture": "Não deu para carregar esta imagem",
  "sm.issue": "Problema",
  "sm.monitoring": "Verificação de monitoramento",
  "sm.attachFailed": "Não deu para anexar {name}",
  "sm.notDelivered": "Não foi entregue",
  "sm.t3Ok": "Motor do Kinbot conectado",
  "sm.t3Working": "Motor do Kinbot conectado, bots trabalhando",
  "sm.t3Reconnecting": "Motor do Kinbot conectando…",
  "sm.t3Down": "Motor do Kinbot desconectado",
  "sm.heldNote": "Não deu para salvar isso neste computador. Fica como você deixou até você fechar esta janela.",
  "sm.saveFailed": "Não deu para salvar. Tente de novo.",
  "sm.providersFailed": "Não deu para ler os provedores.",
  "sm.moved": "{name} foi para {target}.",
  "sm.edgeLast": "{name} já está na última seção.",
  "sm.edgeFirst": "{name} já está na primeira seção.",
  "sm.accessNotApplied":
    "O nível de acesso de {whose} ainda não foi aplicado a esta conversa, então a mensagem não foi enviada. {why}",
  "sm.newChatFailed": "Não deu para começar uma conversa nova.",
  "sm.discussionFailed": "Não deu para carregar a discussão",
  "sm.startFailed": "Não deu para começar.",
  "sm.outboxFailed": "Este aparelho não conseguiu guardar a mensagem para enviar depois.",
  "sm.providerInfo": "As informações do provedor não estão disponíveis.",
  "sm.allowOnce": "Permitir uma vez",
  "sm.deny": "Recusar",
  "sm.scopeProvider": "Provedor",
  "sm.on": "Ligado",
};
