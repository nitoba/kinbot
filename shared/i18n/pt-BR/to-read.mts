// Português (Brasil) do "Para ler" do Início (#292) e do nome das conversas (#293). Segue o glossário em docs/design/GLOSSARY-pt-BR.md.
import type { EN_TO_READ } from "../en/to-read.mts";

export const PT_TO_READ: Record<keyof typeof EN_TO_READ, string> = {
  "toRead.title": "Para ler",
  "toRead.count": "{count, plural, one {# resultado} other {# resultados}} para ler",
  "toRead.markAll": "Marcar tudo como lido",
  "toRead.markAllShort": "Lido",
  "toRead.open": "Abrir",
  "toRead.read": "Lido",
  "toRead.dismiss": "Marcar como lido",
  "toRead.unread": "Não lido",
  "toRead.failed": "Não deu para marcar como lido. Tente de novo.",
  "toRead.openNamed": "Abrir {routine}, de {bot}",
  "toRead.more": "Mais {count} para ler",
  "toRead.fewer": "Mostrar menos",
  "toRead.table": "{routine}: resumo do resultado",

  "chatName.naming": "Dando um nome…",
  "chatName.byBot": "nome dado pelo bot",
  "chatName.byHand": "nome seu, não muda mais",
  "chatName.renaming": "renomeando",
  "chatName.renameHeader": "Renomear esta conversa",
  "chatName.renameNamed": "Renomear {title}",
  "chatName.save": "Salvar nome",
  "chatName.cancel": "Cancelar a renomeação",
  "chatName.key": "F2",
};
