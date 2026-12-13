// Português (Brasil) da checagem das rotinas (#296) e do motivo de uma execução perdida e do computador acordado (#299).
// Segue o glossário em docs/design/GLOSSARY-pt-BR.md: "executar", nunca "rodar"; horas como 7:10.
import type { EN_ROUTINE_GATE } from "../en/routine-gate.mts";

export const PT_ROUTINE_GATE: Record<keyof typeof EN_ROUTINE_GATE, string> = {
  "gate.check.title": "Só chamar a IA se tiver novidade",
  "gate.check.by": "{bot} escreveu esta checagem",
  "gate.check.week":
    "Na última semana: {quiet} de {checked, plural, one {# dia} other {# dias}} sem novidade, sem gastar o plano.",
  "gate.check.none":
    "Peça no chat para {bot} executar só quando houver novidade: ele escreve uma checagem pequena, executada antes, e uma execução sem novidade não custa nada.",
  "routines.next.nothingNew": "nada de novo · sem gastar o plano",

  "gate.run.nothingNew": "Nada de novo",
  "gate.run.nothingNewNote": "Sem gastar o plano",
  "gate.run.nothingNewSaid": "Sem gastar o plano · {summary}",
  "gate.run.checkFailed": "A checagem falhou",
  "gate.run.checkFailedNote": "Executei mesmo assim, para não perder nada",
  "gate.run.late": "Executou com atraso",

  "gate.why.off": "O computador estava desligado",
  "gate.why.offSpan": "O computador estava desligado das {from} às {to}",
  "gate.why.asleep": "O computador estava dormindo",
  "gate.why.asleepSpan": "O computador estava dormindo das {from} às {to}",
  "gate.why.stopped": "O Kinbot não estava aberto",
  "gate.why.stoppedSpan": "O Kinbot não estava aberto das {from} às {to}",
  "gate.why.t3": "O T3 Code não estava aberto",
  "gate.why.t3Span": "O T3 Code não estava aberto das {from} às {to}",
  "gate.why.offline": "Estava sem internet",
  "gate.why.offlineSpan": "Estava sem internet das {from} às {to}",
  "gate.late.off": "O computador estava desligado até {to}",
  "gate.late.asleep": "O computador estava dormindo até {to}",
  "gate.late.stopped": "O Kinbot não estava aberto até {to}",
  "gate.late.t3": "O T3 Code não estava aberto até {to}",
  "gate.late.offline": "Esperou a internet voltar",

  "gate.awake.title": "Manter o computador acordado perto das rotinas",
  "gate.awake.detail": "Só nos 10 minutos antes de cada rotina. A tela pode apagar.",
  "gate.awake.refused": "O sistema não deixou o Kinbot segurar o sono. Confira as configurações de energia.",

  "gate.inhibitWhy": "Uma rotina vai executar daqui a pouco",
  "gate.hour": "{h24}:00",
  "gate.health.source": "Rotinas",
  "gate.health.title": "O computador costuma dormir às {hour}",
  "gate.health.message":
    "{count, plural, one {# rotina foi perdida} other {# rotinas foram perdidas}} esta semana. Ligue “Manter o computador acordado” ou mude o horário.",
  "gate.health.adjust": "Ajustar",
  "gate.health.refusedTitle": "Não deu para manter o computador acordado",
  "gate.health.refused":
    "O sistema recusou segurar o sono antes de uma rotina, então ela ainda pode ser perdida. Confira as configurações de energia ou desligue a opção.",
};
