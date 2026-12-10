// Português do Brasil. O glossário (docs/design/GLOSSARY-pt-BR.md) vale mais que qualquer outro texto.
import type { EN_MEMORY } from "../en/memory.mts";

export const PT_MEMORY: Record<keyof typeof EN_MEMORY, string> = {
  "memChips.outside": "conteúdo de fora",
  "memChips.label": "O que esta resposta guardou na memória",
  "memChips.remembered": "Guardou {things}",
  "words.see": "Ver",
  "memChips.wants": "Quer guardar {things} de {from}",
  "words.review": "Revisar",
};
