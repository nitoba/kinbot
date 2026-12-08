# DESIGN.md · Kinbot (fork do Threebot)

> **Um só arquivo de design.** O Pencil abre e edita apenas `/var/home/nitoba/Documents/repos/kinbot/docs/design/kinbot-redesign.pen`, no checkout principal; nenhum worktree abre a sua cópia. Uma mudança de desenho vira commit numa branch `design/*` desse checkout e entra na `main` por PR; os worktrees recebem o arquivo pela `main`, sem editar. Pedido do dono do produto (2026-12-07): cópias abertas em vários worktrees ficavam dessincronizadas.

> Se este arquivo e o código discordarem, o código vale até a pessoa decidir. Registre o conflito em Perguntas em aberto.

## Produto
Fork do ThreeBot 0.1.29 (swk-tools/threebot, commit `dcbb702`): app de assistentes pessoais auto-hospedado sobre o T3 Code. Cada bot é um projeto T3 com rosto (personagem), memória em Markdown, rotinas, cofre de logins, apps conectados e salas com outros bots. Uso no desktop (navegador ou app) e no celular (PWA).
Tarefa principal da tela mais usada: conversar com um bot e decidir o que ele pede (aprovações e perguntas) sem perder o fio.
Primeira entrega do fork: várias conversas normais por bot (threads no mesmo projeto T3), com criar, alternar, renomear, arquivar, reabrir e referenciar uma conversa em outra.

## Público e voz
Quem usa: o dono da máquina e das assinaturas de IA, usando os bots no dia a dia, para trabalho e vida pessoal. Pode ser uma pessoa leiga: a instalação e o primeiro uso não pedem terminal nem termos técnicos (o detalhe técnico fica escondido em "Details").
Interface em **inglês**, como o original, para facilitar trazer atualizações do projeto principal. Tom amigável e curto, com o bot como sujeito ("Atlas wants to run a command").
Formatos: datas e horas seguem o locale do navegador. Os exemplos usam en-US.

## Clima
Palavras: **Friendly, Alive, Crisp**.
- Friendly: os bots são personagens com personalidade.
- Alive: a tela mostra o que cada bot está fazendo agora.
- Crisp: precisão de Linear e Raycast na tipografia, no alinhamento e nos estados.

Nunca deve parecer: um painel SaaS genérico, um clone do ChatGPT, um app infantil ou de brinquedo, neon ou degradês roxo-azul, nem um terminal de desenvolvedor.

## Marca
- **Logo:** o "Porcelana" (`Guide · Logo · Porcelana` no `.pen`, referências em `docs/design/logo/`). Um personagem neutro com o material 3D dos bots: corpo squircle (claro no tema escuro, escuro no claro), olhos com reflexo, bochechas leves e uma antena com lâmpada de vidro. A lâmpada mostra o estado do gateway: verde conectado, verde com halo quando um bot trabalha, âmbar reconectando, vermelha com olhos fechados quando o gateway cai. Abaixo de 24 px some o volume (sem reflexo nem bochechas). Ícones do app e favicon em fundo `#0B0C0E`. No código: `KinbotMark` (`web/src/components/fork/KinbotMark.tsx`, cores em `fork-logo.css`); o estado sai de `lib/fork/markState.ts` (conexão com o T3 + algum chat de bot rodando) e o favicon da aba troca junto (`favicon-32-{estado}.png`; a foto de um bot aberto continua valendo).
- **Personagens:** as formas e cores vêm de `shared/avatar-config.json`. São 17 formas (ball, squircle, hex, drop, tablet…), 11 cores nomeadas (green `#00C972`, blue `#1084FE`, orange `#FF6700`, magenta `#FF309B`, violet `#9159FE`…) e estados de humor (idle, working, thinking, waiting, sleeping, happy, failed…). O personagem é a identidade do produto.
- **Cor de destaque:** a cor do bot ativo. O tema não tem uma cor de destaque fixa.
- **Paletas:** as 8 do original (`web/src/lib/themes.ts`) continuam valendo, com AMOLED como padrão. Os neutros seguem uma escala de 12 passos (padrão Radix).
- **Tipografia:** Geist no texto, Geist Mono para código e números, e Bricolage Grotesque nos nomes de bots e títulos. O original usa a fonte do sistema.
- **Ícones:** lucide, já usado no código.
- Fonte do sistema de design: `web/src/index.css` e `web/src/lib/themes.ts` (tokens CSS). A UI ainda não tem uma biblioteca de componentes formal (`components/ui.tsx` tem 8 exports).

