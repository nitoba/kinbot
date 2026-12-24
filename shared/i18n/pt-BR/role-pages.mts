import type { EN_ROLE_PAGES } from "../en/role-pages.mts";

export const PT_ROLE_PAGES: Record<keyof typeof EN_ROLE_PAGES, string> = {
  // ---------- a right taken away ----------
  "rolePage.gone.title": "Seu cargo não tem mais isto",
  "rolePage.gone.text": "Alguém mudou seu cargo em {org} com esta página aberta. O que você não tinha salvo se perdeu.",
  "rolePage.gone.home": "Ir para o Início",
  "rolePage.loadFailed.title": "Não deu para carregar esta página",
  "rolePage.loadFailed.text": "O Kinbot não respondeu. Nada foi mudado.",
  "rolePage.tryAgain": "Tentar de novo",

  // ---------- refusals ----------
  "rolePage.error.other": "O Kinbot não conseguiu fazer isso agora. Tente de novo.",
  "rolePage.error.not-found": "Isto não está mais aqui, ou seu cargo não alcança mais.",
  "rolePage.error.not-shareable": "Este bot ainda não pode trabalhar para outras pessoas. Fale com um admin.",
  "rolePage.error.spend-limit": "Você chegou ao limite deste mês. Um admin pode aumentar.",

  // ---------- routines ----------
  "rolePage.error.room-read-only": "Esta rotina responde em uma sala que você só lê.",
  "rolePage.error.hidden-secret":
    "Este texto tem uma senha que você não vê. Tire a marca dela ou deixe o texto como está.",
  "rolePage.error.plain-name": "Um nome usa letras, números e pontuação simples, sem aspas, colchetes nem dois-pontos.",
  "rolePage.error.bad-label": "Diga o que ele faz em até 100 caracteres.",
  "rolePage.error.asks-less":
    "O dono do servidor escolheu quanto este bot pergunta. Você só pode fazer com que ele pergunte mais.",
  "rolePage.error.owners": "Esta rotina é do dono do servidor. Só ele a apaga.",
  "rolePage.error.owner-paused": "O dono do servidor pausou esta rotina. Só ele a liga de novo.",
  "rolePage.error.limit": "Um limite de gasto do bot está segurando esta rotina.",
  "rolePage.error.paused": "Esta rotina está pausada: quem a pediu perdeu o acesso.",
  "rolePage.error.too-often": "Uma rotina executa no máximo a cada 15 minutos.",
  "rolePage.error.bad-schedule": "Escolha quando ela executa.",
  "rolePage.error.bad-title": "Dê um nome de até 120 caracteres.",
  "rolePage.error.bad-prompt": "Escreva instruções de até 8.000 caracteres.",
  "roleRoutines.hidden":
    "{count, plural, one {Há mais # rotina que seu cargo não alcança.} other {Há mais # rotinas que seu cargo não alcança.}}",
  "roleRoutines.first.title": "Deixe um bot cuidar disso",
  "roleRoutines.first.body":
    "Rotinas executam sozinhas, todo dia ou toda semana, com o que você pode fazer. Você lê cada resposta no histórico da rotina.",
  "roleRoutines.first.noBots":
    "Nenhum bot que você alcança pode trabalhar para outras pessoas ainda. Fale com um admin.",
  "roleRoutines.where.history": "No histórico desta rotina",
  "roleRoutines.where.historyHint": "Abra o Histórico para ler o que o bot respondeu em cada vez.",
  "roleRoutines.where.room": "Na sala {room}",
  "roleRoutines.runsForYou": "executa com o que você pode fazer",
  "roleRoutines.readOnly.title": "Esta você só pode ver",
  "roleRoutines.readOnly.body": "Ela responde em {room}, uma sala que você lê, mas onde não escreve.",
  "roleRoutines.owners.title": "Rotina do dono do servidor",
  "roleRoutines.owners.body": "Se você mudar o que ela faz, passa a ser sua: executa com o que você pode fazer.",
  "roleRoutines.owners.paused": "Pausada pelo dono do servidor",
  "roleRoutines.owners.pausedBody": "Só ele a liga de novo. Se você mudar o que ela faz, passa a ser sua.",
  "roleRoutines.others.body": "Ela executa com o que {name} pode fazer. Se você mudar o que ela faz, passa a ser sua.",
  "roleRoutines.placeholder": "Liste as notas que vencem nesta semana, as mais urgentes primeiro.",
  "roleRoutines.clock.zone": "No fuso {zone}, o do Kinbot.",
  "roleRoutines.clock.server": "No relógio do Kinbot, que muda sozinho no horário de verão.",
  "roleRoutines.zoneHint": "Os horários estão no fuso {zone}, o do Kinbot.",
  "roleRoutines.answer": "O que respondeu",
  "roleRoutines.noAnswer": "A resposta não fica guardada aqui.",

  // ---------- bots ----------
  "roleBots.sub": "Os bots que seu cargo gerencia: a aparência, quando perguntam e quais apps usam.",
  "roleBots.hidden":
    "{count, plural, one {Há mais # bot que seu cargo não gerencia.} other {Há mais # bots que seu cargo não gerencia.}}",
  "roleBots.empty.title": "Nenhum bot para gerenciar agora",
  "roleBots.empty.text":
    "Os bots que seu cargo gerenciava não estão mais aqui. Fale com um admin se precisar de outros.",
  "roleBots.loading": "Lendo os bots",
  "roleBots.open": "Abrir {bot}",
  "roleBots.gone": "Este bot não está mais aqui, ou seu cargo não o gerencia mais.",
  "roleBots.back": "Bots",
  "roleBots.noRooms": "Em nenhuma sala que você lê",
  "roleBots.look": "Quem ele é",
  "roleBots.name": "Nome",
  "roleBots.label": "O que faz",
  "roleBots.save": "Salvar",
  "roleBots.saved": "{bot} salvo",
  "roleBots.level": "Quando ele pergunta",
  "roleBots.levelHint": "Você pode fazer com que ele pergunte mais. Só o dono do servidor dá acesso total.",
  "roleBots.apps.asBefore":
    "Os apps que este bot já tinha continuam funcionando como antes até você escolher um nível. Um app novo começa em “Ler e escrever”, pedindo aprovação antes de enviar, pagar ou apagar.",
  "roleBots.apps.programs": "Com um limite ligado, este bot usa uma ferramenta por vez, e cada uma segue o nível dela.",
  "roleBots.apps.off": "O dono do servidor liga os apps para um bot.",
  "roleBots.apps.unreachable": "Os apps não responderam. Os níveis ficam como estão.",
  "roleBots.apps": "Apps e ferramentas",
  "roleBots.appsText": "O que ele lê, escreve e pergunta em cada app.",
  "roleBots.noApps": "Quem conecta os apps é um admin ou o dono do servidor.",
  "roleBots.danger": "Apagar",
  "roleBots.delete": "Apagar {bot}",
  "roleBots.deleteOwners": "O que o dono do servidor tem com ele some também.",
  "roleBots.deleteText": "As conversas, a memória e as rotinas dele vão junto, também as do dono do servidor.",

  // ---------- connectors ----------
  "roleConnectors.sub": "Os apps que os bots desta organização usam. Os bots nunca veem uma senha.",
  "roleConnectors.loading": "Lendo os apps",
  "roleConnectors.shared.title": "Estes apps são do dono do servidor",
  "roleConnectors.shared.text":
    "Os bots desta organização usam os apps do próprio dono do servidor, então só ele muda. Ele pode dar à organização os dela.",
  "roleConnectors.off.title": "Ainda não há com que conectar apps",
  "roleConnectors.off.text": "O dono do servidor prepara isso para a organização. Depois, você conecta os apps aqui.",
  "roleConnectors.silent.title": "Os apps não responderam",
  "roleConnectors.silent.text": "Nada foi mudado. Tente de novo daqui a pouco.",
  "roleConnectors.empty.title": "Nenhum app conectado ainda",
  "roleConnectors.empty.text":
    "Conecte o primeiro: você entra nele, e os bots perguntam antes de enviar, pagar ou apagar.",
  "roleConnectors.connect": "Conectar um app",
  "roleConnectors.apps": "Apps",
  "roleConnectors.again": "Entrar de novo",
  "roleConnectors.signIn": "Falta entrar",
  "roleConnectors.loginsThere": "Os logins ficam no servidor do Kinbot",
  "roleConnectors.search": "Buscar aplicativos",
  "roleConnectors.noAccount": "Nenhuma conta ainda",
  "roleConnectors.noSignIn": "Funciona sem login",
  "roleConnectors.unknown": "Não respondeu agora",
  "roleConnectors.open": "Abrir {app}",
  "roleConnectors.bots": "Quem usa",
  "roleConnectors.more":
    "{count, plural, one {E mais # bot que seu cargo não alcança.} other {E mais # bots que seu cargo não alcança.}}",
  "roleConnectors.noBots": "Nenhum bot que você alcança usa.",
};
