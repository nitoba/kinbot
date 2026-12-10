// Brazilian Portuguese for what Settings says about each section and row. docs/design/GLOSSARY-pt-BR.md has the terms.
import type { EN_SETTINGS_ROWS } from "../en/settings-rows.mts";

export const PT_SETTINGS_ROWS: Record<keyof typeof EN_SETTINGS_ROWS, string> = {
  "settings.sub.general": "Quem você é e como o Kinbot fala com você.",
  "settings.sub.appearance": "Muda na hora, e vale em todos os seus aparelhos.",
  "settings.sub.notifications":
    "Um aviso nos seus aparelhos quando um bot precisa de você ou termina o que você pediu.",
  "settings.sub.voice": "Fale com seus bots e ouça as respostas.",
  "settings.sub.bots": "As seções agrupam os bots na barra lateral e no mapa. Arraste para mudar a ordem.",
  "settings.sub.permissions":
    "O que cada bot pode fazer antes de perguntar. As regras Nunca permitir são garantidas pelo Kinbot; a sua lista Sempre perguntar vai para todos os bots como uma instrução que o T3 não garante.",
  "settings.sub.models": "As contas de IA que seus bots usam para pensar, e o modelo de cada coisa.",
  "settings.sub.room-router":
    "Opcional. Numa sala, quando ninguém é @mencionado, um modelo pequeno escolhe qual bot responde. Sem ele, quem responde é o líder da sala, como hoje.",
  "settings.sub.vault":
    "Logins e dados de contato que seus bots podem usar. Ficam criptografados neste computador; os bots nunca veem uma senha, só a usam.",
  "settings.sub.machines": "Os computadores ligados a este Kinbot. O trabalho de programação roda onde você escolher.",
  "settings.sub.remote-access":
    "Abra o Kinbot no celular e em outros computadores. Escolha um jeito de entrar; dá para ligar mais de um.",
  "settings.sub.computer": "Uma área de trabalho remota que os bots veem e controlam, para apps sem API.",
  "settings.sub.updates":
    "O Kinbot procura versões novas todo dia. Instalar reinicia o serviço e volta para a versão anterior se ele não abrir.",
  "settings.sub.usage-stats": "Estatísticas anônimas ajudam o projeto Kinbot. Ficam desligadas até você ligar.",
  "settings.sub.beta": "Recursos em teste. Podem mudar ou sair.",

  "settings.row.general.name": "Seu nome",
  "settings.row.general.name.help": "Seus bots usam o nome quando falam com você.",
  "settings.row.general.timezone": "Fuso horário",
  "settings.row.general.timezone.help": "Pego deste computador. As rotinas rodam no relógio do servidor do T3 Code.",
  "settings.row.general.voice-language": "Idioma da voz",
  "settings.row.general.voice-language.help":
    "Para conversas por voz. O ditado tem o seu próprio em Voz. Um idioma que não seja português nem inglês também vale para o ditado. Só neste aparelho.",
  "settings.row.general.t3-transcription": "Transcrever no T3 Code",
  "settings.row.general.t3-transcription.help":
    "O ditado grava aqui e o seu servidor T3 Code transcreve e descarta o áudio. Entra sozinho quando este navegador não tem entrada de voz.",
  "settings.row.general.cloud-transcription": "Transcrição na nuvem",
  "settings.row.general.cloud-transcription.help":
    "Beta. Mais precisa. Transcreve com OpenAI ou Gemini: o gateway manda o áudio para o serviço que você escolher. Desligada, vale o navegador ou o T3 Code.",
  "settings.row.general.cloud-key": "Chave da API",
  "settings.row.general.cloud-key.help": "Fica salva e criptografada no gateway. Cole uma nova para trocar.",
  "settings.row.general.cloud-model": "Modelo de transcrição",
  "settings.row.general.cloud-model.help": "O modelo que o serviço usa para escrever suas palavras.",
  "settings.row.general.setup-guide": "Configurar de novo",
  "settings.row.general.setup-guide.help":
    "Refaz os passos do começo: T3 Code, contas de IA, um bot novo, o aplicativo e as notificações. O que já está pronto continua pronto.",
  "settings.row.general.sign-out": "Sair",
  "settings.row.general.sign-out.help": "Sai deste aparelho. Seus bots continuam trabalhando.",

  "settings.row.appearance.theme": "Tema",
  "settings.row.appearance.theme.help": "Siga o sistema, ou escolha claro ou escuro.",
  "settings.row.appearance.themes": "Temas",
  "settings.row.appearance.themes.help":
    "Escolha um pronto, crie o seu ou traga um do T3 Code. Importar, exportar e novo tema.",
  "settings.row.appearance.size": "Tamanho",
  "settings.row.appearance.size.help": "Deixa tudo maior ou menor, como um zoom.",
  "settings.row.appearance.corners": "Cantos",
  "settings.row.appearance.corners.help":
    "O quanto os botões, cartões e campos são arredondados: retos, suaves ou redondos.",
  "settings.row.appearance.font": "Fonte",
  "settings.row.appearance.font.help":
    "O texto do app: Geist, Inter ou a do sistema. O código continua em monoespaçada.",
  "settings.row.appearance.accent": "Cor dos botões",
  "settings.row.appearance.accent.help": "Use a cor de cada bot nos botões dele, ou deixe tudo neutro.",
  "settings.row.appearance.sidebar": "Barra lateral",
  "settings.row.appearance.sidebar.help":
    "Recolhida mostra só os rostos; aberta mostra nomes e o que cada bot faz agora. ⌘B alterna. Só neste aparelho.",
  "settings.row.appearance.fullscreen": "Tela cheia",
  "settings.row.appearance.fullscreen.help": "Esconde a barra de status no celular. Volta com um toque.",

  "settings.row.notifications.device": "Avisos neste aparelho",
  "settings.row.notifications.device.help":
    "Aprovações, perguntas, rotinas que falharam e trabalho pronto chegam até com a aba fechada.",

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
  "settings.row.voice.device": "Este aparelho",
  "settings.row.voice.device.help": "Grátis, privado e funciona sem internet. Serve para a maioria das pessoas.",
  "settings.row.voice.service": "Um serviço compatível com a OpenAI",
  "settings.row.voice.service.help":
    "Funciona melhor com idiomas misturados. Seu áudio vai para esse serviço. Endereço, chave e modelo; Testar e salvar confere antes.",

  "settings.row.bots.new": "Novo bot",
  "settings.row.bots.new.help": "Crie um bot com rosto, nome e modelo próprios.",
  "settings.row.bots.adopt": "A partir de um projeto",
  "settings.row.bots.adopt.help":
    "Escolha um dos projetos do T3 Code deste computador. O bot trabalha na pasta dele, e o git nunca vê os arquivos do bot.",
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
    "Limite o que cada bot pode gastar por mês. Avisa aos 80% e pausa aos 100%, e você pode continuar mesmo assim.",
  "settings.row.bots.skills": "Habilidades",
  "settings.row.bots.skills.help": "O que seus bots sabem fazer, e as que você adiciona.",

  "settings.row.permissions.default": "Aprovações",
  "settings.row.permissions.default.help":
    "O padrão para bots novos: as verificações de aprovação do provedor antes de agir.",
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
    "Só no Linux, e pede uma senha do Kinbot. Deixa a chave do cofre e os tokens do Kinbot mais difíceis de um bot alcançar: o Claude Code roda numa área isolada que os esconde e deixa só para leitura os arquivos que um bot poderia usar para desfazer isso. Enquanto está ligado, os bots não podem abrir nem responder outras conversas, bots ou computadores; as rotinas só postam na conversa do próprio bot; bots novos começam no Claude; suas pastas de configuração (~/.config, ~/.local/bin) ficam só para leitura; e os comandos de terminal de um bot não alcançam servidores deste computador (localhost) e só gravam dentro da pasta dele. O Kinbot pede a sua senha neste computador também, e as pastas de perfil dos navegadores comuns e os cookies salvos de outros apps ficam escondidos dos bots. A internet continua ligada. Reduz o risco, não elimina: bots no Codex não ficam isolados e podem ler o que os bots do Claude deixam na pasta dos bots, e todo bot ainda pode usar o navegador com login e os seus aplicativos conectados. Ao desligar, as configurações do Claude de cada bot voltam como estavam.",
  "settings.row.permissions.isolation.tag": "Experimental",
  "settings.row.permissions.isolation.caution":
    "Reduz o risco de um bot ler os segredos do Kinbot, mas não elimina: o bot continua rodando como o seu usuário.",

  "settings.row.models.default": "Modelo padrão",
  "settings.row.models.default.help": "Para bots e conversas novas. Cada bot pode trocar nos detalhes dele.",
  "settings.row.models.backup": "Reserva",
  "settings.row.models.backup.help":
    "O T3 Code usa quando o padrão chega no limite, nas conversas novas. Rotinas em conversa própria mantêm o modelo delas.",
  "settings.row.models.avatar": "Desenhar rostos",
  "settings.row.models.avatar.help":
    "Cria as caras que você descreve no editor de avatar de um bot, em Desenhado pelos seus bots.",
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
    "Busque, adicione, importe de um CSV, mostre, copie e exporte seus logins e dados de contato.",
  "settings.row.machines.linked": "Computadores ligados",
  "settings.row.machines.linked.help":
    "Os computadores que o seu T3 Code liga ou o Tailscale encontra, e a troca entre nós do Kinbot.",
  "settings.row.machines.work": "Onde o trabalho roda",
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
    "Mostra uma área de trabalho que seus bots dividem, como o noVNC numa tela virtual, na visão Computador, no lugar do navegador do T3 Code.",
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
  "settings.row.updates.t3": "T3 Code",
  "settings.row.updates.t3.help": "O servidor T3 Code com que este app conversa.",
  "settings.row.usage-stats.share": "Compartilhar estatísticas de uso anônimas",
  "settings.row.usage-stats.share.help": "Uma vez por dia. Nunca vão mensagens, nomes, arquivos nem logins.",
  "settings.row.beta.projects": "Quadro de projetos",
  "settings.row.beta.projects.help":
    "Um quadro ao vivo dos seus projetos, tarefas, computadores e do que roda onde, mantido por você e pelos seus bots.",
  "settings.row.beta.settleBotThreads": "Arrumar as conversas dos bots no T3 Code",
  "settings.row.beta.settleBotThreads.help":
    "Deixa a barra lateral do T3 Code só para as suas conversas. As conversas dos bots, os subagentes e as rotinas são arrumados quando ficam quietos; uma mensagem nova acorda a conversa como sempre.",
  "settings.row.beta.profiles": "Perfis de usuário",
  "settings.row.beta.profiles.help":
    "Perfis separados neste computador, cada um com seus bots, salas, configurações e cofre. Os perfis abrem só neste aparelho.",
};
