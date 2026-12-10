// Português do Brasil. O glossário (docs/design/GLOSSARY-pt-BR.md) vale mais que qualquer outro texto.
import type { EN_ROOMS } from "../en/rooms.mts";

export const PT_ROOMS: Record<keyof typeof EN_ROOMS, string> = {
  "joinLine.undoFailed": "Não deu para desfazer a entrada de {name}",
  "joinLine.added": "Você adicionou {name} a #{room} · a partir de agora o bot lê este canal",
  "words.undo": "Desfazer",
};
