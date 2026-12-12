import type { Locale, T } from './types';

/**
 * Every string the simulation shows, in both locales: [en, pt-BR].
 * The app's UI is English in the design; the page translates it for the pt-BR landing.
 */
type Pair = readonly [string, string];

const connect = {
  'a11y.connect': ['Kinbot setup: Porcelana helps connect an AI account, a live simulation', 'Configuração do Kinbot: o Porcelana ajuda a conectar uma conta de IA, uma simulação ao vivo'],

  'cn.brand': ['Kinbot', 'Kinbot'],
  'cn.railTitle': ['Set up Kinbot', 'Configurar o Kinbot'],
  'cn.railSub': ['About five minutes. Every step can wait.', 'Cerca de cinco minutos. Todo passo pode esperar.'],
  'cn.step1': ['Connect to T3 Code', 'Conectar ao T3 Code'],
  'cn.step1sub': ['Connected · T3 Code 0.0.27', 'Conectado · T3 Code 0.0.27'],
  'cn.step2': ['Connect an AI account', 'Conectar uma conta de IA'],
  'cn.step3': ['Meet your first bot', 'Conhecer seu primeiro bot'],
  'cn.step4': ['Install the app', 'Instalar o app'],
  'cn.step5': ['Turn on notifications', 'Ligar as notificações'],
  'cn.step6': ["You're ready", 'Tudo pronto'],
  'cn.zero': ['None connected yet', 'Nenhuma conectada ainda'],
  'cn.n': ['{n} connected', '{n} conectadas'],
  'cn.n1': ['1 connected', '1 conectada'],
  'cn.skip': ['Skip setup for now', 'Pular a configuração por agora'],
  'cn.skipNote': ['Finish it later from Home or Settings.', 'Termine depois, pela Home ou pelas Configurações.'],
  'cn.stepOf': ['STEP 2 OF 6', 'PASSO 2 DE 6'],
  'cn.stepOf3': ['STEP 3 OF 6', 'PASSO 3 DE 6'],
  'cn.s3.lede': ['Give it a face and a name, tell it what you need. It starts right away.', 'Dê um rosto e um nome, diga do que precisa. Ele começa na hora.'],
  'cn.s3.hello': ['Hi! What should I help with?', 'Oi! Em que posso ajudar?'],
  'cn.s3.create': ['Create bot', 'Criar bot'],
  'cn.title': ['Connect an AI account', 'Conectar uma conta de IA'],
  'cn.lede': ['Your bots think with an AI account you already pay for, like Claude or ChatGPT. Connect at least one.', 'Seus bots pensam com uma conta de IA que você já paga, como Claude ou ChatGPT. Conecte pelo menos uma.'],
  'cn.help': ['No AI account yet? Claude Pro or ChatGPT Plus is the easiest start.', 'Ainda sem conta de IA? Claude Pro ou ChatGPT Plus é o jeito mais fácil de começar.'],
  'cn.back': ['Back', 'Voltar'],
  'cn.continue': ['Continue', 'Continuar'],
  'cn.connected': ['Connected', 'Conectada'],
  'cn.needsSignin': ['Needs sign-in', 'Precisa entrar'],
  'cn.checking': ['Checking…', 'Verificando…'],
  'cn.signingIn': ['Signing in…', 'Entrando…'],
  'cn.installing': ['Installing…', 'Instalando…'],
  'cn.signin': ['Sign in', 'Entrar'],
  'cn.install': ['Install', 'Instalar'],
  'cn.view': ['View', 'Ver'],
  'cn.connect': ['Connect {name}', 'Conectar {name}'],
  'cn.claude.sub': ['Looking for Claude on this computer…', 'Procurando o Claude neste computador…'],
  'cn.claude.email': ['maria.fernanda.albuquerque@empresa-exemplo.com.br', 'maria.fernanda.albuquerque@empresa-exemplo.com.br'],
  'cn.chatgpt.sub': ['Uses Codex · ChatGPT Plus or Pro', 'Usa o Codex · ChatGPT Plus ou Pro'],
  'cn.chatgpt.email': ['maria.f@empresa-exemplo.com.br', 'maria.f@empresa-exemplo.com.br'],
  'cn.gemini.sub': ['Uses Antigravity', 'Usa o Antigravity'],
  'cn.installing.n': ['Installing, {n}%', 'Instalando, {n}%'],
  'cn.gemini.installing': ['Uses Antigravity · Installing, {n}%', 'Usa o Antigravity · Instalando, {n}%'],
  'cn.gemini.email': ['maria.f@gmail.com', 'maria.f@gmail.com'],
  'cn.cursor.sub': ['Not installed on this computer', 'Não instalado neste computador'],
  'cn.cursor.email': ['maria.f@empresa-exemplo.com.br', 'maria.f@empresa-exemplo.com.br'],
  'cn.opencode.sub': ['Not installed on this computer', 'Não instalado neste computador'],
  'cn.opencode.email': ['Local models · no account', 'Modelos locais · sem conta'],
  'cn.b.hello': ["Hi! I'm Porcelana.", 'Oi! Eu sou o Porcelana.'],
  'cn.b.hello2': ["Let's connect an AI account.", 'Vamos conectar uma conta de IA.'],
  'cn.b.looking': ['Looking around…', 'Dando uma olhada…'],
  'cn.b.looking2': ['I check what is on this computer.', 'Vejo o que há neste computador.'],
  'cn.b.claude': ["Claude's in. Nice!", 'O Claude entrou. Boa!'],
  'cn.b.claude2': ['Add another, or keep going.', 'Adicione outra, ou siga em frente.'],
  'cn.b.signin': ['Sign in to ChatGPT in your browser.', 'Entre no ChatGPT pelo navegador.'],
  'cn.b.signin2': ["I'll wait right here.", 'Eu espero aqui.'],
  'cn.b.chatgpt': ['ChatGPT too. Two accounts!', 'ChatGPT também. Duas contas!'],
  'cn.b.chatgpt2': ['Your bots can use either one.', 'Seus bots podem usar qualquer uma.'],
  'cn.b.gemini': ['Three accounts. Strong crew.', 'Três contas. Turma forte.'],
  'cn.b.gemini2': ['That is plenty. Hit Continue.', 'Já dá de sobra. Aperte Continuar.'],
  'cn.b.more': ['Nice, one more in.', 'Boa, mais uma conectada.'],
  'cn.b.more2': ['Keep going, or hit Continue.', 'Siga em frente, ou aperte Continuar.'],
  'cn.b.busy': ['Working on it…', 'Cuidando disso…'],
  'cn.b.busy2': ['This takes a moment.', 'Leva um instante.'],
  'cn.b.continue': ['Next: meet your first bot.', 'A seguir: conhecer seu primeiro bot.'],
  'cn.b.continue2': ["That's step 3.", 'Esse é o passo 3.'],
  'cn.b.skip': ['No rush.', 'Sem pressa.'],
  'cn.b.skip2': ['Finish it later from Home.', 'Termine depois, pela Home.'],
  'cn.b.back': ['Back to accounts.', 'De volta às contas.'],
  'cn.b.back2': ['Add as many as you like.', 'Adicione quantas quiser.'],
} satisfies Record<string, Pair>;

const entries = connect;
export type CopyKey = keyof typeof entries;

export function makeT(locale: Locale): T {
  const idx = locale === 'pt-BR' ? 1 : 0;
  return (key, vars) => {
    const pair = (entries as Record<string, Pair>)[key];
    let out = pair ? pair[idx] : key;
    if (vars) {
      for (const [k, v] of Object.entries(vars)) out = out.split(`{${k}}`).join(String(v));
    }
    return out;
  };
}
