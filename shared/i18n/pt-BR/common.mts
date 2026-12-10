// Brazilian Portuguese for the common words (docs/design/GLOSSARY-pt-BR.md has the terms).
import type { EN_COMMON } from "../en/common.mts";

export const PT_COMMON: Record<keyof typeof EN_COMMON, string> = {
  "common.dismiss": "Dispensar",
  "time.lessThanMin": "<1 min",
  "time.min": "{n} min",
  "time.hMin": "{h} h {m} min",
  "time.h": "{h} h",
  "time.d": "{n} d",
  "time.justNow": "agora",
  "time.minAgo": "há {n} min",
  "time.hAgo": "há {n} h",
  "time.dAgo": "há {n} d",
  "language.label": "Idioma",
  "language.auto": "Automático (seguir o navegador)",
  "language.helper": "O idioma do aplicativo e do que o Kinbot escreve para você: notificações, aprovações e erros.",
};