## Referências
- **Agentes Chat.** Aproveitar: mensagens com autoria clara, cartão de aprovação ligado à mensagem, lateral em seções com contadores, cabeçalho rico na sala. Evitar: cara de Slack corporativo e muitas seções competindo na lateral.
- **OpenBot.** Aproveitar: lista de conversas com prévia, horário e não lidas, cor própria por agente, **+** de nova thread, filtro "Needs you". Evitar: mensageiro genérico parecido com o WhatsApp e excesso de abas.
- **LobeHub.** Aproveitar: histórico de conversas dentro de cada assistente, com busca. Evitar: visual de "marketplace de IA" com muitos cards.
- **TypingMind.** Aproveitar: botão de criar conversa ao lado do agrupamento, deixando claro onde ela nasce. Evitar: pastas aninhadas e muitas configurações por pasta.

## Restrições
- Desenhar em desktop com 1440 px e celular com 390 px. O layout móvel do código entra abaixo de 760 px.
- Escuro como tema principal, claro como variação nas telas-chave.
- WCAG AA de contraste e áreas de toque de 44 px no celular.
- Interface viva, nunca seca: todo elemento interativo tem micro-animação (hover, pressionar, foco, entrada e saída, troca de estado e de valor), componentes animados onde algo chega, muda ou some, e os personagens animam conforme o estado do trabalho (idle, thinking, working, waiting, happy, failed, sleeping). Durações curtas (120–200 ms em elementos, até 320 ms em painéis e folhas), abrir mais devagar que fechar, easing de saída, só `transform` e `opacity` quando possível, e tudo desligado ou reduzido com `prefers-reduced-motion`.
- Reaproveitar a estrutura existente: `App.tsx` (lateral, chat e detalhes), `Chat` com `threadId` e rascunhos por `[slug, threadId]`.

