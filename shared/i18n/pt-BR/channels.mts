// Português do Brasil do que o Kinbot diz num aplicativo de mensagens (#74). Termos: docs/design/GLOSSARY-pt-BR.md.
import type { EN_CHANNELS } from "../en/channels.mts";

export const PT_CHANNELS: Record<keyof typeof EN_CHANNELS, string> = {
  "channels.hello": "Oi! Você está falando com **{bot}**. Escreva como no Kinbot. /bots mostra os outros.",
  "channels.paired":
    "Pareado. Agora esta é a única conta que o Kinbot responde aqui. Você está falando com **{bot}**; /bots mostra os outros.",
  "channels.help":
    "Escreva para **{bot}** como no Kinbot; áudios, fotos e arquivos também vão.\n\n/bots: com quem você pode falar\n/use nome: falar com outro bot\nResponda a uma mensagem de um bot para continuar com ele.",
  "channels.noBots": "Nenhum bot recebe mensagens ainda. Abra o Kinbot para criar um.",
  "channels.botsList": "Com quem você quer falar? Agora: **{bot}**.",
  "channels.useHow": "Escreva /use e o nome do bot, como /use Atlas. /bots mostra a lista.",
  "channels.useUnknown": "Nenhum bot se chama “{name}”. /bots mostra a lista.",
  "channels.using": "Agora você está falando com **{bot}**. Suas mensagens vão para a conversa dele no Kinbot.",
  "channels.voiceHeard": "🎤 “{words}”",
  "channels.voiceNoFfmpeg":
    "O Kinbot precisa do ffmpeg neste computador para ler áudios. Instale-o e mande o áudio de novo.",
  "channels.voiceUnreadable": "não deu para ler a gravação.",
  "channels.voice.busy": "o motor do Kinbot está ocupado com outra gravação. Mande de novo daqui a pouco.",
  "channels.voice.noModel":
    "o motor do Kinbot não tem um modelo de fala pronto. Escolha um no Kinbot, em Configurações › Voz.",
  "channels.voice.oldT3": "este T3 Code ainda não escreve fala. Atualize-o e tente de novo.",
  "channels.voice.http": "o motor do Kinbot respondeu {status}.",
  "channels.voice.noText": "o motor do Kinbot não devolveu o texto.",
  "channels.fileTooBig": "“{name}” é grande demais para passar (no máximo 20 MB). Mande pelo Kinbot.",
  "channels.fileFailed": "O app de mensagens não entregou “{name}”, então ele não foi. Mande pelo Kinbot.",
  "channels.voiceEmpty": "Não ouvi nenhuma palavra nesse áudio.",
  "channels.voiceFailed": "Não consegui escrever esse áudio: {reason}",
  "channels.paused": "{line} Sua mensagem ficou guardada.",
  "channels.late": "Você mandou isto às {at}, com o Kinbot desligado. **{bot}** recebeu agora.",
  "channels.held":
    "O Kinbot não alcança o motor dele agora. Sua mensagem está guardada e vai para **{bot}** assim que ele voltar.",
  "channels.gaveUp":
    "Sua mensagem não chegou a **{bot}** por um dia, então o Kinbot parou de tentar. Mande de novo quando o Kinbot voltar.",
  "channels.planWaitUntil":
    "O plano de IA de **{bot}** chegou no limite. Sua mensagem está guardada e segue sozinha {time}.",
  "channels.planWait":
    "O plano de IA de **{bot}** chegou no limite. Sua mensagem está guardada e segue sozinha quando o plano voltar.",
  "channels.slow": "**{bot}** ainda está trabalhando nisso. A resposta chega aqui quando estiver pronta.",
  "channels.tooLong": "**{bot}** não terminou em um dia.",
  "channels.runFailed": "A execução de **{bot}** falhou.",
  "channels.noReply": "**{bot}** terminou sem responder.",
  "channels.wantsApproval": "{bot}: {what}",
  "channels.wantsSecret": "{bot} precisa de uma senha ou chave",
  "channels.wantsAnswer": "{bot} tem uma pergunta para você",
  "channels.inKinbotSensitive":
    "Aqui só se aprova ler um arquivo ou um comando simples que só consulta. Este é respondido no Kinbot.",
  "channels.inKinbotSecret": "Senhas e valores do Cofre nunca são digitados num aplicativo de mensagens.",
  "channels.inKinbotQuestion": "Responda no Kinbot.",
  "channels.approve": "Aprovar",
  "channels.notNow": "Agora não",
  "channels.approved": "Aprovado. **{bot}** continua.",
  "channels.declined": "Agora não. **{bot}** foi avisado.",
  "channels.buttonUsed": "Já respondido",
  "channels.answerGone": "Esse pedido foi respondido ou mudou nesse meio-tempo.",
  "channels.answerFailed": "A resposta não chegou ao motor do Kinbot.",
  "channels.openLink": "Abra no Kinbot (o link funciona uma vez): {link}",
  "channels.quiet.title":
    "{count, plural, one {# coisa esperou por você no horário de silêncio} other {# coisas esperaram por você no horário de silêncio}}",
  "channels.quiet.more": "…e mais {count}",
  "channels.openHere":
    "Abra o Kinbot no seu computador para ver: ele ainda não tem endereço de fora (Configurações › Acesso remoto).",
  "channels.moreInKinbot": "{bot} mostrou mais do que esta conversa consegue.",
  "channels.unshown.diagram": "Um diagrama: abra no Kinbot",
  "channels.unshown.chart": "Um gráfico: abra no Kinbot",
  "channels.unshown.table": "Uma tabela: abra no Kinbot",
  "channels.unshown.image": "Uma imagem",
  "channels.unshown.card": "Um cartão: abra no Kinbot",
  "channels.cmd.bots": "Com quem você pode falar",
  "channels.cmd.use": "Falar com outro bot: /use nome",
  "channels.cmd.help": "Como funciona",
  "channels.test": "👋 Um teste do Kinbot. Funcionou: escreva aqui e **{bot}** responde.",
  "channels.voiceOff":
    "Os áudios não viram texto (Kinbot, Configurações › Canais), então a gravação foi para **{bot}** como arquivo.",
  "channels.wa.offline": "O WhatsApp não responde agora. O Kinbot continua tentando; nada do que você mandar se perde.",
  "channels.wa.dropped.logged-out":
    "O WhatsApp encerrou esta conexão (ela foi removida no celular, ou o celular ficou 14 dias sem internet). Conecte de novo.",
  "channels.wa.dropped.refused":
    "O WhatsApp recusou este número. O Kinbot parou de tentar; confira o número no celular.",
  "channels.wa.dropped.replaced": "Outra cópia do Kinbot ou outro programa assumiu esta conexão. Conecte de novo aqui.",
  "channels.wa.dropped.expired": "O código expirou antes de ser escaneado. Gere outro.",
  "channels.wa.dropped.bad-session": "O WhatsApp não aceita mais a sessão salva desta conexão. Conecte de novo.",
  "channels.wa.nearCap":
    "O Kinbot mandou {count} mensagens no WhatsApp hoje. Para proteger seu número, ele para em {cap} e continua amanhã; no Kinbot ele segue respondendo.",
};
