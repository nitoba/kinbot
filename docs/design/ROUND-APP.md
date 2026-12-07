# Kinbot redondo · instalação, onboarding, PWA e notificações (Linux)

> Plano de 2026-12-06. Escopo decidido pelo dono do produto: **Linux primeiro**, **PWA instalado + serviço em segundo plano (sem bandeja)**, **usuário final não técnico** (depois do primeiro comando, nada de terminal). macOS e Windows ficam para uma segunda fase.

## O que muda

Hoje quem instala o Kinbot precisa já ter Bun e T3 Code, rodar `kinbot up` à mão, entrar em cada provedor por conta própria (o Kinbot esconde provedor sem login) e descobrir sozinho como instalar o app e ligar notificações. Depois deste plano:

1. **Um comando instala tudo.** `curl -fsSL …/install.sh | sh` instala o Bun e o T3 Code se faltarem, sobe o T3 como serviço (ou reaproveita o T3 desktop que já estiver rodando), instala e liga o Kinbot e abre o navegador no onboarding.
2. **Onboarding guiado no app.** Uma sequência de passos: T3 conectado, escolher provedores, instalar o que falta, entrar em cada um (link de autorização, código do dispositivo ou colar código), criar o primeiro bot, instalar o app (PWA) e ligar notificações.
3. **Provedores sem login aparecem** com o botão "Entrar", em Configurações › Modelos e no seletor de modelo, em vez de sumirem.
4. **App instalado de verdade.** Botão "Instalar app" (Chromium/Edge/Brave no Linux), atualização automática ligada por padrão e aviso "Nova versão · Recarregar".
5. **Notificações do sistema** quando um bot precisa de você, termina um trabalho ou uma rotina falha, mesmo com o app fechado (enquanto o navegador estiver aberto, limite do Web Push).

## O que já sabemos (provado em 2026-12-06 nesta máquina)

- **O T3 diz quem está logado.** `server.getConfig` devolve, por provedor, `status`, `enabled` e `auth.status` (`authenticated`/`unknown`, com e-mail e plano). Medido com o token do Kinbot: codex, claudeAgent, opencode, antigravity, kiro e pi autenticados; cursor desligado.
- **O login pelo T3 cobre poucos provedores.** `provider.auth.*` (start/subscribe/respond/complete, com interações `browser`, `deviceCode`, `terminal`, `credentials`) responde para cursor, antigravity e ACP; para **claudeAgent e codex responde "This provider does not support sign-in in T3 Code."** `provider.install.*` instala antigravity e codex ("managed setup"); Claude não.
- **Claude Code e Codex fazem login sem terminal.** Com `HOME` isolado e stdin fechado:
  - `claude auth login` imprime `https://claude.ai/oauth/authorize?…` e espera "Paste code here if prompted";
  - `codex login` sobe um callback em `localhost:1455` e imprime o link (há `--device-auth` para máquina remota).
- **O token do Kinbot já chama essas RPCs** (sem erro de escopo). `t3 auth session issue` aceita `--scope providers:manage` se for preciso.
- **O T3 tem instalador sem interface:** `curl -fsSL https://t3.codes/install.sh | sh` (só sh/tar/curl; canais stable/nightly; `T3CODE_HOME`, `T3CODE_INSTALL_BIN_DIR`) e `t3 service install` para rodar como serviço.
- **O app já tem:** manifesto PWA, service worker com precache e `skipWaiting`, Web Push com VAPID (`server/push.mts`, `/api/push/*`), "What's new" e checagem de atualização no serviço (`server/release.mts`, `auto-update.mts`, desligada por padrão).

Ainda não provado: Web Push com o app fechado no Chromium do Linux; o comportamento de `claude auth login` quando o callback não chega e pede o código colado; o instalador em um Linux limpo.

## PRs e ordem