## Registro de decisões
- 2026-12-04 — Interface em inglês — facilita trazer atualizações do projeto principal.
- 2026-12-04 — Cor de destaque vem do bot ativo — reforça a identidade de cada bot e evita uma cor genérica para o app inteiro.
- 2026-12-04 — Manter as paletas do original com uma fonte própria — o app ganha identidade e continua compatível com os temas.
- 2026-12-04 — Dark-first com 1440 e 390 px — é onde o uso diário acontece. O tema claro entra nas telas-chave.
- 2026-12-04 — Fundações e regras de interação aprovadas (Guide · Foundations, Guide · Interaction rules) — base comum para todos os componentes.
- 2026-12-04 — Cor do bot como eixo de tema `bot` (atlas, dev, financas, saude, pesquisa) nos tokens `bot`, `bot-bg`, `bot-text`, `bot-ring` — uma tela troca de bot mudando só o tema, sem cor solta. Texto sobre a cor do bot usa `on-bot` (#0B0D10) para contraste AA.
- 2026-12-04 — Barra de bots no estilo Discord + painel do bot com conversas substitui a lateral atual — o rosto do bot vira a navegação.
- 2026-12-04 — Bricolage Grotesque confirmada como fonte de títulos — dá personalidade aos nomes dos bots sem perder a nitidez.
- 2026-12-04 — Salas entram na barra de bots como um grupo próprio abaixo dos bots, cada sala com os rostos dos bots membros empilhados; ao abrir, o painel mostra as discussões da sala — mantém um único lugar de navegação e mostra quem está em cada sala sem abrir.
- 2026-12-04 — Enviar usa `primary` neutro; a cor do bot fica para ações do bot (Nova conversa, respostas a perguntas) — evita duas ações coloridas competindo.
- 2026-12-04 — Aprovação fica dentro da mensagem do bot, nunca em modal; ↵ aprova e Esc recusa — a decisão fica junto do contexto que a justifica.
- 2026-12-04 — Mensagem enviada enquanto o bot trabalha ou sem conexão entra "na fila" com aviso visível — o usuário nunca perde o que escreveu.

- 2026-12-04 — Em salas, o bot mencionado responde no canal; uma discussão só abre quando o trabalho leva mais de uma mensagem — mantém o canal legível sem esconder respostas curtas.
- 2026-12-04 — Chamar com @ um bot de fora da sala o adiciona à sala (com Undo) — evita um passo extra de configuração.
- 2026-12-06 — Interface viva: micro-animações em todo elemento interativo, componentes animados e personagens que animam pelo estado do trabalho (substitui "animação só nos personagens e nos estados de execução") — pedido do dono do produto: o movimento mostra que o app responde e que cada bot está trabalhando.
- 2026-12-04 — Aprovações furam o modo silenciado e vão para Needs you — uma decisão pendente nunca fica escondida.

- 2026-12-04 — Precisa de você mostra só o que bloqueia um bot (aprovações, perguntas, falhas); não lidas ficam fora — o contador da mão sempre significa "algo parado esperando você".
- 2026-12-04 — Sem aprovação em lote — cada aprovação roda algo diferente.
- 2026-12-04 — Nível de acesso por bot: Ask first, Auto-review (padrão) e Full access; as regras "Always Ask" valem mesmo em Full access; Full access fica visível com selo no bot — evita pedir aprovação para tudo sem esconder que o bot age sozinho. O código hoje tem isso só global (`settings.autoReview`, `rules.alwaysAsk/allowWithoutAsking`).
- 2026-12-05 — O nível de acesso fica em estado do operador (`.botapp/access-levels.json`), não no `bot.json` — todo bot é instruído a editar o próprio `bot.json` e poderia subir o próprio acesso. As regras "Always Ask" são instruções que o bot segue; o T3 não as impõe, e a tela de Full access diz isso.
- 2026-12-04 — Sem conexão, aprovações não entram na fila — o estado pode ter mudado até a conexão voltar.

- 2026-12-04 — Conversas não mudam de bot — cada thread pertence ao projeto T3 do bot; para outro bot, cria-se uma conversa nova que referencia a anterior.
- 2026-12-04 — Excluir de vez só para conversas arquivadas, com confirmação que avisa que a thread some do T3 — arquivar continua sendo o padrão reversível.

- 2026-12-04 — Carregamento com shimmer em vez de spinner (tw-shimmer da assistant-ui): texto com brilho para trabalho ao vivo ("Reading nginx logs…", "Running…") e esqueleto com uma varredura sincronizada no grupo. Tokens `shimmer-base` e `shimmer-hl`; velocidade 200 px/s, largura 120 px, ângulo 15°, pausa 1000 ms; sem varredura com reduced motion — é o padrão atual em apps de IA e deixa o estado ao vivo legível sem um ícone girando. O selo "working" do personagem virou … (reticências).

- 2026-12-04 — Bot map como organograma em seções (líderes em cima, times embaixo), como o código já agrupa — continua legível com muitos bots.

- 2026-12-07 — Paleta "Kinbot" (grafite neutro do board `08 · Inset shell`, não preto puro) é a padrão: barra lateral e moldura `#0B0C0E`, container `#111113`, cards `#18191B` no escuro; `#F0F0F3`, `#FCFCFD` e `#FFFFFF` no claro. Instalações que ainda estavam no AMOLED antigo migram uma vez; AMOLED e as outras seguem em Settings › Appearance — o dono do produto viu o app preto e o design não, e isso fazia toda a comparação parecer errada.
- 2026-12-07 — A barra lateral expandida segue o board `08 · Inset shell · Home` medida em px (linhas de navegação 38, bots 50, salas 42, rodapé 52; largura inicial 264 em vez dos 280 do Threebot) — o dono do produto viu o espaçamento do app diferente do design e quer os dois muito próximos; o trilho e a lista do celular não mudam.
- 2026-12-04 — Barra lateral recolhível: 72 px recolhida, 264 px expandida (⌘B ou o botão da bola), largura animada em 240 ms ease-out (recolher em 180 ms), rótulos surgem da esquerda para a direita na segunda metade; os rostos nunca mudam de lugar; sem animação com reduced motion; escolha guardada por dispositivo (`sidebarCompact`) — dá mais detalhe dos bots sem perder a barra compacta.
- 2026-12-04 — Recolhida, o hover num bot abre um popover após 300 ms com o que ele precisa (com resposta inline), a atividade ao vivo e ações rápidas; itens de navegação e salas ganham tooltip — mostra a atividade sem expandir a barra.

- 2026-12-04 — Settings vira página inteira com navegação lateral (hoje é modal) — são 12 seções e algumas são longas (Vault, Machines).

- 2026-12-04 — New bot em 2 passos: 1) rosto e nome, 2) papel, modelo e instruções opcionais — montar o rosto é o momento mais divertido e merece espaço.

