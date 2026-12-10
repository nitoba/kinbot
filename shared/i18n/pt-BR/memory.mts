// Português do Brasil para uma memória que não dá para salvar como está (#180).
import type { EN_MEMORY } from "../en/memory.mts";

export const PT_MEMORY: Record<keyof typeof EN_MEMORY, string> = {
  "memory.secret":
    "Não foi salvo: isto parece uma senha ou uma chave de acesso: “{found}”. Nada se perdeu, o que você escreveu continua aqui. Guarde no Cofre e tire do texto para salvar.",
};
