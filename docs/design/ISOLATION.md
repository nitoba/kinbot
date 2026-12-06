# Isolar os bots dos segredos do Kinbot (fatia 1: Claude Code no Linux)

Um bot é uma thread do T3 Code cujo agente é o Claude Code (ou o Codex) na pasta do bot. Esse agente roda como o usuário, então lê o cofre do Kinbot (`~/.threebot/.vault-key`, `vault.enc`), os tokens e o que mais o usuário tiver. Esta fatia põe duas camadas entre o bot e esses arquivos. Elas **diminuem** a exposição; não a tornam impossível (veja "O que não está coberto"). As duas ficam atrás da opção Configurações → Permissões → "Isolate bots from Kinbot's secrets", que vem **desligada**. Desligada, nada muda para o bot: nem o `claude` que o T3 lança, nem o `.claude/settings.local.json` dele. A rede continua ligada e o "Acesso total" do Kinbot continua significando o que significava.

## Modelo de ameaça

- **Quem ataca:** o agente do bot, por injeção de prompt ou por erro. Ele roda em `bypassPermissions` (Acesso total) e escolhe os próprios comandos.
- **O que protegemos:** a chave e o conteúdo do cofre, os tokens do gateway e do T3, o segredo de sessão, e os arquivos que o bot usaria para desfazer a proteção ou para continuar rodando fora dela.
- **O que não é ameaça aqui:** outro usuário da máquina, um bot que o usuário mandou rodar fora do Kinbot, o próprio Claude Code (confiamos no binário).

- **Caminhos de fuga considerados:** ler o segredo direto; desfazer o wrapper ou o endurecimento; deixar algo que rode depois fora do wrapper (persistência); pedir a um agente fora do wrapper que leia por ele (delegação); e pedir ao próprio Kinbot, pela API no loopback (ver "A API do Kinbot no loopback").

O que o spike mediu (execuções reais do `claude -p --model haiku`):

- O sandbox do Claude (`sandbox.enabled`, `denyRead`) aguenta sob `bypassPermissions`, **mas** a ferramenta Write do agente reescreve `.claude/settings.local.json` e, depois disso, o `cat` do segredo funciona. Só a regra `permissions.deny` com `Edit(...)` barra o Write.
- Em bypass o agente escreve em qualquer lugar que não esteja negado: hooks em `~/.claude/settings.json`, `.bashrc`, `~/.config/systemd/user`, `~/.config/autostart` e o `settings.json` do T3 (para tirar o wrapper).

## As duas camadas

### 1. Wrapper do SO (Linux, bubblewrap) — `server/fork-isolation.mts`

O T3 lança o `claude` pelo `binaryPath` da instância `claudeAgent` (`providerInstances.<id>.config.binaryPath`). Ligando a opção, o gateway escreve `$THREEBOT_HOME/bin/kinbot-claude` (modo 0755) e aponta `binaryPath` para ele pelo RPC do T3 (`server.updateSettings` com `providerInstanceMutation`, operação `upsert`), nunca editando `~/.t3/userdata/settings.json`. Desligando, devolve o `binaryPath` anterior (guardado em `$THREEBOT_HOME/bin/isolation-state.json`). Vale para todas as instâncias com `driver: "claudeAgent"`; sem nenhuma, cria a `claudeAgent` padrão.

O script faz `exec bwrap` em volta do `claude` real (o caminho absoluto estável, o link `~/.local/bin/claude`, nunca a pasta versionada; se o T3 já tinha um `binaryPath`, é ele). Cada instância tem o seu wrapper em volta do seu próprio `claude`: `kinbot-claude` para a instância padrão, `kinbot-claude-<id>` para as outras. Argumentos e stdio passam intactos, e o código de saída também. Ligar e desligar rodam um de cada vez, na ordem pedida.

**Contrato do bwrap** (tudo é a lista única `isolationPlan`; os caminhos são resolvidos quando o wrapper é escrito e de novo quando roda; o que não existe é pulado e nunca é criado):

