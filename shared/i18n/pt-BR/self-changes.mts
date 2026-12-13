// Português do Brasil para a mudança de um bot nele mesmo (#297) e para o app que um pedido precisa (#300). O glossário
// (docs/design/GLOSSARY-pt-BR.md) vale mais: o nome do bot entra sem artigo, "Conectar" para um serviço.
import type { EN_CHANGES } from "../en/self-changes.mts";

export const PT_CHANGES: Record<keyof typeof EN_CHANGES, string> = {
  "chg.whatChanged": "O que mudou",
  "chg.hide": "Esconder",
  "chg.undo": "Desfazer",
  "chg.undoing": "Desfazendo",
  "chg.undone": "Desfeito",
  "chg.undoneLine": "Voltou como estava.",
  "chg.more": "{count, plural, one {mais # linha} other {mais # linhas}}",
  "chg.noDiff": "Só mudaram espaços.",
  "chg.cantUndo": "Não consegui desfazer",
  "chg.why.stale":
    "{subject, select, instructions {As instruções mudaram} skill {A habilidade mudou} other {Essa configuração mudou}} de novo depois. Peça para {bot} ajustar.",
  "chg.why.gone":
    "{subject, select, skill {A habilidade foi apagada depois} other {Isso foi removido depois}}. Peça para {bot} recriar.",
  "chg.why.unknown": "Essa mudança é antiga demais para desfazer aqui. Peça para {bot} voltar como era.",
  "chg.why.failed": "O Kinbot não respondeu. Nada foi mudado.",
  "chg.tryAgain": "Tentar de novo",
  "chg.label": "{bot} mudou algo nele mesmo: {summary}",
  "chg.tool.done": "Mudou algo nele mesmo",
  "chg.tool.live": "Mudando algo nele mesmo",
  "chg.didMeta": "Desfazer",
  "appc.title": "Conectar o {app}",
  "appc.connect": "Conectar",
  "appc.notNow": "Agora não",
  "appc.safe": "Antes de mandar ou mudar algo, {bot} pergunta a você",
  "appc.finish": "Termine na janela do {app} que abriu…",
  "appc.finishDialog": "Termine de conectar o {app} na janela que abriu…",
  "appc.reopen": "Abrir de novo",
  "appc.connected": "{app} conectado",
  "appc.continuing": "Continuando o seu pedido…",
  "appc.continued": "Conectado · {bot} continuou",
  "appc.declined": "Sem o {app}, {bot} não consegue fazer isso",
  "appc.declinedLine": "Dá para mandar aqui na conversa o que ele precisava, ou conectar depois em Conectores.",
  "appc.failed": "O {app} não conectou",
  "appc.retry": "Tentar de novo",
  "appc.message": "Conectei o {app}. Pode continuar o que eu pedi.",
  "appc.label": "{bot} pede para conectar o {app}",
  "appc.tool.done": "Pediu para conectar um app",
  "appc.tool.live": "Pedindo para conectar um app",
};
