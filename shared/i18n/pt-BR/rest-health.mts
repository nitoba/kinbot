// Português do Brasil. O glossário (docs/design/GLOSSARY-pt-BR.md) vale mais que qualquer outro texto.
import type { EN_REST_HEALTH } from "../en/rest-health.mts";

export const PT_REST_HEALTH: Record<keyof typeof EN_REST_HEALTH, string> = {
  "hl.srcService": "O serviço em segundo plano",
  "hl.srcAddress": "O endereço",
  "hl.srcAway": "Longe deste computador",
  "hl.srcFolders": "As pastas do Kinbot",
  "hl.byHandYes": "Aberto à mão: sim",
  "hl.byHandNo": "Aberto à mão: não",
  "hl.showMe": "Mostrar como",
  "hl.openTerminal": "Abra um terminal.",
  "hl.run": "Execute: {command}",
  "hl.type": "Digite: {command}",
  "hl.openRun": "Abra um terminal e execute: {command}",
  "hl.runWindow": "O {product} está aberto em uma janela. Ele para quando você a fecha, e os seus bots param junto.",
  "hl.startsItself": "Depois disso, o {product} abre sozinho sempre que você entra.",
  "hl.byHandCopy": "O serviço do {product} em segundo plano está instalado, mas esta cópia foi aberta à mão.",
  "hl.closeCopy": "Feche esta cópia.",
  "hl.stopsOnSignOut": "O {product} é executado em segundo plano, mas para quando você sai deste computador.",
  "hl.keepWorking": "Assim os seus bots continuam trabalhando depois que você sair.",
  "hl.runsAndStarts": "O {product} é executado em segundo plano e abre sozinho.",
  "hl.openT3App": "Abra o aplicativo do T3 Code",
  "hl.t3Unreachable":
    "O {product} não consegue falar com o motor dele, então os seus bots não conseguem trabalhar agora.",
  "hl.fewSeconds": "Espere alguns segundos e confira de novo.",
  "hl.updateT3": "Atualize o T3 Code pelo aplicativo dele ou pelo instalador.",
  "hl.thenCheck": "Depois, confira de novo.",
  "hl.t3Version": "O motor do Kinbot {version} está conectado.",
  "hl.t3Connected": "O motor do Kinbot está conectado.",
  "hl.t3TooOld":
    "A versão {release} precisa do T3 Code {min} ou mais novo, e este é o {t3}. Atualize o T3 Code primeiro.",
  "hl.t3TooNew":
    "A versão {release} foi feita para um T3 Code anterior ao {before}, e este é o {t3}. O Kinbot espera uma versão que o aceite.",
  "hl.pvLocked":
    "O comando de {name} está em {folder}, mas o serviço do {product} em segundo plano não enxerga essa pasta.",
  "hl.pvLockedDetail":
    "{file}\nOs bots podem mudar essa pasta, então o {product} não executa nada dela enquanto os bots estão isolados. Instale o {command} em uma pasta do sistema.",
  "hl.pvElsewhere":
    "O comando de {name} ({command}) está em {folder}, mas o serviço do {product} em segundo plano não enxerga essa pasta.",
  "hl.pvElsewhereDetail": "{file}\nO serviço procura em: {path}",
  "hl.pvWinOpen": "Abra um terminal onde `{command}` funciona.",
  "hl.pvWinThen": "O {product} passa então a abrir com as pastas desse terminal.",
  "hl.addFolder": "Adicionar a pasta",
  "hl.addFolderConfirm":
    "O {product} vai colocar {folder} no fim do PATH do serviço em segundo plano e reiniciar por alguns segundos. Se não der certo, o serviço volta como estava. Os seus bots não perdem o trabalho.",
  "hl.pvMissing": "O {name} não está instalado neste computador, então os bots não podem usá-lo.",
  "hl.pvInstallSteps": "Instale o {name} como a página dele ensina e confira de novo.",
  "hl.install": "Instalar",
  "hl.pvNotSignedIn": "O {name} está instalado, mas você ainda não entrou nele, então os bots não podem usá-lo.",
  "hl.signIn": "Entrar",
  "hl.pvOff": "O {name} avisa que algo não está certo.",
  "hl.t3Says": "O motor do Kinbot diz: {status}",
  "hl.openProviders": "Abrir provedores",
  "hl.pvReadyAs": "O {name} está pronto, com a conta {who}.",
  "hl.pvReady": "O {name} está pronto.",
  "hl.version": "Versão {version}",
  "hl.providersOff": "Todos os provedores de IA estão desligados, então os bots não têm onde trabalhar.",
  "hl.providersNone": "Nenhum provedor de IA foi encontrado, então os bots não têm onde trabalhar.",
  "hl.pushNone":
    "Nenhum celular ou computador recebe notificações ainda, então você só ouve os seus bots dentro do aplicativo.",
  "hl.setUp": "Configurar",
  "hl.pushDevices":
    "{count, plural, one {Um aparelho recebe as notificações dos seus bots.} other {# aparelhos recebem as notificações dos seus bots.}}",
  "hl.pushBroken":
    "As notificações não conseguem começar, então um bot que precisa de você não consegue chamar a sua atenção.",
  "hl.openNotifications": "Abrir notificações",
  "hl.openAccess": "Abrir o acesso remoto",
  "hl.tunnelBroken":
    "O link da Cloudflare está ligado, mas não está funcionando, então o seu celular não alcança o Kinbot por ele.",
  "hl.tailscaleOff": "O Tailscale está ligado, mas o Kinbot não está sendo compartilhado na sua tailnet agora.",
  "hl.remoteCloudflare": "Você pode abrir o {product} no celular por um link da Cloudflare.",
  "hl.remoteTailscale": "Você pode abrir o {product} no celular pelo Tailscale.",
  "hl.onlyHere": "Só este computador abre o {product}.",
  "hl.addrPlain": "O {product} abre em {fallback}. Ele pode ter um nome em vez de um número: https://kinbot.localhost.",
  "hl.howToSetUp": "Como configurar",
  "hl.addrPassword":
    "A senha do seu computador é pedida uma vez, para adicionar um certificado e abrir um programa pequeno que faz o nome funcionar.",
  "hl.addrSafe": "Se algo der errado, o {product} continua abrindo em {fallback}.",
  "hl.addrReady": "O {product} abre em {url}. O endereço antigo, {fallback}, também funciona.",
  "hl.causeProxy": "o programa que faz os nomes funcionarem não está em execução",
  "hl.causeCert": "este computador não confia no certificado dele",
  "hl.causeElsewhere": "o nome agora vai para outro programa",
  "hl.causeMissing": "o nome não está registrado para o {product}",
  "hl.causeUnknown": "não deu para verificar",
  "hl.addrBroken": "O endereço {url} não está funcionando: {cause}. O {product} ainda abre em {fallback}.",
  "hl.howToFix": "Como resolver",
  "hl.setupAgain": "Para configurar o nome de novo: {command}",
  "hl.late": "{title} não respondeu a tempo. Confira de novo daqui a pouco.",
  "hl.couldnt": "Não deu para verificar {title} agora.",
  "hl.deadline": "{label} não respondeu em {seconds} segundos",
  "hl.allFine": "Tudo certo",
  "hl.problems": "{count, plural, one {# problema} other {# problemas}}",
  "hl.g.kinbot": "Kinbot e o motor",
  "hl.g.reach": "Notificações e acesso",
  "hl.g.data": "Espaço e memória",
  "hl.localhostTaken":
    "Outro programa está usando a porta {port} de {other}. Por isso, um endereço terminado em “localhost” pode abrir esse programa no lugar do {product}, com o seu acesso. Feche esse programa: o {product} pega a porta em até meio minuto. Até lá, abra o {product} em {address}.",
  "hl.localhostTakenProfile":
    "Outro programa está usando a porta {port} de {other}. Por isso, um endereço terminado em “localhost” pode abrir esse programa no lugar do perfil {profile}, com o seu acesso. Feche esse programa: o {product} pega a porta em até meio minuto. Até lá, não abra esse perfil.",
  "hl.localhostClose":
    "Feche o programa listado ali que não seja o {product}, ou peça ao bot que o abriu para pará-lo.",
  "hl.localhostWait": "Espere meio minuto e verifique de novo.",
};