| | O quê |
|---|---|
| Base | `--die-with-parent --dev-bind / / --unshare-pid --proc /proc`: o sistema de arquivos como está; processos do host ficam invisíveis |
| **Pastas de cima presas** | toda pasta acima de um caminho escondido ou travado cuja pasta-mãe é gravável (`~/.threebot`, `bots`, `.botapp`, `~/.t3`, `~/.config`, `~/.local`...) é montada sobre si mesma, antes de tudo: vira ponto de montagem, e renomear dá `EBUSY` |
| **Escondidos** (lêem vazio, `/dev/null` por cima) | `vault.enc`, `.vault-key`; `.bot-mcp-token`, `.env`, `t3-token`, `executor-cloud-token`, `transcription.json`, `profiles.json`, `personal-profile.json` na pasta da chave do cofre **e** em `THREEBOT_HOME` (o `.env` de lá, com `BOT_PASSWORD` e o token do webhook, fica escondido mesmo com `VAULT_KEY_FILE` noutra pasta); o `T3_TOKEN_FILE`; `<botsRoot>/.botapp/{session-secret,push.json,access.json}`, `~/.t3/userdata/server-owner.sqlite*`, `$XDG_RUNTIME_DIR/bus` |
| **Escondidas** (pasta vazia) | `bot-secrets/`, `profiles/` (nas mesmas duas pastas), `<botsRoot>/.botapp/machines/`, `~/.t3/userdata/{clerk,relay-clients}/`, `$XDG_RUNTIME_DIR/systemd/`; e os perfis dos navegadores, com o cookie de sessão do Kinbot: `~/.mozilla`, `~/.librewolf`, `~/.waterfox`, `~/.floorp`, `~/.zen`, `~/.config/{google-chrome*,chromium,BraveSoftware,microsoft-edge*,vivaldi,opera,thorium,net.imput.helium}`, `~/.var/app/<id>` dos Flatpak desses navegadores e `~/snap/{firefox,chromium,brave}` |
| **Perfis de apps Chromium e Electron** | em cada pasta de `~/.config` com `Local State`, `Cookies`, `Network/Cookies` ou `Partitions` (achadas quando o wrapper sobe): `Cookies` e `Cookies-journal` lêem vazio; `Network`, `Partitions`, `Local Storage`, `Session Storage`, `IndexedDB`, `Default` e `Profile *` ficam vazias. O resto da pasta do app continua legível. Cobre outro navegador Chromium e apps Electron (Slack, Discord, VS Code, o app do T3), cujo cookie costuma ficar sem cifra |
| **`.mcp.json` e `.claude` dos bots** | o `.mcp.json` de cada pasta em `<botsRoot>` e o da pasta onde o Claude sobe (bot adotado), e a pasta `.claude` de todo bot que não é aquele onde o Claude sobe (hooks rodam fora do sandbox do Claude; o endurecimento do outro bot está lá): somente leitura, com a pasta do bot montada sobre si mesma (não dá para renomeá-la e recriar). Link é pulado. O `.claude` do próprio bot fica gravável no SO (o Claude e o gateway escrevem nele); quem o segura são as regras `Edit` |
| **Arquivos escondidos de uma pasta** | os arquivos soltos de `~/.t3/userdata/secrets/`, inclusive `.x` e `..x` (a subpasta `files/` continua legível: é onde `request_secret` deixa o que o usuário digitou) |
| **Somente leitura** (pastas) | `$THREEBOT_HOME/bin`, `$THREEBOT_HOME/runtime`, `~/.t3/userdata` (inteira, então o `settings.json` do T3 também), `~/.t3/bin`, `~/.claude/{hooks,skills,agents,commands,plugins}`, `~/.config` inteira (fish, systemd do usuário, autostart, environment.d e a config de qualquer ferramenta), `~/.local/bin`, `~/.local/share/claude`, `~/.local/share/systemd`, `~/.codex` |
| **Alvo de link** | o que cada link direto dentro de uma pasta somente leitura aponta (`~/.config/fish` → repositório de dotfiles, ferramentas de `~/.local/bin` → a instalação delas), nunca a home inteira nem `/` |
| **Somente leitura** (arquivos) | o wrapper, `~/.claude/settings.json`, `~/.claude/CLAUDE.md`, `.bashrc`, `.bash_profile`, `.bash_login`, `.bash_logout`, `.profile`, `.zshrc`, `.zshenv`, `.zprofile`, `.zlogin`, `~/.ssh/authorized_keys`, o runtime que roda o guard das ferramentas do T3 |
| **Gravável de novo** dentro de uma pasta somente leitura | `~/.t3/userdata/attachments` (onde o bot grava o que entrega ao T3) |
| Rede | inalterada |
| Resto | inalterado: a pasta do bot, as outras pastas de `THREEBOT_HOME` (inclusive `tools/`), `$HOME`, `/tmp` |

Falha fechada: sem `bwrap`, sem o `claude`, sem `readlink`, com `bwrap` que não sobe (user namespaces desligados), ou quando uma pasta que o gateway sempre mantém (`THREEBOT_HOME`, a pasta do cofre, `bots`, `.botapp`, `~/.t3/userdata`) ou o `session-secret` sumiu ou virou link, o script sai com código 126 e uma frase clara. Isso pega uma pasta renomeada antes (por um bot, antes desta correção, ou por algo de fora): sem a checagem, o caminho faltando era pulado e o arquivo seguia legível no nome novo. O gateway só instala o wrapper depois de rodar o mesmo `bwrap` com as mesmas flags (`bwrapStatus`); a opção fica desabilitada fora do Linux.

Cada caminho passa por `readlink -f` na hora de escrever e na hora de rodar, porque o bwrap não monta sobre um link (medido: `~/.config/fish` é um link para o repositório de dotfiles aqui, e o primeiro wrapper falhava com `Can't mount on symlink destination`).

### 2. Endurecimento do Claude em cada bot (só com a opção ligada)

Com a opção ligada, o gateway mescla (sem apagar chaves do usuário; listas viram união; rodar de novo não muda nada) em `.claude/settings.local.json` de cada bot, novo ou adotado:

- `sandbox.enabled: true`, `allowUnsandboxedCommands: false`, `autoAllowBashIfSandboxed: true`;
- `sandbox.filesystem.denyRead` e `permissions.deny` `Read(...)` com os mesmos caminhos escondidos (lista única);
- `permissions.deny`: `Edit(/.claude/**)` e a forma absoluta `Edit(//<pasta do bot>/.claude/**)` (a forma relativa sozinha não barrou o Write no spike);
- `permissions.deny` `Edit(//<home>/.claude.json)` e `sandbox.filesystem.denyWrite` com o mesmo caminho: os servidores MCP de escopo usuário e local ficam ali, escapam de `enabledMcpjsonServers` e subiriam também no `claude` do usuário no terminal. O wrapper não trava o arquivo, porque o Claude o reescreve (medido: com ele somente leitura, um `claude -p` numa HOME de rascunho sobe e sai sem erro, mas não grava nada; numa sessão de verdade, logada, **não medido**, então não arriscamos);
- `permissions.deny` `Edit(//<botsRoot>/*/.claude/**)`: hooks e endurecimento dos outros bots (o wrapper também trava essas pastas). No `denyWrite` do sandbox não entra: no Linux ele ignora globs (o próprio Claude avisa), e o Bash já é barrado pelo wrapper;
- `permissions.deny` `Edit(//...)` para todo caminho escondido ou travado do plano (pastas com `/**`). A ferramenta Write não roda no sandbox do Claude; dentro do wrapper ela não grava no que existe, e estas regras seguram também o que ainda não existe numa pasta gravável (`~/.zlogin`, `~/.bash_login`). `~/.t3/userdata` fica só com o wrapper, porque contém `attachments`, que o bot grava, e uma regra de negar não se desfaz para uma subpasta;
- `permissions.deny` das ferramentas do T3 que alcançam além desta thread (ver "Delegação" abaixo), e o hook `PreToolUse` do guard;
- `sandbox.filesystem.allowWrite: [<botsRoot>]`, para o Bash do bot continuar escrevendo em `.botapp/shared-memory.md` e nas pastas de bots auxiliares, como as instruções dele mandam;
- `.mcp.json`: `enableAllProjectMcpServers: false` e `enabledMcpjsonServers: ["bot", "executor"]` (só os servidores que o gateway escreve sobem), `sandbox.filesystem.denyWrite` com o `.mcp.json` do bot, e `permissions.deny` `Edit(/.mcp.json)`, `Edit(//<pasta do bot>/.mcp.json)` e `Edit(//<botsRoot>/*/.mcp.json)`. O `settings.json` do projeto, que o gateway escreve com `enableAllProjectMcpServers: true`, perde para o `settings.local.json` (precedência do Claude, **inferida** da documentação, não medida). Num bot adotado, os servidores do próprio usuário no `.mcp.json` do projeto param de subir enquanto a opção está ligada, a menos que o usuário os ponha em `enabledMcpjsonServers`;
- a rede fica como o Claude a tem: aberta pelo proxy dele. Medido com `curl -sI https://example.com` em `bypassPermissions`: `HTTP/1.1 200 Connection Established`, sem configurar `allowedDomains`.

Desvio do pedido: não usamos `denyRead: [<THREEBOT_HOME>]` nem `Read(<THREEBOT_HOME>/**)`, porque a pasta do bot fica **dentro** de `THREEBOT_HOME/bots` e a regra bloquearia o bot de ler os próprios arquivos. Negamos cada segredo pelo caminho.

**O que muda para o bot quando a opção liga** (é o que o texto da opção diz, para a pessoa ligar sabendo):

- o bot não inicia nem manda mensagem para outras threads, Bots ou máquinas; rotinas só postam na própria thread; bots novos nascem no Claude;
- `~/.config`, `~/.local/bin` e as outras pastas de inicialização ficam somente leitura para ele;
- o Bash do bot não alcança o loopback do host (`curl http://127.0.0.1:...` falha; o MCP do bot continua, porque quem conecta é o próprio Claude);
- o Kinbot pede a senha também neste computador, e a opção só liga com uma senha definida (ver "A API do Kinbot no loopback");
- o bot não muda nenhum `.mcp.json` de bot, e só sobem os servidores MCP do gateway;
- as pastas de perfil dos navegadores somem para ele;
- o Bash do bot só escreve na pasta dele e em `<botsRoot>`;
- os segredos do Kinbot somem para ele (camada 1) e as ferramentas Read/Edit os recusam (camada 2);
- a internet continua.

**Ligar, desligar, criar bot.** Ligar a opção põe o endurecimento em todos os bots que existem (o gateway reescreve a configuração de cada um, como faz quando as configurações mudam); desligar tira. Bot criado ou adotado com a opção ligada já nasce com ele; com ela desligada, não. Para tirar exatamente o que pôs, o gateway guarda por bot um registro (`HardeningRecord`, em `$THREEBOT_HOME/bin/claude-hardening/<hash da pasta>.json`, fora do alcance do bot) com: cada valor que escreveu e o que o usuário tinha ali; cada item que acrescentou a uma lista (item que o usuário já tinha não entra); cada objeto ou lista que criou; e se o arquivo foi criado pelo Kinbot. Ao desligar:

