// Português do Brasil. O glossário (docs/design/GLOSSARY-pt-BR.md) vale mais que qualquer outro texto.
import type { EN_REST_FORMAT } from "../en/rest-format.mts";

export const PT_REST_FORMAT: Record<keyof typeof EN_REST_FORMAT, string> = {
  "fmt.messages": "{count, plural, one {# mensagem} other {# mensagens}}",
  "fmt.messagesMore": "mais de {count, plural, one {# mensagem} other {# mensagens}}",
  "fmt.archived": "arquivada",
  "fmt.started": "começou em {date}",
  "fmt.earlier": "mais cedo",
};
