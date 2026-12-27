// Português do Brasil. O glossário (docs/design/GLOSSARY-pt-BR.md) vale mais que qualquer outro texto.
import type { EN_REST_HEALTH2 } from "../en/rest-health2.mts";

export const PT_REST_HEALTH2: Record<keyof typeof EN_REST_HEALTH2, string> = {
  "hd.noBackground":
    "O {product} não consegue fazer isso em segundo plano aqui, e o banco de dados é grande demais para fazer enquanto ele responde a você ({reason}).",
  "hd.workFailed": "O trabalho falhou.",
  "hd.workStopped": "O trabalho em segundo plano parou antes de terminar (saída {code}).",
  "hd.logBusy": "Algo estava lendo o banco de dados, então o registro não foi esvaziado. Ele tenta de novo.",
  "hd.noDiskInfo": "Este computador não disse quanto espaço livre há no disco, então nenhuma cópia foi feita.",
  "hd.noRoom":
    "Não há espaço para uma cópia: ela precisa de cerca de {size} (e {count} cópias são guardadas) e há {free} livres.",
  "hd.lastScheduled": "agendada",
  "hd.lastAsked": "você pediu",
  "hd.lastOk": "Última conferência do registro: {at} ({by}), de {before} para {after}.",
  "hd.lastFailed": "Última conferência do registro: {at} ({by}), falhou: {error}.",
  "hd.lastNone": "O registro ainda não foi conferido.",
  "hd.t3NotHere": "O banco de dados do motor do Kinbot não está neste computador, então não há o que medir aqui.",
  "hd.t3Other": "O motor do Kinbot é executado em outro computador, então os dados dele não são medidos aqui.",
  "hd.lookedIn": "Procurei em {dir}",
  "hd.t3Grown":
    "O banco de dados do motor do Kinbot cresceu para {size}. Ele guarda toda mensagem e todo evento de toda conversa, e o disco vai enchendo devagar.",
  "hd.t3Huge":
    "O banco de dados do motor do Kinbot é enorme ({size}). Deixado assim, ele pode encher o disco e parar os seus bots.",
  "hd.t3Log": "O registro de trabalho dele cresceu para {size} e deveria ficar pequeno.",
  "hd.t3Takes": "O banco de dados do motor do Kinbot ocupa {size}.",
  "hd.logFile": "{file}\nArquivo de registro: {size}",
  "hd.g1":
    "O {product} só olha o tamanho dos arquivos do motor dele, que é o T3 Code. Ele nunca os abre, limpa ou apaga.",
  "hd.g2": "Apague no T3 Code as conversas de que você não precisa (as arquivadas também contam).",
  "hd.g3":
    "O T3 Code guarda os eventos de uma conversa apagada (problema 17845 do T3 Code), então o arquivo pode não diminuir. Se não diminuir, copie o arquivo para um lugar seguro e peça ao suporte do T3 Code para compactá-lo.",
  "hd.g4":
    "Um registro tão grande costuma significar que o T3 Code não o recolheu. Feche o T3 Code por completo e abra de novo: o SQLite recolhe o registro quando a última conexão fecha.",
  "hd.g5": "Confira de novo aqui quando terminar. O arquivo é {file}.",
  "hd.kbTakes": "O banco de dados do {product} ocupa {size}.",
  "hd.kbGrown":
    "O banco de dados do {product} cresceu para {size}. Limpar o registro de atividade antigo faz ele diminuir.",
  "hd.cleanUp": "Limpar",
  "hd.cleanConfirm":
    "O {product} copia o banco de dados primeiro (as {keep} cópias mais novas ficam, as mais antigas são removidas) e depois remove do registro de atividade o que tem mais de {days} dias. Os seus bots, conversas, rotinas e configurações não são mexidos.",
  "hd.walSmall": "O registro de trabalho do {product} está pequeno ({size}).",
  "hd.walGrown":
    "O registro do banco de dados do {product} cresceu para {size}. Ele deveria ficar pequeno: recolhê-lo para o banco de dados devolve esse espaço.",
  "hd.shrinkLog": "Encolher o registro",
  "hd.memUse": "O {product} está usando {size} de memória.",
  "hd.memHigh": "O {product} está usando {size} de memória, mais do que deveria. Reiniciar devolve a memória.",
  "hd.restart": "Reiniciar",
  "hd.restartConfirm":
    "O {product} reinicia por alguns segundos. Os seus bots não perdem o trabalho, e o que está em execução continua.",
  "hd.closeOpen": "Feche o {product} e abra de novo.",
  "hd.serviceInstall": "Para ele abrir sozinho e reiniciar direito, execute: {command}",
  "hd.noDisk": "Este sistema não diz quanto espaço livre há no disco.",
  "hd.diskOk": "{size} livres no disco com os dados dos seus bots.",
  "hd.diskLow": "Só {size} livres no disco com os dados dos seus bots.",
  "hd.diskFull":
    "O disco com os dados dos seus bots está quase cheio ({size} livres). Os bots param de trabalhar quando ele enche.",
  "hd.diskTotal": "{path}\n{size} no total",
  "hd.diskFreeText": "{size} livres",
  "hd.d1": "Apague arquivos de que você não precisa mais, ou mude pastas grandes para outro disco.",
  "hd.d2": "O banco de dados do motor do Kinbot costuma ser a maior coisa aqui: veja “Dados do motor do Kinbot” acima.",
  "hd.checkpointFailed": "Não deu para esvaziar o registro.",
  "hd.logWent": "O registro foi de {before} para {after}.",
  "hd.copied": "Copiei o banco de dados do {product} ({size}).",
  "hd.removed":
    "Removi {count} entradas antigas de atividade. Os dados do {product} foram de {before} para {after}. Uma cópia foi feita antes.",
  "hd.alreadyInPath": "Essa pasta já está no PATH do serviço.",
  "hd.addFailed": "Não deu para adicionar a pasta ({reason}), então o arquivo do serviço voltou como estava.",
  "hd.restartingSee": "Reiniciando o {product} para ele enxergar a pasta…",
  "hd.notService":
    "O {product} não está sendo executado como serviço em segundo plano, então não consegue reiniciar sozinho. Feche e abra de novo.",
  "hd.scheduleFailed": "Não deu para agendar a reinicialização: {reason}",
  "hd.restarting": "O {product} está reiniciando.",
  "hd.useMethod": "Use {method}",
  "hd.noCheck": "Essa verificação não existe.",
  "hd.noAction": "Essa ação não existe.",
  "hd.onThatComputer": "Faça isso no computador em que o Kinbot é executado.",
  "hd.didntWork": "Não deu certo.",
  "hd.winService":
    "No Windows, execute `kinbot service install` em um terminal onde o comando funciona: ele grava o PATH desse terminal no serviço.",
  "hd.fullPath": "Qual pasta? Precisa ser o caminho completo.",
  "hd.notKnown": "Essa não é uma pasta onde o Kinbot procura programas.",
  "hd.noCommand": "Nenhum comando dos provedores de IA está nessa pasta.",
  "hd.botsCanChange":
    "Os bots podem mudar {dir}, então o {product} não executa programas dela enquanto os bots estão isolados. Instale o comando em uma pasta do sistema.",
  "hd.notInstalledService":
    "O {product} não está instalado como serviço em segundo plano neste computador, então não há PATH de serviço para consertar.",
  "hd.fileMissing": "Não achei o arquivo do serviço.",
  "hd.dropIn":
    "{dropIn} define o PATH do serviço e vale mais que o arquivo do serviço, então editar o arquivo não mudaria nada. Adicione {dir} lá.",
  "hd.fileUnreadable": "Não deu para ler o arquivo do serviço.",
  "hd.fileForeign":
    "O arquivo do serviço não está no formato que o {product} escreveu, então foi deixado como estava. Execute `kinbot service install` para escrevê-lo de novo.",
  "hd.noServiceFile": "Não achei o arquivo do serviço.",
  "hd.noRestartHere": "Reiniciar daqui não é possível neste sistema.",
  "hd.msBase": "Os bots podem pesquisar o que lembram{size}.",
  "hd.msCopying": "A pesquisa na memória está funcionando e copiando os arquivos de memória dos seus bots.",
  "hd.msPages": "{count, plural, one {# página} other {# páginas}}",
  "hd.msOnDisk": "{size} em disco",
  "hd.msMemory": "{size} de memória em uso",
  "hd.msImported": "os arquivos de todos os bots copiados",
  "hd.msImporting": "copiando os arquivos dos bots",
  "hd.msSkipped": "{count} linhas ficaram fora da cópia",
  "hd.msInstall": "Conecte este computador à internet e execute: {command}",
  "hd.msRestart":
    "Reinicie o Kinbot ({command}). Nada se perde enquanto isso: os arquivos de memória continuam sendo o que os bots leem.",
  "hd.msHow": "Como instalar",
  "hd.walTitle": "O registro do banco de dados do Kinbot",
  "hd.leftTitle": "Uma sala apagada ainda está trabalhando",
  "hd.leftText":
    "Ainda em execução, de uma sala ou conversa privada que foi apagada: {names}. Até terminar, o bot dela não usa o Cofre nem outras ferramentas protegidas.",
  "hd.leftWith":
    "{name} e {count, plural, one {# conversa auxiliar que ela abriu} other {# conversas auxiliares que ela abriu}}",
  "hd.leftPrivate": "uma conversa privada",
  "repos.source": "Os repositórios nas pastas dos bots",
  "repos.title": "{name}: programas em um repositório",
  "repos.message":
    "Algo aqui poderia iniciar um programa como você, ou levar o git a outro lugar, se você ou outro programa seu usar o git nesta pasta. O bot pode escrever nela.",
  "repos.messageProject":
    "Algo aqui poderia iniciar um programa como você, ou levar o git a outro lugar, quando o git é usado nesta pasta. Pode ser seu (o husky e o Git LFS fazem isso), mas o bot também escreve neste projeto.",
  "repos.scroll": "A lista continua: role para ver o resto.",
  "repos.show": "Ver",
  "repos.leads": "leva a {to}, fora da pasta do bot",
  "repos.leadsWithin": "leva a {to}",
  "repos.unfollowed": "leva a {to}, que não dá para seguir daqui",
  "repos.endless": "um link que não dá para seguir até o fim, então ninguém sabe dizer onde o git gravaria",
  "repos.tooBig": "grande demais para olhar",
  "repos.tooMany": "leva a mais de {count} arquivos",
  "repos.tooMuch": "tem mais do que cabe aqui",
  "repos.more": "e mais {count}",
  "repos.hidden": "(escondido, pode ser uma senha)",
  "repos.moreFiles":
    "{count, plural, one {Mais um arquivo aparece} other {Mais # arquivos aparecem}} depois que você aceitar estes.",
  "repos.moreRows":
    "{count, plural, one {Mais um repositório deste bot poderia} other {Mais # repositórios deste bot poderiam}} fazer o mesmo. Esta é a lista.",
  "repos.moreRowsHow": "O que você aceita dá lugar aos próximos.",
  "repos.linksTitle": "{name}: links que levam para fora da pasta",
  "repos.links":
    "{count, plural, one {Um link nesta pasta leva} other {# links nesta pasta levam}} a outro lugar, que não é olhado. Usar o git por {count, plural, one {ele} other {eles}} é usá-lo lá, e um dentro do .git, ou de uma pasta a que o .git leva, faz o git gravar lá.",
  "repos.remote": "um remoto em {to}, fora da pasta do bot: um push para lá executa os hooks daquele lugar",
  "repos.hooks":
    "{count, plural, one {Um hook que o git inicia} other {# hooks que o git inicia}} sozinho: {names}. O que {count, plural, one {ele faz não aparece aqui: leia-o} other {eles fazem não aparece aqui: leia-os}} nesta pasta.",
  "repos.hiddenFiles":
    "{count, plural, one {Algo daqui não pôde ser olhado} other {# coisas daqui não puderam ser olhadas}}",
  "repos.moreCut": "{count, plural, one {Mais um arquivo não aparece} other {Mais # arquivos não aparecem}} aqui.",
  "repos.blindTitle": "{name}: repositórios que não dá para olhar",
  "repos.blind":
    "{count, plural, one {Um repositório deste bot não pôde ser olhado por inteiro} other {# repositórios deste bot não puderam ser olhados por inteiro}}: um arquivo não pode ser lido ou é grande demais, ou o git não respondeu. Então ninguém sabe dizer o que o git faria ali.",
  "repos.unasked": "o git não respondeu sobre este repositório, então pode faltar algo dele aqui",
  "repos.halfway":
    "uma operação que o git deixou pela metade (um rebase, por exemplo): continuá-la executa os comandos guardados aqui, que não aparecem",
  "repos.unread": "não pode ser lido, então ninguém sabe dizer o que ele executa",
  "repos.how":
    "Se você não reconhece, não use o git nessa pasta. Pergunte a {name} o que é, ou apague o arquivo ou essa linha.",
  "repos.acceptWhen":
    "Se é seu, ou se você já esperava, aceite. Se mudar, o aviso volta, a não ser que mude para algo que você já aceitou antes.",
  "repos.cantAccept": "O que não aparece inteiro aqui não pode ser aceito: abra o arquivo e olhe.",
  "repos.accept": "Aceitar",
  "repos.confirm":
    "O {product} para de avisar sobre estes arquivos como estão agora. Nada muda neles, e o aviso volta se algum mudar para algo que você não aceitou.",
  "repos.accepted": "Aceito. Se mudar para algo que você não aceitou, o aviso volta.",
  "repos.changed": "Algo mudou neste repositório desde que você olhou. Verifique de novo e leia mais uma vez.",
  "repos.elsewhere": "{name}: repositórios fora do lugar deles",
  "repos.elsewhereText":
    "{count, plural, one {Há um repositório} other {Há # repositórios}} na pasta principal de um bot. Os novos vão em {dir}/, dentro da pasta do bot. {count, plural, one {Este continua} other {Estes continuam}} funcionando onde {count, plural, one {está} other {estão}}.",
  "repos.move": "Para arrumar, peça ao bot para mover cada um para {dir}/. Nada é movido sozinho.",
  "repos.partial": "{name}: nem tudo na pasta foi olhado",
  "repos.partialText":
    "A busca por repositórios que executam programas não conseguiu olhar alguns lugares, então pode haver mais do que aparece aqui.",
  "repos.missedUnread": "não pode ser lida",
  "repos.missedBig": "tem coisa demais para olhar tudo",
  "repos.missedTime": "ainda não deu tempo",
  "repos.partialHow":
    "Verifique de novo daqui a pouco. Se um lugar continuar aqui, não use o git nele antes de saber o que há ali. A pasta de um bot normalmente não tem nenhum que não possa ser lido.",
  "hd.leftClear": "Parar e apagar",
  "hd.leftConfirm":
    "O {product} para e apaga de vez, com tudo o que foi escrito ali: {names}. As rotinas que respondem ali saem antes. Se você escreveu em alguma depois de apagar a sala, ela fica.",
  "hd.leftCleared": "Parada e apagada.",
  "hd.leftKept": "Nem tudo foi apagado: algo ali pode ser seu, então ficou como estava.",
  "hd.leftStill": "Não deu para parar e apagar agora. Tente de novo daqui a pouco.",
  "hd.leftChanged": "Isto mudou desde que você abriu, então nada foi apagado. Confira de novo.",
};