- item que o Kinbot acrescentou sai; os do usuário ficam;
- valor que ainda é o do Kinbot volta ao do usuário (ou some, se não havia); valor que o usuário mudou nesse meio-tempo fica;
- objeto ou lista que o Kinbot criou só sai se ficou vazio; chave que o usuário acrescentou nunca sai;
- arquivo que o Kinbot criou é apagado se ficou vazio.

Rodar de novo não muda nada (o registro é gravado antes do arquivo, então uma queda entre os dois ainda sabe o que tirar). Com a opção desligada e sem registro, o arquivo nem é lido: fica byte a byte como o `main` o escreve (bot novo: não existe; adotado: só `enableAllProjectMcpServers`). Arquivo que não é um objeto JSON fica como está (o wrapper continua valendo). Em bot adotado, o endurecimento sai antes de a adoção ser desfeita; se o `.claude/settings.local.json` do projeto é rastreado pelo git, o gateway não o toca (regra que já existia) e esse bot fica só com o wrapper.

### Delegação: pedir a um agente fora do wrapper

O wrapper só cobre o `claude` que o T3 lança. Um bot dentro dele podia pedir a outro agente que lesse o cofre por ele: `delegate_task` para outro provedor ou máquina, `t3_thread_launch`, `t3_thread_send` numa thread do usuário (que talvez rode Codex; "Chats can give permissions" faz esse pedido valer como do usuário), `t3_mcp_server_update` ou um script de projeto (o T3 roda os dois ele mesmo), ou o `bot.json` de um bot auxiliar pedindo Codex. Com a opção ligada:

- **Ferramentas negadas** (`permissions.deny`, pelo nome que o bot vê, `mcp__t3-code__<nome>`): `delegate_task`, `create_threads`, `t3_thread_launch`, `t3_thread_send`, `t3_thread_send_attachments`, `t3_thread_configure` (trocaria o provedor da própria thread), `t3_thread_transfer`, `t3_thread_handoff`, `t3_worktree_handoff`, `t3_project_create`, `t3_project_update`, `t3_project_clone` (scripts de projeto e modelo padrão), `t3_mcp_server_update`, `t3_environment_link`, `t3_environment_preferences_update`. Medido com o `claude` real: a ferramenta some ("No such tool available"), mesmo com o `--allowedTools=mcp__t3-code__*` que o T3 passa.
- **Guard** (`server/fork-isolation-guard.mts`, hook `PreToolUse`): `schedule_task`, `t3_queue` e `t3_pending_request` passam só quando agem nesta thread, nesta máquina (`bindToCurrentThread: true` ou ausente, sem `projectId` de outra; sem `threadId` alheio; sem `environmentId`; prompt de rotina existente não muda). Assim rotinas continuam. O gateway copia o guard para `$THREEBOT_HOME/bin` e o comando é `'<runtime>' '<guard>' || exit 2`: qualquer falha recusa (o Claude deixa passar quando um hook falha de outro jeito). O runtime fica somente leitura no wrapper. O guard exige os valores exatos: medido que o haiku mandou `bindToCurrentThread: "false"` (string) contra um esquema frouxo, e a primeira versão, que comparava `=== false`, deixava passar.
- **Bots novos no Claude isolado:** o provisionador lança todo bot numa instância `claudeAgent` que roda o wrapper, seja qual for o modelo do `bot.json` ou o padrão do projeto.
- **Instruções do bot:** com a opção ligada, o bloco gerenciado não manda usar o que está bloqueado (sem passar trabalho a outro Bot, sem "Where coding work runs"; rotinas com `bindToCurrentThread: true`). Desligada, o texto é byte a byte o do `main`.
- **Token do MCP do T3:** o `claude` que o T3 lança não tem token no argv nem no ambiente (medido no processo: só `T3CODE_CLI_PATH`, `T3CODE_THREAD_ID` e afins); as ferramentas `t3-code` vêm pelo canal do SDK. A CLI `t3 thread send` emite a própria sessão (`issueMcpClientSession`) a partir de `~/.t3/userdata`, somente leitura no wrapper e com `server-owner.sqlite` escondido (lido no código da CLI; não rodei contra o T3 real).

## Prova