| PR | O que entrega | Depende de | Arquivos que pode tocar |
|---|---|---|---|
| **R1** | Instalador que instala tudo + `kinbot uninstall` | — | `install.sh`, `server/cli.mts`, `server/service.mts`, `server/fork-installers.test.mts`, `README.md`, `docs/self-hosting.md` |
| **R2** | API de provedores no gateway (estado, instalar, entrar) | — | `server/fork-providers*.mts` (novo), `server/gateway.mts` (rota, `// fork:`), testes em `server/` |
| **R3** | Provedores sem login visíveis + "Entrar" nas Configurações e no seletor | R2 | `web/src/lib/fork/providers*.ts` (novo), `web/src/store/authSlice.ts`, `web/src/store/botsSlice.ts`, `web/src/components/fork/SettingsBots.tsx`, `ModelSheet.tsx`, testes `web/tests/` |
| **R4** | PWA: botão Instalar, atualização automática ligada, aviso de nova versão | — | `web/src/lib/fork/install*.ts` (novo), `web/src/main.tsx`, `web/src/sw.ts` (`// fork:`), `server/auto-update.mts`, componentes fork, testes |
| **R5** | Notificações do sistema confiáveis (pedido, teste, eventos) | — | `web/src/lib/push.ts`, `web/src/lib/notification.ts`, `server/push.mts`, `server/fork-*` (eventos), componentes fork, testes |
| **R6** | Onboarding guiado (desenho no Pencil primeiro) | R2, R3, R4, R5 | `web/src/components/fork/Onboarding*.tsx` (novo), `web/src/App.tsx` (`// fork:`), `web/src/lib/fork/onboarding.ts` (novo), `docs/design/kinbot-redesign.pen`, testes |
| **R7** | Documentação para o usuário final | R1, R6 | `README.md`, `docs/install.md` (novo), `docs/self-hosting.md` |

Grafo: **R1, R2, R4 e R5 saem de `main` em paralelo.** R3 espera R2. R6 espera R2, R3, R4 e R5. R7 fecha. **Passam pela revisão do dono antes do merge** (mudam interação): R3, R4, R5 e R6.

---

## R1 · Instalador que instala tudo

- [ ] Depende de: nada.
- [ ] Arquivos: `install.sh`, `server/cli.mts`, `server/service.mts`, `server/fork-installers.test.mts`, `README.md`, `docs/self-hosting.md`.
- [ ] A mudança:
  - Sem Bun ≥ 1.4.4 → instala pelo script oficial do Bun em `~/.bun` (sem sudo) e usa esse caminho fixo no launcher.
  - Sem `t3` → instala pelo `https://t3.codes/install.sh` (canal stable).
  - T3 respondendo em `127.0.0.1:3773` (o desktop, como nesta máquina) → reaproveita. Senão → `t3 service install` e espera o `/.well-known/t3/environment`.
  - No fim roda `kinbot up` sozinho (token com `--scope providers:manage` se o padrão não bastar), `loginctl enable-linger` quando permitido, e abre `http://127.0.0.1:3780/?welcome=1` com `xdg-open`.
  - Rodar de novo não refaz o que já está certo (idempotente). Cada passo imprime uma linha curta em português simples.
  - `kinbot uninstall`: para e remove o serviço e os launchers, mantém os dados em `~/.threebot` (pergunta antes de apagar dados, com `--purge`).
  - Corrige no README os links de release que ainda apontam para `swk-tools/threebot`.
- [ ] O que se vê: num Linux sem nada, um comando e o navegador abre no Kinbot, com o T3 rodando como serviço.
- [ ] Verificação:
  - [ ] **Unit:** `server/fork-installers.test.mts` cobre: Bun ausente → chama o instalador do Bun; `t3` ausente → chama o do T3; T3 já respondendo → não instala serviço; segunda execução não refaz nada.
  - [ ] **Live:** container Fedora com systemd (`podman run --systemd=always`), usuário comum, sem Bun e sem T3. Passa se: um `install.sh` com o espelho local (`THREEBOT_RELEASE_BASE_URL=file://…`) termina com código 0; `systemctl --user is-active threebot.service` e o serviço do T3 respondem `active`; `curl 127.0.0.1:3780/api/health` diz `ok`; rodar de novo termina em menos de 10 s sem baixar nada.
  - [ ] **Live (máquina real):** rodar o instalador na sua máquina não toca no T3 desktop que já roda e só atualiza o Kinbot (mesmo caminho do upgrade de hoje).
  - [ ] **Perf:** tempo total no container. Linha de base: a instalação manual de hoje (medir antes). Falha se passar de 3 min numa conexão comum, sem contar o download do T3.