- 2026-12-04 — Settings salva automaticamente por campo, com "Saved" ao lado; ações caras (Full access, ligar Cloudflare, remover máquina, apagar do Vault) têm confirmação própria — menos passos e nenhuma mudança perdida.

- 2026-12-04 — Nome do produto: Kinbot, no repositório `nitoba/kinbot` (privado) — "kin" é família, combina com bots-personagem que vivem com você; nome livre no GitHub e no npm.
- 2026-12-04 — Bun gerencia todo o tooling (instalação, scripts, type check com `bun check`, formatação com `bun fmt`, CI, instalador e atualizador); oxlint é o linter. Lint e formatação só no código do fork. O servidor segue em Node até a entrega "servidor no Bun" — sincronizar com o Threebot sem reformatar os arquivos dele e manter a prova de permissões do gateway.
- 2026-12-04 — Telemetria desligada (sem coletor) e sincronização semanal com o Threebot por merge de tag — o fork não envia dados a terceiros e acompanha as correções do original.
- 2026-12-06 — Logo "Porcelana" (direção A, neutra, com lâmpada de status) — escolha do dono do produto depois de três rodadas: a bolinha com "K" era sem graça, e as referências (Agentes Chat, OpenBot, Grok Bot) mostraram que faltava uma assinatura, não mais peças. O material dos personagens dá essa assinatura sem copiar ninguém, e a lâmpada mostra o estado do gateway até na aba de 16 px.
- 2026-12-06 — Conteúdo em container arredondado no desktop (`08 · Inset shell · …`): a sidebar fica no fundo do app e cada página (Home, conversa com a lista de chats dentro, All chats, Routines…) vira um painel com raio 16, borda e sombra leve, 10 px de respiro em cima, à direita e embaixo. No celular continua de ponta a ponta — pedido do dono do produto, com as referências Prody e acai; separa navegação de conteúdo e dá acabamento sem mexer na sidebar.
- 2026-12-06 — App instalável e sempre atual (R4 de ROUND-APP): "Install app" na barra lateral só enquanto o navegador pode instalar (Firefox no Linux vê uma nota curta); atualização automática ligada só em instalações novas; quando uma versão nova assume, o app mostra "New version · Reload" em vez de recarregar sozinho — a pessoa escolhe o momento e nunca perde o que está fazendo.
- 2026-12-07 — O repositório `nitoba/kinbot` ficou público, para que pessoas novas instalem o Kinbot pelas GitHub Releases (o `install.sh` baixa de lá); o passo a passo para quem não usa terminal está em `docs/install.md` (R7 de ROUND-APP).
- 2026-12-07 — Sincronia com o Threebot 0.1.35–0.1.36: rotina silenciosa (`(pass)`) não é novidade (sem ponto de não lido, sem push), o aviso de tarefa travada vive na conversa e nos cartões do Work mas não entra em "Precisa de você", e as rotinas de um bot viajam no ZIP pausadas — uma tarefa vinda de um arquivo é um prompt que ninguém aqui escreveu e só roda depois que a pessoa lê.