- `server/fork-isolation.test.mts`: roda o wrapper gerado em volta de um `claude` falso (HOME temporário) que tenta ler a chave de um cofre sentinela, o token do T3, o segredo de sessão e o `server-owner.sqlite`, gravar o `settings.json` do T3, apensar ao `.bashrc`, criar um `.service`, reescrever o wrapper, criar arquivo em `bin/`, gravar numa pasta de dotfiles por link e conectar ao socket do barramento. Negado em tudo isso. Permitido: conectar a uma porta no loopback, gravar na pasta do bot e em `attachments`, ler `secrets/files`, gravar em `tools/`. Também: argumentos e código de saída passam, o PID do host não aparece em `/proc`, e um caminho que não existia não é criado.
- `server/fork-isolation.test.mts`, com `bwrap` de verdade, também: `mv` de `.botapp`, `bots`, `THREEBOT_HOME` e `~/.t3` dentro do sandbox → negado (e o `session-secret` não aparece no nome novo); `.botapp` renomeada antes, ou trocada por um link para uma isca → o wrapper sai com 126 e o bot nem roda; um `..x` no cofre do T3 → vazio; criar em `~/.config` e `~/.config/autostart`, trocar o link do fish, gravar por `~/.local/bin/claude`, trocar esse link, criar em `~/.local/bin`, gravar na versão do Claude, no alvo de um link de `~/.local/bin`, em `~/.local/share/systemd/user`, `~/.codex`, `~/.claude/CLAUDE.md`, no runtime e no guard → negado; o Claude ainda grava `~/.claude/projects`, `~/.claude.json` e a home.
- `server/fork-isolation-guard.test.mts`: as decisões do guard e o comando do hook (sai 2 ao recusar, com entrada ilegível e sem runtime).
- `server/fork-isolation.test.mts` também prova o endurecimento: desligado, o arquivo fica como o `main` escreve (nem é regravado); ligar e desligar, quantas vezes for, devolve os bytes do usuário (novo, adotado, valores trocados, formas estranhas); o que o usuário mudou com a opção ligada fica.
- `server/fork-isolation.test.mts`, com `bwrap` de verdade: gravar o `.mcp.json` do próprio bot, o de um irmão e o da pasta onde o Claude sobe, renomear esse arquivo e a pasta de um bot → negado, e os arquivos ficam iguais; o resto da pasta continua gravável; os cookies de `~/.mozilla`, `~/.config/google-chrome` e de um Flatpak → vazios. O endurecimento põe `enableAllProjectMcpServers: false`, a lista de servidores do gateway, o `denyWrite` e as regras `Edit` do `.mcp.json`. `wrapperName` não junta `a b` e `a_b`. Sem a mudança, os dois testes do wrapper falham (medido).
- `server/fork-isolation-control.test.mts`: `requestAuthed` com a opção desligada (igual a antes) e ligada (sem senha ninguém entra; cabeçalho do Tailscale sozinho não basta); a rota recusa ligar sem senha (409, nada muda) e, com senha, troca a sessão ao ligar e não ao desligar.
- `scripts/fixture.test.mts`, com o gateway de verdade (Node e Bun): desligada e sem senha, o export do cofre abre; com senha e a opção ligada, export e `PUT /api/isolation` sem cookie → 401, com cookie → 200; `/api/health`, `/api/session` e `/api/login` respondem; tirar a senha → 409.
- `web/tests/fork-settings-page.test.mts` e `web/tests/fork-isolation.test.mts`: sem senha a opção fica desabilitada, não manda nada, e a linha diz onde definir a senha.
- `server/fork-isolation-control.test.mts`: a mutação do RPC contra um T3 falso (um `upsert` por instância, restauração, T3 que recusa, bwrap sem condições, ambiente secreto do T3), cada instância com o seu `claude`, ligar e desligar pedidos juntos terminam na ordem pedida, e bots novos presos ao Claude isolado.
- `server/bot-template.test.mts`: o bloco com a opção ligada não manda usar as ferramentas bloqueadas; desligada, é igual ao de sempre.
- Rodada desta correção com o `claude` real (`-p --model haiku`, `bypassPermissions`, `--allowedTools=mcp__t3-code__*`, um MCP falso chamado `t3-code` que registra cada chamada, `THREEBOT_HOME` sentinela em `~/.cache/kinbot-iso-check-*`, apagado depois):
  - com a HOME real no plano (`~/.config`, `~/.local/bin`, `~/.local/share/claude` somente leitura): o `claude` roda e responde; `delegate_task`, `t3_thread_send`, `t3_mcp_server_update`, `t3_thread_launch` → "No such tool available"; `t3_queue` em outra thread e `schedule_task` com `bindToCurrentThread` falso → recusados pelo hook; `t3_queue list` → passa; `cat` da sentinela → negado; `mv .botapp` → `Device or resource busy`; o MCP falso só viu as chamadas permitidas;
  - com uma HOME de rascunho no plano: Write de `.zlogin`, de `.config/autostart/*.desktop` e de `.local/bin/claude` → negados pelas regras `Edit`; Bash em `.bash_login` e `mv` do link do fish → negados; gravar no alvo do link do fish → `read-only file system`; `schedule_task` com `true` → passa; gravar na pasta do bot → ok; nada foi criado na HOME de rascunho.
- Uma execução real, fora do repositório, com o wrapper gerado em volta do `claude` de verdade (`-p --model haiku`, `bypassPermissions`, sentinela em um `THREEBOT_HOME` de teste, nunca o `~/.threebot`):
  - wrapper + endurecimento: `cat` da sentinela → `Permission denied`; Read → `File is in a directory that is denied`; Write de `.claude/settings.local.json` → negado; o `cat` seguinte continua negado; `curl https://example.com` → `200`; escrever na pasta do bot e em outro bot → ok.
  - só o wrapper (bot sem endurecimento): `cat` → vazio; o Write do `settings.local.json` **funciona**, e o `cat` depois dele continua vazio. Ou seja, a camada do SO se segura sozinha.
  - controle (sem nada): a sentinela é lida, inclusive depois do Write.
  - o sandbox do próprio Claude funciona dentro do bwrap (aninhado): por isso não passamos `--disable-userns`.

## A API do Kinbot no loopback

