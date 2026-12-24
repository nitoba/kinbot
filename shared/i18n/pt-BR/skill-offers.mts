// Português do Brasil para o que um bot propõe aprender (DESIGN.md, seção 51). O glossário (docs/design/GLOSSARY-pt-BR.md) vale
// mais: o nome do bot entra sem artigo, "executar" e nunca "rodar".
import type { EN_OFFERS } from "../en/skill-offers.mts";

export const PT_OFFERS: Record<keyof typeof EN_OFFERS, string> = {
  "offer.push.title": "{bot} quer aprender algo",
  "offer.change.learned": "Aprendi “{title}”",
  "offer.change.improved": "Melhorei “{title}”",
  "offer.change.detail": "Você disse sim. Vale a partir da próxima conversa.",
};