## R2 · API de provedores no gateway

- [x] Depende de: nada.
- [x] Arquivos: `server/fork-providers.mts` (novo), `server/fork-providers.test.mts`, `server/gateway.mts` (rotas, `// fork:`).
- [x] A mudança: um modelo único de provedor para o app, montado a partir do T3:
  `{ id, name, installed, enabled, signedIn, account, canInstall, signIn: "t3" | "cli" | "none" }`.
  - Estado: `server.getConfig` + `provider.install.subscribe` + `provider.auth.subscribe`.
  - Instalar: `provider.install.start` quando o T3 sabe (codex, antigravity); Claude Code pelo instalador oficial dele, rodado pelo gateway.
  - Entrar: `provider.auth.*` quando o T3 sabe (cursor, antigravity, ACP); `claude auth login` e `codex login` rodados pelo gateway quando não sabe, lendo o link da saída e aceitando o código colado no stdin. No fim chama `server.refreshProviders`.
  - Rotas: `GET /api/providers`, `POST /api/providers/:id/install`, `POST /api/providers/:id/sign-in`, `POST /api/providers/:id/sign-in/code`, `DELETE /api/providers/:id/sign-in`, e progresso por SSE em `/api/providers/events`.
  - Um processo de login por provedor por vez; um login pendente expira em 10 min e é encerrado.
  - Os programas (`claude`, `codex`, `bash`, `curl`) são achados por `findBinary` (`server/fork-binaries.mts`): com os bots isolados, só uma cópia que nenhum bot muda (`~/.local/bin` e `~/.bun/bin` entram na busca, mas um `claude` plantado ali é ignorado); sem nenhuma, `409 not-installed`. O `PATH` do filho, isolado, só tem pastas assim.
  - Pedido que não vem desta máquina (peer fora do loopback, cabeçalho de proxy, `Host` que não é do loopback, ou o listener do Tailscale): o login do Codex usa `--device-auth` (o callback do `codex login` é o `localhost:1455` do servidor, que o celular não alcança, e o processo seguraria a porta por 10 min). Um código colado e recusado (o CLI pede de novo) devolve a tarefa a `waiting`, com o mesmo link e a mensagem de que o código não foi aceito.
  - Os grupos de processo dos logins/instalações ficam em `<THREEBOT_HOME>/provider-flows.json`; um gateway que morreu sem encerrá-los (SIGKILL, queda) tem o resto morto na subida seguinte (só onde o `/proc` confirma que o pid ainda é o líder daquele programa).
- [x] O que se vê: nada na tela ainda; `curl /api/providers` lista os provedores com quem está logado.
- [x] Verificação:
  - [x] **Unit:** fixture de T3 com provedores logado, não logado e desligado; CLI falso que imprime um link e espera o código; expiração; dois cliques em "Entrar" não abrem dois processos.
  - [x] **Live:** nesta máquina, `GET /api/providers` mostra codex, claudeAgent, opencode, antigravity, kiro e pi como logados e cursor como desligado (o mesmo que `server.getConfig` mostrou). `POST …/claudeAgent/sign-in` com `HOME` isolado devolve um link `https://claude.ai/oauth/authorize?…`, e o cancelamento mata o processo (sem processo `claude auth login` sobrando).
  - [x] **Perf:** `GET /api/providers` em menos de 300 ms com o T3 local (linha de base: `server.getConfig` direto, medir antes).

## R3 · Provedores sem login visíveis