- 2026-12-07 — Onboarding (R6 de ROUND-APP) como página própria (`09 · Onboarding · …`): sem a barra lateral, os passos à esquerda e um passo por vez no painel, com "Skip setup for now" sempre à mão e retomada pelo cartão "Finish setting up" na Home e por Settings › General › Set up again — escolha do dono do produto entre três direções (página própria, checklist na Home, conversa guiada): é o que uma pessoa leiga segue melhor.
- 2026-12-07 — No onboarding, o Porcelana vira anfitrião e fala com a pessoa, e a turma de bots assiste e reage a cada interação (`09 · Onboarding · Crew reactions`): pisca no clique, comemora o que conecta, murcha no Skip, se assusta no erro, cochila sem uso. O Porcelana ganha humores próprios no `KinbotMark` (curioso, feliz, comemorando, triste, surpreso, "oops" com a lâmpada âmbar, pensando, piscando, dormindo); os bots usam os humores que o avatar-config já tem. As imagens do desenho são renders reais (`docs/design/onboarding/faces/`) — pedido do dono do produto: a primeira experiência tem de fisgar com apelo visual, não só com UI.
- 2026-12-07 — Conversa e salas seguem os boards `01 · Conversation` e `03 · Room` (frente 2 da auditoria #92): coluna única de 720 px (mensagens, aprovação e composer); a resposta do bot e as mensagens de sala são texto de 14 px sob o cabeçalho, sem balão; `@Nome` em sala é texto, sem rosto; o rosto do bot mantém a cara enquanto trabalha; "Decline" no lugar de "Deny"; ↵ aprova quando há uma única aprovação esperando; o menu de @ da sala não tem a linha "all" (digitar `@all` continua chamando todos) — o dono do produto viu o app diferente do design e quer os dois muito próximos.
- 2026-12-07 — Um sistema de modais (frente 1 da auditoria de design): rodapé único `ModalFooter` (linha fina em cima, ações à direita, nota à esquerda), botões de 36 px com raio 8 em todo lugar (o `Pill` de 32 px redondo acabou), título em Bricolage, o diálogo abre no primeiro campo de texto ou no próprio painel (nunca num × ou "Got it", que desenhava um anel de foco) e um modal que desenha o próprio cabeçalho usa `bare` em vez de ganhar um segundo título e um segundo × no celular — as boards `07 · Modal · …` desenham assim e a diferença aparecia em todas as telas.
- 2026-12-07 — Falha em Precisa de você sai da lista com Dismiss (só para ela; aprovação e pergunta saem sendo respondidas): o Dismiss fica no gateway (`needs-dismissed.json`), não no navegador, e lembra a hora da execução que falhou: o que se dispensa no celular some no desktop, a mesma conversa falhando de novo volta, e as entradas com mais de 30 dias são podadas; a falha continua na conversa e na coluna Done do Work — sem isso a lista nunca esvaziava.
- 2026-12-07 — "Share anonymous usage stats?" não abre sobre a primeira experiência: só depois que o guia de início terminou de vez (nem em andamento, nem pausado com "Skip setup for now") e nunca na sessão que o viu; instalações sem guia perguntam como antes, e Settings › Usage stats tem o mesmo interruptor (desligado) a qualquer hora — pedir no meio de "o que é isto?" é a pergunta menos bem-vinda possível.

- 2026-12-07 — Conectores (#82) ganham página própria, Settings › Connectors (`11 · Connectors · …`), em duas partes: Apps (via Executor) e MCP servers. Sai a linha escondida em Settings › Computer. O Executor é configurado na tela, sem `.env`: primeiro o Cloud, com link direto para criar o token (o executor.sh não oferece login OAuth para apps de terceiros) e um campo para colar, depois "Test & save"; o self-hosted pede URL e token. Um MCP entra de quatro jeitos, sem digitar comando: importar do Claude Desktop, Claude Code, Cursor ou Codex; escolher na galeria de populares; colar o JSON `mcpServers` de um README; ou à mão. Cada conector mostra para quais bots vale, e o aviso de compatibilidade só aparece na exceção (por exemplo, "Not in Antigravity"). O onboarding ganha o passo opcional "Connect your apps" depois do primeiro bot. No celular, a lista fica em dois cartões com "Add a connector" fixo embaixo. Pedido do dono do produto: conectar apps e ferramentas tinha atrito demais para uma pessoa leiga.

- 2026-12-07 — Na tela Work, uma rotina que falhou fica na coluna **Needs you**, não em Done: ela não terminou o trabalho e precisa de uma decisão. Ganha um estado próprio vermelho (borda e ícone de falha, tom `danger`), distinto do âmbar de aprovações e perguntas, vem primeiro na coluna e traz "Try again" e "Open" no cartão. Decisão do dono do produto depois da auditoria de design (o board mostrava em Done com borda vermelha; o app, em Needs you com âmbar).

- 2026-12-07 — Landing page (página "Landing" no `.pen`: `Landing · Desktop · Default`, `Landing · Phone · Default`, `Landing · Motion storyboard`, `Landing · State sheet`, `Landing · Asset spec and copy`, `Landing · References`): herói "Crew stage" (a turma num palco, cada bot com um estado real, olhos que seguem o cursor, cutucar um bot) com o comando de instalação e Copy na primeira tela; a seção "What Kinbot does" é "um dia com a turma" (08:00 → 23:00), fixada e conduzida pela rolagem, com a aprovação jogável às 11:20; depois a turma com o seletor de humor, o app real, open source e privacidade, instalação em 3 passos, FAQ e rodapé com a turma dormindo. No celular, o CTA vira "Copy link for my computer". Escolha do dono do produto entre três direções (A palco da turma, B app jogável, C Porcelana conversando): A com o dia de C. As referências (agentes.chat, OpenBot, Grok Bot, Poke, Raycast) mostram personagens como enfeite; no Kinbot o personagem mostra o trabalho.
- 2026-12-07 — Push só do que precisa de você (#61), com a regra "na dúvida, avisa": enquanto um computador está em uso (aba visível, em foco e com toque nos últimos 2 min, dito por batimento a cada 12 s), o celular fica em silêncio, mas nada que foi segurado se perde — um resultado só é dispensado se o computador ativo o recebeu ou o mostra na tela; o resto fica guardado (em disco, sobrevive a um reinício) e sai quando nenhum computador estiver ativo ou após 10 min, e só um "respondido" o cancela. Numa sala, a conversa entre bots (ondas de menções cruzadas) não acende o ponto de não lido nem manda push, a menos que fale com você (`@user`, `@you`, seu nome ou primeiro nome) — e a última palavra de um turno é sempre a resposta da sala, inclusive a de uma discussão aberta por um bot, que leva a mensagem da própria pessoa. Sem tela nova: a chave da rotina vira "Notify me with the result" (o desenho já previa "pular execuções sem nada a fazer", que o `(pass)` da 0.1.36 sustenta) e o teste de push em Settings › Notifications diz o motivo da falha, com palavras e o que fazer.

- 2026-12-07 — Conectores, parte 1 (Settings › Connectors): o token do Executor vive na pasta das chaves e a tela só mostra "••••" e os quatro últimos caracteres; "Test & save" pergunta ao Executor antes de guardar e explica em palavras simples cada falha (token errado, vencido, organização errada, sem resposta). A linha de cada servidor MCP vem do que o app já sabe (chave que falta, login pedido, desligado) e nunca sobe o servidor só para mostrar a tela; os apps seguem a ordem do Executor; no celular o botão fixo "Add a connector" abre as duas opções (conectar um app, adicionar um servidor MCP). A importação, a galeria, o JSON colado, a escolha por bot e o passo do onboarding ficam para a parte 2 — decisão de implementação dentro do desenho aprovado em #82.
- 2026-12-07 — Saúde (#69 e #70) é uma página própria, com uma linha por verificação (estado, uma frase simples e uma ação), feita só com as peças que já existem (cartão do Settings, Pill, modal) — o Settings será refeito e a página não depende dele; sem quadro no `.pen` ainda. O logo avisa quando algo não está bem ("8 need a look" sob o nome, um ponto no logo recolhido) e leva à página; tamanho de dados e memória acima do limite entram no Needs you com a ação da própria linha. O T3 é dono do banco dele: o Kinbot só mede o tamanho dos arquivos, nunca os abre nem mexe neles, e a linha do T3 traz um guia; do que é do próprio Kinbot só apaga o registro de atividade antigo, depois de uma cópia inteira.

- 2026-12-08 — Conectores, parte 2: importar copia as chaves só quando a pessoa liga "Copy the key" naquele servidor (o resto entra sem a chave e diz o que falta), e nada secreto aparece numa lista; para o Executor a escolha de bots vale para o Executor inteiro, não por app, porque um token pessoal não usa as conexões com escopo do Executor; o aviso de compatibilidade só aparece como "Not in Codex: command not found". O passo "Connect your apps" fica depois do primeiro bot e nunca é obrigatório — decisões de implementação dentro do desenho aprovado em #82.
- 2026-12-09 — Conectores, parte 2, rodada de segurança: o que vai rodar no computador aparece inteiro antes de importar (comando completo, variáveis, as que mudam como o programa sobe em destaque); no passo do onboarding nada vem marcado; uma chave dentro do comando ou do endereço não é copiada, em vez de virar segredo, porque o T3 só guarda segredo em variável; a lista por bot do Executor, quando o arquivo é recusado, não dá Executor a ninguém.

## Perguntas em aberto
- Renders dos personagens em 640 px para cada humor e forma da landing (lista em `Landing · Asset spec and copy`); os de `onboarding/faces/` têm 160 px.
- Contagem de estrelas do GitHub na landing: o número nos desenhos é exemplo.
- O fork vai ter uma biblioteca de componentes no código (por exemplo, Radix ou shadcn) ou manter os componentes próprios?