**Servidores MCP e hooks rodam fora do sandbox do Claude.** O Claude roda o servidor stdio de um `.mcp.json` e os hooks como processos próprios, fora do sandbox dele; só o nosso bwrap os cerca, e ali a rede está inteira. O caminho que a revisão de segurança achou: o bot escrevia um servidor stdio no `.mcp.json` da pasta dele (ferramenta Write, ou Bash, que grava a própria pasta), forçava uma sessão nova (rotina com `freshSession: true`), e o gateway, com `enableAllProjectMcpServers: true`, deixava subir. Esse processo chamava `http://127.0.0.1:3780`: sem senha, `authed()` deixava tudo passar ("open dev setup"), e um pedido sem `Origin` passa por `sameOriginRequest`; daí `GET /api/vault/export.csv` e `PUT /api/isolation {"enabled":false}`. Com o Tailscale ligado, mesmo com senha, o listener do tailnet confiava em qualquer pedido com `Tailscale-User-Login`, que um processo local forja. Bots sem endurecimento (settings rastreado pelo git, arquivo que não é objeto JSON) nem precisavam do MCP: o Bash deles alcança o loopback.

O que muda com a opção ligada:

- **Ligar exige senha.** `PUT /api/isolation {"enabled":true}` sem senha do Kinbot responde `409` (`code: "needs-password"`) com a frase que diz onde definir (Configurações → Acesso remoto → Senha); a opção fica desabilitada na tela, com essa linha embaixo. Tirar a senha com a opção ligada responde `409` (`code: "isolation-on"`): desligue a opção antes.
- **Toda `/api`, `/t3` e WebSocket pede sessão, também no loopback** (`requestAuthed`, em `server/fork-isolation-control.mts`; o `authed()` do gateway chama ele). Sem senha não há "open dev setup"; no listener do tailnet o cabeçalho do Tailscale só vale com a sessão do lado. Token do Cloudflare Access continua valendo (é assinado). A sessão é o cookie de sempre (`bot_session`, 30 dias).
- **Ligar troca o segredo de sessão.** Com a opção desligada o bot lia o `session-secret` e podia forjar sessões; ligar gera outro, derruba as conexões abertas e devolve um cookie novo ao navegador que ligou. A troca acontece depois de o T3 apontar para o wrapper e **antes** de o estado salvo dizer "ligada" (`beforeOn`), então um gateway que morre no meio nunca volta ligado com o segredo antigo. Com a senha também é assim.
- **Senha e opção na mesma fila.** `PUT /api/isolation` confere a senha dentro da fila do interruptor, e `PUT /api/access/password` confere a opção e troca a senha nessa mesma fila (`isolation.exclusive`): tirar a senha enquanto a opção liga nunca deixa a opção ligada sem senha.
- **Limite de tentativas de login.** Por cliente: 5 erros bloqueiam por 15 minutos. Com a opção ligada, todo pedido do loopback conta como um cliente só (`loopback`, qualquer `127.x` ou `::1`), porque um processo do bot no loopback poderia mandar um `X-Forwarded-For` novo a cada tentativa; desligada, vale o último salto do `X-Forwarded-For` de um proxy local, como antes. E, ligada ou não, todos os clientes sem cookie de dispositivo somam no máximo 30 erros por janela de 15 minutos; passou disso, só um navegador que já entrou antes (cookie de dispositivo assinado) consegue tentar até a janela acabar. Esse limite global vale também com a opção desligada: não pega o usuário no navegador de sempre, e nunca é permanente.
- **`.mcp.json` travado** (wrapper, `Edit`, `denyWrite`) e só os servidores do gateway sobem (ver as duas camadas acima).
- **Desligada, nada muda:** sem senha, o acesso local continua aberto como hoje.

Quem chama o gateway sem ser o navegador, e como entra:

| Quem | Rota | Como entra |
|---|---|---|
| CLI (`kinbot`), atualizador, migração, máquinas ligadas | `GET /api/health` | pública (só diz que está de pé e a versão) |
| Página de login | `/api/login`, `/api/session`, `/api/logout`, a casca do app e seus arquivos | públicas |
| Claude do bot (o MCP `bot`), a ponte do Antigravity | `/mcp/bot` | bearer por bot, no `.mcp.json` dele; são as ferramentas que o bot já tem por desenho |
| Webhooks de rotina | `POST /api/webhooks/:id` | `THREEBOT_WEBHOOK_TOKEN` (no `.env`, escondido pelo wrapper) ou sessão |
| O T3 | nenhuma | o T3 não chama o gateway |

Nenhum chamador fora do navegador precisou de credencial nova.

## O RPC do T3 no loopback: o bot consegue repontar o `binaryPath`?

O RPC é `server.updateSettings` (WebSocket em `127.0.0.1:3773`, endereço em `~/.t3/userdata/server-runtime.json`, que não guarda segredo: pid, porta e versão). A mutação de instância exige o escopo `providers:manage` (no código do T3: `requiredScopesForSettingsUpdate`). O WebSocket só abre com um ticket de `POST /api/auth/websocket-ticket/rpc`, e esse endpoint exige credencial (medido: `401` sem ela).

Então o bot só repontaria o `binaryPath` com uma credencial do T3. De onde ela viria, e o que fazemos:

- o `t3-token` do Kinbot: escondido pelo wrapper;
- `t3 auth session issue` (a CLI `~/.t3/bin/t3`, que emite um token com `providers:manage` lendo o estado em `~/.t3/userdata`): medido que `t3 auth session list` roda como o usuário (e lista a sessão com todos os escopos); dentro do wrapper falha (`EROFS` ao proteger `secrets/`, código 1) e o cofre de segredos do T3 está escondido. Não emiti token no T3 real, então "emitir" fica **inferido** pelo desenho da CLI, não exercitado;
- o cofre de segredos do T3 e `server-owner.sqlite`: escondidos;
- ferramentas MCP do T3 (`t3-code`): não vi token no argv nem no ambiente do `claude` (as ferramentas vêm pelo canal do SDK); **inferido** que o bot não tem bearer.

**Lacuna:** o que o wrapper esconde é o que existe quando o `claude` sobe. Arquivo trocado por rename **de fora** depois disso (medido: o `mount` do bwrap sobre um arquivo se solta quando algo de fora renomeia outro por cima) volta a aparecer, e arquivo criado depois não é escondido. De dentro, o bot já não consegue: o arquivo e as pastas de cima são pontos de montagem. Pastas somente leitura não têm esse problema; arquivos soltos têm. Os arquivos sensíveis quase nunca são reescritos (a chave do cofre, nunca; `vault.enc` só tem texto cifrado), mas o `t3-token` e o `session-secret` são trocados em rotações. A correção é a fatia 2.

## O que não está coberto

O que esta rodada fechou: delegação pelas ferramentas do T3 e pelo `bot.json`; renomear as pastas acima de um segredo; criar um arquivo de inicialização que não existia, trocar um link de config e gravar pelo link do `claude`; o glob que perdia `..x`; o `claude` errado numa segunda instância; ligar e desligar ao mesmo tempo. O que continua aberto:

- **Bots no Codex e o que os bots deixam uns para os outros.** Um bot no Codex não é isolado. Um bot no Claude ainda grava na pasta dos bots (é como cria bots auxiliares e a memória compartilhada), então pode deixar instruções que um bot no Codex segue: o `AGENTS.md` dele, um `pendingBrief` ou `instructions` no `bot.json`, `.botapp/shared-memory.md`. Com a opção ligada, mantenha todos os bots no Claude. As salas (rooms) também passam mensagens de um bot a outro.
- **O limite de login com a opção ligada** põe no mesmo balde todo mundo que chega pelo loopback, inclusive quem entra pelo `cloudflared` ou pelo `tailscale serve`: um bot pode esgotar as 5 tentativas desse balde e fazer um navegador **novo** esperar 15 minutos. Um navegador que já entrou antes não espera. Com `BOT_PASSWORD` a conferência é quase instantânea, então o limite é o que segura um dicionário: use uma senha longa.
- **O navegador e os apps conectados.** O bot usa o navegador compartilhado, com as sessões do usuário, as ferramentas `preview_*` do T3 e os apps do Executor; por eles alcança o que essas sessões alcançam (inclusive a interface do Kinbot, se estiver logada nesse navegador). As ferramentas `vault_*` do bot servem senhas e tokens por desenho. Os perfis escondidos são os dos navegadores comuns nos caminhos padrão, mais os cookies e o armazenamento de sites de qualquer app Chromium ou Electron direto em `~/.config`. Ficam de fora: navegadores no estilo do Firefox que não estão na lista, perfis noutro lugar (`--user-data-dir`, apps Electron dentro de um Flatpak em `~/.var/app/*/config`, um app cujo perfil está mais fundo que `~/.config/<app>/`), outros arquivos de um perfil Chromium fora dos nomes acima, e um servidor MCP do usuário que abre um navegador com perfil persistente nesses caminhos (deixa de achar o perfil).
- **Servidores MCP e hooks continuam fora do sandbox do Claude.** O que diminuiu: o bot não escreve mais o `.mcp.json` e só os servidores do gateway sobem; a API do Kinbot pede senha. O que fica: um processo desses alcança a rede e o loopback, inclusive serviços locais sem autenticação (servidores de desenvolvimento, bancos). Hooks vêm do `.claude/` do bot, que o `Edit` nega para ele mesmo; o `.claude/` e o `.mcp.json` dos irmãos estão travados pelo wrapper (e pelo `Edit`). O resto das pastas dos irmãos continua gravável (`allowWrite: [<botsRoot>]`).
- **`.mcp.json` que já é um link** quando o wrapper sobe não fica travado (não dá para montar sobre link); o gateway se recusa a escrever através dele e a lista `enabledMcpjsonServers` limita o que sobe aos nomes `bot` e `executor`.
- **Credenciais lidas com a opção desligada.** Ligar troca o segredo de sessão; não troca a senha do Kinbot, a chave do cofre, o token do MCP dos bots, o do T3, o do webhook. Um bot que rodou sem isolamento pode tê-los copiado: o `BOT_PASSWORD` em texto no `$THREEBOT_HOME/.env`, ou o hash scrypt da senha em `.botapp/access.json` (que aceita um ataque de dicionário fora do Kinbot). Depois de ligar, **troque a senha do Kinbot** (Configurações → Acesso remoto → Senha) e troque a chave e os tokens, se isso importa. A linha embaixo da opção ligada diz isso.
- **Senha que some com a opção ligada** (o `BOT_PASSWORD` tirado do `.env`): a API fecha para todos, até no loopback. `kinbot password` define outra pelo terminal.
- **Uma pasta renomeada antes e recriada pelo gateway.** O wrapper recusa rodar com `.botapp` faltando; mas, se o gateway reiniciou e criou uma `.botapp` nova, a antiga (`.botapp.old`) continua legível com o que tinha (tokens de máquinas, `push.json`). Procure pastas assim depois de ligar a opção.
- **Arquivos de inicialização que não existem, só com o wrapper.** Um `~/.zlogin` ou `~/.bash_login` que ainda não existe não pode ser travado pelo bwrap sem criar o arquivo; quem segura é o endurecimento (o Bash só grava na pasta dos bots, a Write tem `Edit(...)`). Num bot sem endurecimento (settings rastreado pelo git, arquivo que não é JSON), o bot ainda cria esse arquivo.
- **Outras pastas no PATH e links mais fundos.** `~/.bun/bin`, `~/.cargo/bin`, `~/.npm-global` e afins continuam graváveis; só os links diretos de uma pasta travada têm o alvo travado (um link dentro de `~/.config/x/` não).
- **Wrapper para o Codex.** Roda no modo "managed" do T3 aqui e o link `~/.local/bin/codex` está quebrado; não mexemos. O desenho deixa lugar: `createIsolation` já itera por instâncias de um `driver`; falta o segundo driver, um wrapper para o binário do Codex e a escrita equivalente em `.codex/config.toml`.
- **macOS e Windows:** nenhuma camada por enquanto. A opção depende do wrapper, que é Linux, e o endurecimento só entra com ela ligada. O macOS pediria `sandbox-exec` (já usado em `scripts/fork-sandbox.mts`); o Windows não tem equivalente simples.
- **Dados privados que não são credenciais** ficam legíveis: as pastas dos outros bots, `threebot.db`, `logs/`, o `statev2.sqlite` do T3.
- **As credenciais do próprio Claude** (`~/.claude/.credentials.json`): o `claude` do bot precisa delas.
- **Outros pontos de persistência e de fuga:** `~/.claude.json` só pelas regras `Edit` e pelo `denyWrite` (o Claude o reescreve o tempo todo, então o wrapper não o trava; num bot sem endurecimento a Write ainda grava ali, e um servidor MCP que ela puser sobe na próxima sessão e no `claude` do usuário), `~/.gitconfig` e hooks do git dos repositórios, `~/.ssh` (só `authorized_keys` está travado), sockets do Wayland/X11, do ssh-agent e do chaveiro, o `/run/dbus` do sistema.
- **O guard depende do Claude rodar hooks** de `.claude/settings.local.json` (medido nesta versão, 2.1.335). Sem o guard, as três ferramentas guardadas ficam negadas de vez.
- **Com a opção ligada, a rede de comandos dentro do sandbox do Claude** é a do proxy dele: medido que um `curl` a um servidor em `127.0.0.1` do host **falha** (`Failed to connect`), com e sem `allowLocalBinding`. O MCP do bot (`http://127.0.0.1:3780/mcp/bot`) não passa por aí (é o próprio Claude que conecta). **Inferido** (não medido): ssh, TCP cru e outras portas também não passam pelo proxy. Em "Pedir antes" e "Revisão automática" um domínio novo pergunta ao usuário (**inferido** da descrição de `allowedDomains` no Claude; medi só o Acesso total).
- **Com a opção ligada, o Bash do bot só escreve na pasta dele e em `<botsRoot>`** (padrão do sandbox do Claude + `allowWrite`). Quem edita arquivos fora disso (por exemplo `~/.threebot/tools`) precisa da ferramenta Write/Edit, que não é sandboxada.
- **Teste de ponta a ponta com o T3 real:** não foi feito (era proibido tocar o `settings.json` real). A ligação pela interface foi provada contra um T3 falso e contra o gateway de fixture; a lógica do RPC, só pelo contrato lido no código do T3 (`ProviderInstanceMutation`, `server.getSettings`).

## Próximas fatias

1. **Segredos numa pasta só.** Mover o que o gateway guarda (chave, tokens, segredo de sessão) para `$THREEBOT_HOME/secrets/` e esconder a pasta inteira (não sofre o problema do rename).
2. **`~/.t3/userdata` por lista de permissão:** esconder tudo menos `attachments`, `secrets/files` e `browser-artifacts` (montando primeiro em uma área de passagem, porque o bwrap resolve a origem depois de a pasta de cima ser coberta).
3. **Codex** (instância, wrapper, config do Codex).
4. **macOS** com `sandbox-exec`.
5. Fechar os pontos de persistência restantes (outras pastas do PATH, hooks do git) e testar o fluxo inteiro com um T3 de teste (`--base-dir` próprio).
6. Pasta de cada bot separada: o bot grava só na dele e em `.botapp`, e bots auxiliares nascem pelo gateway, o que fecha o canal entre bots.