- [x] Depende de: R2.
- [x] Arquivos: `web/src/lib/fork/providers.ts` (novo), `web/src/store/authSlice.ts`, `web/src/store/botsSlice.ts` (`// fork:`), `web/src/components/fork/SettingsBots.tsx`, `web/src/components/fork/ModelSheet.tsx`, testes.
- [x] A mudança: Configurações › Modelos lista todos os provedores, com estado ("Conectado · e-mail", "Precisa entrar", "Não instalado") e o botão que resolve ("Entrar", "Instalar"). O seletor de modelo mostra os sem login apagados, com "Entrar para usar". O modelo padrão de um bot novo nunca aponta para um provedor sem login (hoje cai em `claudeAgent/claude-opus-5-5` fixo).
- [x] O que se vê: um provedor deslogado aparece com "Entrar"; clicar abre o fluxo de login (link, código do dispositivo ou colar código) e, ao terminar, vira "Conectado".
- [ ] Verificação:
  - [x] **Unit:** lista com provedor logado/deslogado/não instalado; modelo padrão escolhe só provedor pronto; sem nenhum pronto, o "Novo bot" pede para entrar em um provedor.
  - [x] **Live:** fixture com Claude deslogado: Configurações › Modelos mostra "Precisa entrar"; o fluxo mostra o link e o campo do código; ao simular o fim, aparece "Conectado". Na máquina real, todos os seus provedores aparecem como "Conectado" e nada muda nos bots. (Fixture: provado. Máquina real: o dono confere na revisão.)
  - [x] **Perf:** abrir Configurações › Modelos sem atraso perceptível (menos de 100 ms de render a mais que hoje, medido no preview). Medido: 3 ms antes, 7 ms depois (mediana de 12 aberturas, 6 linhas em vez de 4).
  - [ ] **Revisão do dono** antes do merge.

## R4 · PWA instalável e sempre atualizado

- [ ] Depende de: nada.
- [ ] Arquivos: `web/src/lib/fork/install.ts` (novo), `web/src/main.tsx` e `web/src/sw.ts` (`// fork:`), `server/auto-update.mts`, componente fork do botão e do aviso, testes.
- [ ] A mudança:
  - Captura `beforeinstallprompt` e mostra "Instalar app" (sidebar e onboarding); some quando já está instalado (`display-mode: standalone`). Firefox, que não instala PWA no Linux, vê um texto curto com a alternativa.
  - Atualização automática ligada por padrão para instalações novas, aplicada só quando nenhum bot está trabalhando (regra que já existe).
  - Quando o service worker novo assume, aviso discreto "Nova versão · Recarregar", em vez de o usuário precisar recarregar sem saber (vimos isso no upgrade real).
- [ ] O que se vê: no Chromium, um botão instala o Kinbot como app com o logo Porcelana; depois de uma atualização, o app avisa e recarrega com um clique.
- [ ] Verificação:
  - [ ] **Unit:** botão aparece só com o evento e some em standalone; o aviso aparece quando um SW novo assume.
  - [ ] **Live:** no Chromium desta máquina, instalar o app pelo botão abre uma janela própria com o ícone novo; instalar a versão N+1 pelo espelho e ver "Nova versão · Recarregar" no app aberto, que depois de clicar mostra a versão nova em `/api/health`.
  - [ ] **Perf:** o SW não aumenta o tempo da primeira tela (medir `load` com e sem a mudança no preview; falha se passar de +50 ms).
  - [ ] **Revisão do dono** antes do merge.

## R5 · Notificações do sistema

