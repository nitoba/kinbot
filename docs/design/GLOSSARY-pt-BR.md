# Glossário pt-BR do Kinbot

Os termos do produto em português do Brasil, para o dono revisar (issue #68). A regra geral: nomes de recursos viram português natural, nomes de marca ficam como são, e o texto fala com a pessoa de "você", sem formalidade e sem tradução literal.

Os textos ficam em `shared/i18n/en/*.mts` (inglês, a fonte) e `shared/i18n/pt-BR/*.mts` (português). Trocar um termo aqui significa trocar nesses arquivos.

## Termos em que fiquei em dúvida

Escolhi o primeiro de cada linha. Diga se prefere outro e eu troco em todas as telas.

| Termo | Escolhi | Alternativas | Por que a dúvida |
| --- | --- | --- | --- |
| Bot | **bot** (o bot, os bots) | assistente, agente | "Bot" é curto e o produto já se chama assim. "Assistente" soa mais amigável para quem não é técnico, mas confunde com o "assistente de instalação". |
| Needs you | **Precisa de você** | Para você, Pendências, Aguardando você | É o nome da tela e aparece em barras e botões. "Precisa de você" mantém o tom do inglês. |
| Vault | **Cofre** | Senhas, Cofre de senhas | Guarda logins e chaves. "Cofre" é curto e claro; "Senhas" esconderia que também guarda chaves. |
| Bot map | **Mapa dos bots** | Mapa de bots | Só ajuste de preposição. |
| Routine | **Rotina** | Tarefa agendada, Automação | Rotina roda sozinha em horário marcado. "Automação" é mais comum nos concorrentes, mas "rotina" combina com "Rotinas" do T3 Code. |
| Connectors | **Conectores** | Integrações, Apps conectados | "Integrações" é a palavra mais usada no Brasil. Ficou "Conectores" por ser o nome do menu hoje. |
| Home | **Início** | Home, Página inicial | "Home" já é usado por muita gente, mas "Início" é o padrão dos apps em português. |
| Approve / Decline | **Aprovar / Recusar** | Permitir / Negar | O T3 Code manda "Deny"; o Kinbot mostra "Recusar". "Negar" soa duro. |
| Always allow / Never allow | **Sempre permitir / Nunca permitir** | | Sem dúvida, só registrando. |
| Full access | **Acesso total** | Acesso completo | |
| Provider / AI account | **provedor** (no sistema) e **conta de IA** (para a pessoa) | | Na tela de onboarding só aparece "conta de IA". "Provedor" fica nos detalhes técnicos. |
| Crew | **turma** | equipe, grupo | É a turma de rostinhos que acompanha o onboarding. Tom informal de propósito. |
| Skip | **Pular** | Ignorar, Agora não | "Agora não" é usado onde o passo é opcional ("Not now"). |
| Notifications | **Notificações** | Avisos | |
| Stuck | **Travado** | Preso, Parado | Para um bot que parou de avançar. |
| Run | **execução** (a execução falhou); o verbo é **executar**, nunca "rodar" | rodada, tentativa | Para uma vez que o bot (ou a rotina) trabalha. |
| Sign in | **Entrar** | Fazer login, Conectar | "Entrar" para contas; "Conectar" para conectar um serviço. |
| Model | **Modelo** | | |
| Skills | **Habilidades** | Skills, Competências, Capacidades | É o que o bot aprende a fazer (issue #210, aprovado pelo dono). "Skills" ficaria em inglês na tela; "competências" soa a currículo. Singular: **habilidade** (feminino: "adicionada", "instalada"). |
| Tools (MCP servers) | **Ferramentas** | Servidores MCP, Integrações | Programas que dão novas capacidades aos bots (issue #210). **MCP** só aparece quando a linha é aberta ("Comando MCP", "Endereço MCP"), para quem procura esse nome. Feminino: "pronta", "desligada". |
| Apps (Executor) | **Aplicativos** | Apps | As contas conectadas pelo Executor (Gmail, Agenda, GitHub). "Aplicativo" por inteiro nos títulos; "app" não aparece. |
| Skills store | **Loja** | Catálogo | A aba da loja de habilidades (skills.sh). |
| Helper (subagent) | **ajudante** | subagente, assistente | É quem um bot chama para uma parte do trabalho (o que o T3 Code chama de subagent). "Ajudante" é a palavra do código e de quem não é técnico; "subagente" some das telas. Cartão: "Atlas chamou 4 ajudantes"; recibo: "4 ajudantes trabalharam nisso"; botão: "Parar todos". |
| Helper bots | **Pedidos de novos bots** (en: New bot requests) | Bots ajudantes, Bots novos | O recurso em que um bot pede para criar outro bot permanente. Mudou de nome para não se confundir com o ajudante acima: o ajudante trabalha e some, o bot novo fica. |

## Nomes de marca (não traduzir)

Kinbot, T3 Code, Claude, Codex, ChatGPT, Gemini, Cursor, Grok, Executor, Tailscale, Cloudflare, Gmail, Slack, Chromium, Edge, Brave, Firefox, Chrome, iPhone, Android. Eu mantive também **bot** e **MCP** (termo técnico).

## Telas e recursos

| Inglês | Português |
| --- | --- |
| Helpers (team card) | Ajudantes (cartão da equipe) |
| Helper's panel | Painel do ajudante ("Ajudante de Atlas"; abas Trabalho, Resultado, Arquivos; "Abrir conversa", "Parar") |
| New bot requests | Pedidos de novos bots |
| Needs you | Precisa de você |
| Home | Início |
| Settings | Configurações |
| General | Geral |
| Vault | Cofre |
| Bot map | Mapa dos bots |
| Routines | Rotinas |
| Connectors | Conectores |
| Apps (Connectors) | Aplicativos |
| Tools (MCP servers) | Ferramentas |
| Skills | Habilidades |
| Store (skills) | Loja |
| Official / From the community | Oficial / Da comunidade |
| Runs programs | Executa programas |
| Offer (a bot offers to learn) | Proposta ("{bot} quer aprender algo"; botões: Aprender, Ver antes, Agora não) |
| Technical details | Detalhes técnicos |
| Who has it | Quem tem |
| Notifications | Notificações |
| Health | Saúde |
| Permissions | Permissões |
| Reserve model | Modelo reserva (o modelo em que o bot continua quando o plano acaba; masculino: "o reserva do Claude") |
| Go back now | Voltar agora |
| Only at the end | Só no fim |
| Models | Modelos |
| Set up Kinbot | Configurar o Kinbot |
| Set up again | Configurar de novo |
| New bot | Novo bot |
| Resolved today | Resolvido hoje |
| Work | Trabalho |
| Working / Done (colunas) | Trabalhando / Terminados (no celular: Espera / Trabalhando / Prontos) |
| This week | Esta semana |
| More options | Mais opções |
| Run now | Executar |
| Ask for something | Pedir algo |
| What's new | Novidades (a janela: "Novidades no Kinbot") |
| Got it | Entendi |
| Try it | Experimentar |
| Restart for 0.2.3 | Reiniciar para 0.2.3 |
| Earlier versions on GitHub | Versões anteriores no GitHub |

## Aprovações e pedidos

| Inglês | Português |
| --- | --- |
| Wants your approval | Quer a sua aprovação |
| Has a question | Tem uma pergunta |
| Run failed | A execução falhou |
| May be stuck | Pode estar travado |
| Run missed | Execução perdida |
| Approve and run | Aprovar e executar |
| Decline | Recusar |
| Run a command | Executar um comando |
| Change files | Alterar arquivos |
| Read files | Ler arquivos |
| Use a tool | Usar uma ferramenta |
| Use a connected app | Usar um aplicativo conectado |
| Blocked by your Never rule | Bloqueado pela sua regra Nunca |
| Allowed by your rule | Permitido pela sua regra |
| Waiting for you | Esperando por você |
| Expired | Expirou |
| Dismiss | Dispensar |
| Reply instead | Responder em vez disso |
| Retry / Try again | Tentar de novo |
| Subagent | ajudante (nunca "subagente") |
| Delegated thread | pedido de outro bot |
| Worktree | cópia do projeto |

## Onboarding

| Inglês | Português |
| --- | --- |
| Connect to T3 Code | Conectar ao T3 Code |
| Connect an AI account | Conectar uma conta de IA |
| Meet your first bot | Conheça seu primeiro bot |
| Connect your apps | Conectar seus aplicativos |
| Install the app | Instalar o aplicativo |
| Turn on notifications | Ativar as notificações |
| You're ready | Tudo pronto |
| Say hi to {name} | Dizer oi para {name} |
| Skip setup for now | Pular a configuração por agora |

## Conta (issue #240)

| Inglês | Português |
| --- | --- |
| Create your access (first step of the guide) | Criar seu acesso (nunca "conta": "conta de IA" é outra coisa) |
| Your account (Settings) | Sua conta |
| Sign in / Sign out | Entrar / Sair |
| Stay signed in on this device | Continuar conectado neste aparelho |
| Device (where you're signed in) | aparelho |
| Connected devices / End | Aparelhos conectados / Encerrar |
| Two-step verification | Verificação em duas etapas (curto: duas etapas) |
| Authenticator app | aplicativo autenticador |
| Backup codes | códigos de reserva |
| Trust this device for 30 days | Confiar neste aparelho por 30 dias |
| Setup link | link de primeiro acesso |
| Owner | Dono |

## Estilo

- **Você**, nunca "tu" nem "o senhor". Frases curtas, voz ativa, sem gíria pesada.
- Verbos no infinitivo nos botões ("Salvar com segurança", "Enviar resposta"); no imperativo só em instruções ao leitor ("Escolha", "Abra").
- **Gênero**: "o bot", "a conta de IA", "a rotina". Evito "(a)" e "@" para marcar gênero; quando a frase precisa, uso a forma neutra do contexto.
- **Números**: ponto no milhar e vírgula nos decimais (1.500,50). **Dinheiro**: `R$ 50,00` com espaço sem quebra (`Intl.NumberFormat`). **Datas**: "9 de dez. de 2026". **Hora**: 24 horas (15:30).
- **Plural**: sempre pelo ICU (`{count, plural, one {...} other {...}}`). Em português, 0 conta como singular, então "nenhum" usa `=0` quando faz diferença.
- **Reticências** ("Carregando…") sempre com o caractere único `…`.
- **Atalhos de teclado** (J, K, ↵, Esc) ficam como estão.

## Conectores e Habilidades (issue #210)

Conectores (aplicativos e ferramentas) e Habilidades (a loja, a página de uma habilidade e as folhas de adicionar e atualizar) estão em português. O editor de uma ferramenta, as abas de "Adicionar uma ferramenta", os logins e o diálogo de aplicativos também. As mensagens de erro que vêm prontas do servidor continuam em inglês. O nome de um bot entra sem artigo ("Adicionar a Atlas", "Habilidades de Atlas"), porque o gênero dele não é conhecido. O nome e a descrição de uma habilidade são do autor e aparecem como foram escritos.

## Cartões que o bot desenha (issue #204)

Quando o bot monta uma interface no chat (escolher entre planos, marcar um horário, ver um gráfico), o texto do cartão é do bot e fica como ele escreveu; as palavras em volta são do Kinbot e estão em português: **cartão**, **recibo** (o que sobra do cartão depois da resposta: "Plano B escolhido"), **Ver opções / Ocultar opções**, **Tentar de novo**, **Sua escolha não foi enviada**, **A conversa seguiu sem essa escolha**. "Desenhando uma interface" e "Não conseguiu desenhar a interface" falam do bot, no masculino ("ele errou o desenho"), e "tentando de novo" é o bot corrigindo. Horas como 10:45, nunca "10h45" nas palavras do Kinbot (o que o bot escreve não é mexido).

## Termos escolhidos ao traduzir o resto do app (issue #68)

Para o dono conferir. Escolhi o primeiro de cada linha.

| Inglês | Português | Observação |
| --- | --- | --- |
| Room router | Roteador das salas | Quem decide qual bot responde numa sala. |
| Machines / Computer | Computadores / Computador | "Máquina" soa técnico; "Computador" na seção do navegador e da área de trabalho dos bots. |
| Usage stats | Estatísticas de uso | |
| Remote access | Acesso remoto | |
| Library | Biblioteca | Os arquivos que o bot guardou. |
| Memory | Memória | "busca na memória" quando é a busca. |
| All chats filters: State / Period / Sort | Situação / Período / Ordem | "Estado" lembraria o estado de um programa. |
| Spending / cap | Gastos / limite | A tela é "Gastos"; o teto de um bot ou rotina é "limite" ("por mês", "por execução"). |
| Dictation / Listen | ditado / Ouvir | Falar para escrever; "Ouvir" lê a resposta em voz alta. |
| A memory (one line a bot knows) | lembrança | "Memória" é o todo; "lembrança", cada linha. |
| Only you / Common (memory) | Só você / Comum | O que só as conversas do dono ouvem, e o que qualquer pessoa que fala com o bot pode ouvir. |
| Make common / Keep only for me | Tornar comum / Deixar só para mim | Os botões que mudam uma lembrança de lado. |
| Profile | perfil | Um perfil separado neste computador. |
| Server refusals (gateway) | frases curtas, sem sigla | Uma recusa do gateway que não tem tradução vira "Algo deu errado. Tente de novo.", e o texto técnico em inglês fica à parte (campo `detail`). |

## Recibo com Desfazer (seção 53)

| Inglês | Português | Observação |
| --- | --- | --- |
| Receipt (what a bot did in apps) | recibo | "O que eu fiz nos seus apps"; numa sala, "O que Atlas fez nos apps". |
| Undo / Ask to undo / Can't be undone | Desfazer / Pedir para desfazer / Não dá para desfazer | Os três caminhos de uma ação. |
| Undone at 10:49 | Desfeito às 10:49 | Com outra pessoa: "Ana já desfez isto às 10:50". |
| Ran a program | Executou um programa | Nunca "rodou". |
| Everything Atlas did today | Tudo o que Atlas fez hoje | Só o que foi sem pedir. |

## Mensagens do gateway

O gateway responde em português quando o dono escolheu português (ou o navegador pediu): `server/error-words.mts` traduz as recusas conhecidas (`shared/i18n/*/server-errors.mts`) e troca as desconhecidas por uma frase simples. Para traduzir uma recusa nova, acrescente a frase em inglês e a tradução nos dois arquivos; a chave é `srv.err.<primeiras palavras>`.

## O que continua em inglês

- A saída da CLI (`kinbot ...`), os registros (logs), os textos que são para os bots e os modelos (instruções, pedidos), os nomes de API e de campos.
- O texto que o próprio bot escreve e as notas de versão (vêm do GitHub em inglês).
- Código sem uso (`AdoptProjectDialog`, `BotMap`, `MobileDialog`, `StarReminder`, `WatchdogNotice`, `Work`, versões antigas trocadas por telas do Kinbot): ninguém vê, ficaram como estavam.
- `Client ID` e `Client secret` nos campos OAuth, como as plataformas escrevem; a descrição em volta está em português.
