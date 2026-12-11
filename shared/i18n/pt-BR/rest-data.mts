// Português do Brasil. O glossário (docs/design/GLOSSARY-pt-BR.md) vale mais que qualquer outro texto.
import type { EN_REST_DATA } from "../en/rest-data.mts";

export const PT_REST_DATA: Record<keyof typeof EN_REST_DATA, string> = {
  "err.badData": "O Kinbot recebeu uma resposta que não deu para ler. Tente de novo. ({detail})",
  "dev.lost": "A conexão com o aparelho caiu. Reconectando…",
  "dev.notOpen": "O aparelho não está aberto nesta conversa",
  "dev.noHost": "O computador do aparelho não está disponível",
  "pr.merged": "Mesclado",
  "pr.closed": "Fechado",
  "pr.open": "Aberto",
  "pr.draft": "Rascunho",
  "pr.checksPassing": "Verificações passando",
  "pr.checksFailing": "Verificações falhando",
  "pr.checksRunning": "Verificações em andamento",
};
