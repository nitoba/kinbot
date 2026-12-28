// Brazilian Portuguese for what Settings says about each section and row. docs/design/GLOSSARY-pt-BR.md has the terms.
import type { EN_SETTINGS_ROWS } from "../en/settings-rows.mts";

export const PT_SETTINGS_ROWS: Record<keyof typeof EN_SETTINGS_ROWS, string> = {
  "settings.sub.general": "Quem você é e como o Kinbot fala com você.",
  "settings.sub.appearance": "Muda na hora, e vale em todos os seus aparelhos.",
  "settings.sub.notifications":
    "Um aviso nos seus aparelhos quando um bot precisa de você ou termina o que você pediu.",
  "settings.sub.voice": "Fale com seus bots e ouça as respostas.",
  "settings.sub.bots": "As seções agrupam os bots na barra lateral e no mapa. Arraste para mudar a ordem.",
  "settings.sub.permissions": "O que cada bot pode fazer sem perguntar antes.",
  "settings.sub.models": "As contas de IA que seus bots usam para pensar, e o modelo de cada coisa.",
  "settings.sub.room-router":
    "Opcional. Numa sala, quando ninguém é @mencionado, um modelo pequeno escolhe qual bot responde. Sem ele, quem responde é o líder da sala, como hoje.",
  "settings.sub.vault":
    "Logins e dados de contato que seus bots podem usar. Ficam criptografados neste computador; os bots nunca veem uma senha, só a usam.",
  "settings.sub.machines":
    "Os computadores vinculados a este Kinbot. O trabalho de programação é executado onde você escolher.",
  "settings.sub.remote-access":
    "Abra o Kinbot no celular e em outros computadores. Escolha um jeito de entrar; dá para ligar mais de um.",
  "settings.sub.computer": "Uma área de trabalho remota que os bots veem e controlam, para aplicativos sem API.",
  "settings.sub.updates":
    "O Kinbot procura versões novas todo dia. Instalar reinicia o serviço e volta para a versão anterior se ele não abrir.",
  "settings.sub.usage-stats": "Estatísticas anônimas ajudam o projeto Kinbot. Ficam desligadas até você ligar.",
  "settings.sub.beta": "Recursos em teste. Podem mudar ou sair.",

  "settings.row.general.name": "Seu nome",
  "settings.row.general.name.help": "Seus bots usam o nome quando falam com você.",
  "settings.row.general.timezone": "Fuso horário",
  "settings.row.general.timezone.help": "Pego deste computador. As rotinas seguem o do servidor do Kinbot.",
  "settings.row.general.voice-language": "Idioma da voz",
  "settings.row.general.voice-language.help": "Para conversas por voz, só neste aparelho.",
  "settings.row.general.cloud-transcription": "Transcrição na nuvem",
  "settings.row.general.cloud-transcription.help": "Beta. O áudio vai para o serviço que você escolher.",
  "settings.row.general.cloud-key": "Chave da API",
  "settings.row.general.cloud-key.help": "Fica salva e criptografada no gateway. Cole uma nova para trocar.",
  "settings.row.general.cloud-model": "Modelo de transcrição",
  "settings.row.general.cloud-model.help": "O modelo que o serviço usa para escrever suas palavras.",
  "settings.row.general.setup-guide": "Configurar de novo",
  "settings.row.general.setup-guide.help": "Refaz os passos do começo. O que já está pronto continua pronto.",
  "settings.row.general.sign-out": "Sair",
  "settings.row.general.sign-out.help": "Sai deste aparelho. Seus bots continuam trabalhando.",

  "settings.row.appearance.theme": "Tema",
  "settings.row.appearance.theme.help": "Siga o sistema, ou escolha claro ou escuro.",
  "settings.row.appearance.themes": "Temas",
  "settings.row.appearance.themes.help":
    "Escolha um pronto, crie o seu ou traga um do T3 Code. Importar, exportar e novo tema.",
  "settings.row.appearance.size": "Tamanho do texto",
  "settings.row.appearance.size.help": "Vale para o app inteiro, neste aparelho.",
  "settings.row.appearance.corners": "Cantos",
  "settings.row.appearance.corners.help":
    "O quanto os botões, cartões e campos são arredondados: retos, suaves ou redondos.",
  "settings.row.appearance.sides": "Lado das mensagens",
  "settings.row.appearance.sides.help":
    "As suas à direita e as dos bots à esquerda, ou todas de um lado só. Vale em conversas, salas e tópicos.",
  "settings.row.appearance.font": "Fonte",
  "settings.row.appearance.font.help":
    "O texto do aplicativo: Geist, Inter ou a do sistema. O código continua em monoespaçada.",
  "settings.row.appearance.accent": "Cor dos botões",
  "settings.row.appearance.accent.help": "Use a cor de cada bot nos botões dele, ou deixe tudo neutro.",
  "settings.row.appearance.width": "Largura da conversa",
  "settings.row.appearance.width.help":
    "Vale em conversas, salas e tópicos no computador. No celular a conversa já usa a tela toda.",
  "settings.row.appearance.sidebar": "Barra lateral",
  "settings.row.appearance.sidebar.help":
    "Recolhida mostra só os rostos; aberta mostra nomes e o que cada bot faz agora. ⌘B alterna. Só neste aparelho.",
  "settings.row.appearance.sidebar-all": "Mostrar tudo na barra lateral",
  "settings.row.appearance.sidebar-all.help": "Para quem prefere ver todos os itens desde o começo.",
  "settings.row.appearance.fullscreen": "Tela cheia",
  "settings.row.appearance.fullscreen.help": "Esconde a barra de status no celular. Volta com um toque.",

  "settings.row.notifications.device": "Avisos neste aparelho",
  "settings.row.notifications.device.help":
    "Aprovações, perguntas, rotinas que falharam e trabalho pronto chegam até com a aba fechada.",

  "settings.row.voice.hold": "Segurar para falar",
  "settings.row.voice.hold.help":
    "Grava enquanto você segura o microfone. Solte para enviar, arraste para o lado para cancelar.",
  "settings.row.voice.hands-free": "Mãos livres",
  "settings.row.voice.hands-free.help": "Toque uma vez para começar e outra para parar. Bom para falar mais tempo.",
  "settings.row.voice.mic": "Microfone",
  "settings.row.voice.mic.help": "O Kinbot lembra neste aparelho.",
  "settings.row.voice.send-as": "Mandar como",
  "settings.row.voice.send-as.help": "Áudio com o texto embaixo, como no WhatsApp, ou só o texto.",
  "settings.row.voice.language": "Idioma",
  "settings.row.voice.language.help": "Como o microfone escuta.",
  "settings.row.voice.try": "Experimentar",
  "settings.row.voice.try.help": "Diga algo com palavras em inglês no meio.",
  "settings.row.voice.voice": "Voz",
  "settings.row.voice.voice.help": "Deste aparelho. Cada aparelho escolhe a sua.",
  "settings.row.voice.speed": "Velocidade",
  "settings.row.voice.speed.help": "A velocidade da leitura das respostas.",
  "settings.row.voice.read-aloud": "Ler as respostas novas em voz alta",
  "settings.row.voice.read-aloud.help": "Só com a conversa aberta e o celular fora do silencioso.",
  "settings.row.voice.preview": "Ouvir",
  "settings.row.voice.preview.help": "Ouça a voz e a velocidade que você escolheu.",
  "settings.row.voice.local": "Neste computador",
  "settings.row.voice.local.help":
    "Sua voz não sai daqui: um modelo de fala guardado neste computador escreve o que você fala. Baixe, escolha e apague modelos.",
  "settings.row.voice.browser": "Navegador",
  "settings.row.voice.browser.help": "O reconhecimento do próprio navegador. Pode usar a internet.",
  "settings.row.voice.service": "Serviço externo",
  "settings.row.voice.service.help":
    "Com a sua chave: um serviço compatível com a OpenAI. Seu áudio vai para ele. Endereço, chave e modelo; Testar e salvar confere antes.",

  "settings.row.bots.new": "Novo bot",
  "settings.row.bots.new.help": "Crie um bot com rosto, nome e modelo próprios.",
  "settings.row.bots.adopt": "A partir de um projeto",
  "settings.row.bots.adopt.help":
    "Escolha um dos projetos deste computador. O bot trabalha na pasta dele, e o git nunca vê os arquivos do bot.",
  "settings.row.bots.section": "Nova seção",
  "settings.row.bots.section.help":
    "Cria uma seção vazia para guardar bots. Arraste um bot para dentro dela, ou use o “…” dele.",
  "settings.row.bots.list": "Seus bots",
  "settings.row.bots.list.help":
    "Cada bot, a pasta dele e a seção em que está. Um bot criado de um projeto pode voltar a ser só um projeto.",
  "settings.row.bots.import": "Importar bot…",
  "settings.row.bots.import.help":
    "Cria um bot a partir de um ZIP exportado de outro Kinbot. Você confere instruções, memória, habilidades e rotinas antes de qualquer coisa ser gravada.",
  "settings.row.bots.spending": "Limites de gasto",
  "settings.row.bots.spending.help":
    "Limite o que cada bot pode gastar por mês. Avisa e pausa onde você escolheu em Uso e limites (80% e 100% no começo), e você pode continuar mesmo assim.",
  "settings.row.bots.skills": "Habilidades",
  "settings.row.bots.skills.help": "O que seus bots sabem fazer, e as que você adiciona.",

  "settings.row.permissions.default": "Aprovações",
  "settings.row.permissions.default.help":
    "O padrão para bots novos e para os que não têm nível próprio: as verificações de aprovação do provedor antes de agir.",
  "settings.row.permissions.per-bot": "Acesso de cada bot",
  "settings.row.permissions.per-bot.help": "Perguntar antes, Revisão automática ou Acesso total, um bot de cada vez.",
  "settings.row.permissions.bot-rules": "Regras de cada bot",
  "settings.row.permissions.bot-rules.help":
    "Regras Sempre permitir e Nunca permitir de cada bot. O Kinbot garante que valem, até com Acesso total.",
  "settings.row.permissions.always-ask": "Sempre perguntar",
  "settings.row.permissions.always-ask.help":
    "Os bots recebem a instrução de parar e perguntar quando uma ação combina, mesmo com acesso total.",
  "settings.row.permissions.allow": "Nunca perguntar",
  "settings.row.permissions.allow.help": "Os bots recebem a instrução de seguir sem perguntar quando uma ação combina.",
  "settings.row.permissions.chat-permissions": "Conversas podem dar permissões",
  "settings.row.permissions.chat-permissions.help":
    "As conversas que seus bots e outras conversas abrem ou respondem agem nesses pedidos como se fossem você, sem pedir que você confirme de novo.",
  "settings.row.permissions.isolation": "Isolar os bots dos segredos do Kinbot",
  "settings.row.permissions.isolation.help":
    "No Linux e no macOS, e pede uma senha do Kinbot. Deixa a chave do cofre e os tokens do Kinbot mais difíceis de um bot alcançar: o Claude Code é executado numa área isolada que os esconde e deixa só para leitura os arquivos que um bot poderia usar para desfazer isso. Enquanto está ligado, os bots só usam as ferramentas do motor do Kinbot nas próprias conversas (ainda podem mandar mensagem para a conversa de outro bot) e não alcançam outros computadores; as rotinas só postam na conversa do próprio bot; bots novos começam no Claude; suas pastas de configuração (~/.config, ~/.local/bin) ficam só para leitura; e os comandos de terminal de um bot só gravam dentro da pasta dele (no Linux também não alcançam servidores deste computador, localhost). O Kinbot pede a sua senha neste computador também, e as pastas de perfil dos navegadores comuns e os cookies salvos de outros aplicativos ficam escondidos dos bots. Suas chaves GPG e o seu acesso à AWS também, então um bot não assina commits do Git com GPG; suas chaves SSH continuam legíveis no Linux e ficam escondidas no Mac. Num projeto de que se fez um bot, suas próprias sessões fora do Kinbot também não usam suas chaves GPG nem o seu acesso à AWS. A internet continua ligada. Reduz o risco, não elimina: bots no Codex não ficam isolados e podem ler o que os bots do Claude deixam na pasta dos bots, e todo bot ainda pode usar o navegador com login e os seus aplicativos conectados. Ao desligar, as configurações do Claude de cada bot voltam como estavam.",
  "settings.row.permissions.isolation.tag": "Experimental",
  "settings.row.permissions.isolation.caution":
    "Reduz o risco de um bot ler os segredos do Kinbot, mas não elimina: o bot continua sendo executado como o seu usuário.",

  "settings.row.models.default": "Modelo padrão",
  "settings.row.models.default.help": "Para bots e conversas novas.",
  "settings.row.models.backup": "Reserva",
  "settings.row.models.backup.help": "Quando o padrão chega no limite, nas conversas novas.",
  "settings.row.models.avatar": "Desenhar rostos",
  "settings.row.models.avatar.help": "Cria as caras que você descreve no editor de avatar.",
  "settings.row.models.providers": "Contas de IA",
  "settings.row.models.providers.help": "Entre numa conta de IA, ou instale o programa dela, para seus bots usarem.",
  "settings.row.models.usage": "Uso do plano",
  "settings.row.models.usage.help": "Quanto do plano de cada conta seus bots já usaram.",

  "settings.row.room-router.model": "Modelo de decisão",
  "settings.row.room-router.model.help":
    "Um modelo pequeno que lê as últimas mensagens da sala e escolhe um bot, ou ninguém. Os bots nunca veem a chave dele.",
  "settings.row.room-router.limit": "Limite por dia",
  "settings.row.room-router.limit.help": "Depois dele, o líder responde até amanhã.",

  "settings.row.vault.items": "Itens do cofre",
  "settings.row.vault.items.help":
    "Busque, adicione, importe de um CSV, mostre, copie e exporte suas senhas, logins e dados de contato.",
  "settings.row.machines.linked": "Computadores vinculados",
  "settings.row.machines.linked.help":
    "Os computadores vinculados ou que o Tailscale encontra, e a troca entre nós do Kinbot.",
  "settings.row.machines.work": "Onde o trabalho é executado",
  "settings.row.machines.work.help":
    "Onde o trabalho de programação começa (repositórios, builds, testes), e para onde vai enquanto esse computador está fora. Cada bot pode escolher diferente nos detalhes dele.",
  "settings.row.remote.ways": "Jeitos de entrar",
  "settings.row.remote.ways.help":
    "Tailscale, um link da Cloudflare ou seu próprio domínio, com endereço, QR code e a senha de um link público.",
  "settings.row.computer.info": "Computador do bot",
  "settings.row.computer.info.help":
    "Todos os seus bots dividem este computador: os arquivos, o navegador e os logins. Mostra a conexão, a pasta dos bots e o ambiente dos agentes.",
  "settings.row.computer.desktop": "Endereço da área de trabalho remota",
  "settings.row.computer.desktop.help":
    "Mostra uma área de trabalho que seus bots dividem, como o noVNC numa tela virtual, na visão Computador, no lugar do navegador do Kinbot.",
  "settings.row.computer.desktop-how": "Como os bots controlam",
  "settings.row.computer.desktop-how.help":
    "Uma nota para as instruções de todo bot, como o Chrome por CDP num endereço local, ou o xdotool com uma tela.",
  "settings.row.computer.connectors": "Os servidores MCP foram para Conectores",
  "settings.row.computer.connectors.help":
    "As ferramentas que seus bots usam, e os logins delas, agora estão em Configurações › Conectores, junto dos aplicativos conectados.",
  "settings.row.computer.connect-apps": "Conectar aplicativos",
  "settings.row.computer.connect-apps.help": "Busque plugins e conecte os aplicativos que seus bots podem usar.",

  "settings.row.updates.version": "Versão",
  "settings.row.updates.version.help": "A versão que você usa, o que uma mais nova traz, e Instalar e reiniciar.",
  "settings.row.updates.auto": "Instalar sozinho",
  "settings.row.updates.auto.help":
    "Instala as versões novas quando nenhum bot está trabalhando nem esperando por você, e reinicia o Kinbot.",
  "settings.row.updates.t3": "Motor do Kinbot",
  "settings.row.updates.t3.help": "O que faz os seus bots trabalharem.",
  "settings.row.usage-stats.share": "Compartilhar estatísticas de uso anônimas",
  "settings.row.usage-stats.share.help": "Uma vez por dia. Nunca vão mensagens, nomes, arquivos nem logins.",
  "settings.row.beta.projects": "Quadro de projetos",
  "settings.row.beta.projects.help":
    "Um quadro ao vivo dos seus projetos, tarefas, computadores e do que é executado onde, mantido por você e pelos seus bots.",
  "settings.row.beta.roomFolder": "Pasta de projeto em uma sala",
  "settings.row.beta.roomFolder.help":
    "Os bots de uma sala trabalham juntos em uma pasta deste computador. Você escolhe nas configurações da sala, e eles podem mudar os arquivos dela.",
  "settings.row.beta.settleBotThreads": "Arrumar as conversas dos bots no T3 Code",
  "settings.row.beta.settleBotThreads.help":
    "Deixa a barra lateral do T3 Code só para as suas conversas. As conversas dos bots, os ajudantes e as rotinas são arrumados quando ficam quietos; uma mensagem nova acorda a conversa como sempre.",
  "settings.row.beta.profiles": "Perfis de usuário",
  "settings.row.beta.profiles.help":
    "Perfis separados neste computador, cada um com seus bots, salas, configurações e cofre. Os perfis abrem só neste aparelho.",
};
