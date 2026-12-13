// Português (Brasil) de segurar para aprovar (#301), prévias de link (#302) e pedido de localização (#303). Segue o glossário
// em docs/design/GLOSSARY-pt-BR.md.
import type { EN_HOLD_LINKS_LOCATION } from "../en/hold-links-location.mts";

export const PT_HOLD_LINKS_LOCATION: Record<keyof typeof EN_HOLD_LINKS_LOCATION, string> = {
  "hold.label": "Segure para aprovar",
  "hold.holding": "Segure…",
  "hold.done": "Aprovado",
  "hold.tooShort": "Segure até encher",

  "linkPreview.noPreview": "sem prévia",
  "linkPreview.list": "Links desta resposta",
  "linkPreview.call": "Ligar para {number}",
  "settings.row.appearance.link-previews": "Prévia de links",
  "settings.row.appearance.link-previews.help":
    "O Kinbot abre o link para mostrar título e imagem. Endereços da sua rede nunca são abertos.",
  "settings.appearance.chat": "Na conversa",

  "location.title": "{bot} quer saber onde você está",
  "location.sub": "Só para esta pergunta. O Kinbot não guarda.",
  "location.precise": "Precisa",
  "location.approximate": "Aproximada",
  "location.no": "Não",
  "location.asked": "Perguntou onde você está",
  "location.locating": "Procurando…",
  "location.sending": "Enviando…",
  "location.blocked.title": "O navegador bloqueou a localização",
  "location.blocked.text": "Libere no cadeado ao lado do endereço, ou diga o bairro por escrito.",
  "location.unavailable.title": "Este endereço não pode mandar a localização",
  "location.unavailable.text":
    "O navegador só manda por https. Abra o Kinbot pelo endereço seguro, ou diga o bairro por escrito.",
  "location.timeout.title": "Não consegui achar onde você está",
  "location.timeout.text": "Tente de novo, ou diga o bairro por escrito.",
  "location.offline": "Não enviou. Confira a conexão e tente de novo.",
  "location.sent.title": "Localização enviada",
  "location.sent.approximate": "Aproximada: {coords} · só para esta mensagem",
  "location.sent.precise": "Precisa: {coords} · só para esta mensagem",
  "location.declined.title": "Você preferiu não mandar",
  "location.declined.text": "{bot} vai perguntar o bairro, se precisar.",
  "location.closed.title": "Pedido de localização fechado",
  "location.closed.text": "A conversa seguiu.",
  "location.msg.precise": "Minha localização, só para este pedido (não guarde): {coords}{accuracy}.",
  "location.msg.accuracy": " (precisão de uns {n} m)",
  "location.msg.approximate":
    "Minha localização aproximada (cerca de 1 km), só para este pedido (não guarde): {coords}.",
  "location.msg.no": "Prefiro não mandar minha localização.",
};