- [ ] Depende de: nada.
- [ ] Arquivos: `web/src/lib/push.ts`, `web/src/lib/notification.ts`, `server/push.mts`, eventos em `server/fork-*`, componente fork do pedido, testes.
- [ ] A mudança: o pedido de permissão sai do primeiro envio de mensagem e vai para um passo claro ("Avisar quando um bot precisar de você") com botão "Testar". Notifica: pedido de aprovação/pergunta, trabalho concluído com o app em segundo plano, rotina que falhou, gateway que caiu e voltou. Clicar abre a conversa certa. Respeita "não notificar enquanto estou olhando" (presença, que já existe).
- [ ] O que se vê: com o app fechado e o navegador aberto, uma notificação do sistema "Notas Fiscais IBS quer rodar um comando"; clicar abre a conversa.
- [ ] Verificação:
  - [ ] **Unit:** cada evento gera uma notificação com título, corpo e link; presença ativa suprime.
  - [ ] **Live:** nesta máquina, com o PWA fechado e o Chromium aberto, um bot de teste pede aprovação e a notificação aparece no GNOME; clicar abre a conversa. Firefox: anotar o que acontece.
  - [ ] **Perf:** atraso entre o evento e a notificação menor que 3 s (medido com o horário do evento no gateway e o da notificação).
  - [ ] **Revisão do dono** antes do merge.

## R6 · Onboarding guiado

- [ ] Depende de: R2, R3, R4, R5.
- [ ] Arquivos: desenho no `docs/design/kinbot-redesign.pen` (craft, com estados) antes do código; `web/src/components/fork/Onboarding*.tsx`, `web/src/lib/fork/onboarding.ts` (novos), `web/src/App.tsx` (`// fork:`), testes.
- [ ] A mudança: na primeira abertura (e por "Configurar de novo" nas Configurações), uma sequência que mostra só o próximo passo:
  1. **Conectado ao T3** (ou o que fazer se não estiver).
  2. **Seus provedores:** o que já está pronto e "Instalar"/"Entrar" para o resto (usa R3).
  3. **Primeiro bot** (o fluxo "New bot" de hoje).
  4. **Instalar o app** (R4).
  5. **Notificações** com "Testar" (R5).
  Cada passo pode ser pulado e o progresso fica salvo; quem já usa o Kinbot (como você) não vê o onboarding de novo sem pedir.
- [ ] O que se vê: numa instalação nova, do navegador aberto pelo instalador até a primeira conversa com um bot, sem terminal.
- [ ] Verificação:
  - [ ] **Unit:** máquina de estados do onboarding (passo atual, pular, retomar, concluir); usuário com bots não vê o onboarding.
  - [ ] **Live:** no container do R1 (instalação limpa), seguir o onboarding com um provedor de teste até a primeira resposta de um bot; na máquina real, o onboarding não aparece e "Configurar de novo" abre no passo de provedores com tudo "Conectado".
  - [ ] **Perf:** cada passo responde em menos de 200 ms ao clique (fora downloads e logins).
  - [ ] **Revisão do dono** antes do merge (passa antes pelo desenho no Pencil).

## R7 · Documentação para o usuário final

- [ ] Depende de: R1 e R6.
- [ ] Arquivos: `README.md`, `docs/install.md` (novo), `docs/self-hosting.md`.
- [ ] A mudança: uma página "Instalar o Kinbot no Linux" em linguagem simples (o comando, o que ele faz, o que aparece na tela, como desinstalar, como voltar uma versão), sem links quebrados para o upstream.
- [ ] Verificação:
  - [ ] **Unit:** um teste que confere os links de release do README e do `docs/install.md` contra o `REPO` do `install.sh`.
  - [ ] **Live:** seguir o `docs/install.md` ao pé da letra no container do R1 e chegar ao Kinbot aberto.
  - [ ] **Perf:** não se aplica.

## O que fica sem prova até a execução

- Web Push com o PWA fechado no Chromium do Linux (R5 prova ou derruba).
- ~~`claude auth login` quando o callback não volta e o CLI pede o código colado~~ (provado no R2, `HOME` isolado: um código falso colado sai com "That code wasn't accepted…" e a tarefa vira `failed` com essa linha).
- Instalação num Linux limpo com systemd de usuário (R1 prova no container).
- Firefox: não instala PWA no Linux; fica como limitação documentada, não como bug.
