# Isolar os bots dos segredos do Kinbot (fatia 1: Claude Code no Linux)

Um bot é uma thread do T3 Code cujo agente é o Claude Code (ou o Codex) na pasta do bot. Esse agente roda como o usuário, então lê o cofre do Kinbot (`~/.threebot/.vault-key`, `vault.enc`), os tokens e o que mais o usuário tiver. Esta fatia põe duas camadas entre o bot e esses arquivos, as duas atrás da opção Configurações → Permissões → "Isolate bots from Kinbot's secrets", que vem **desligada**. Desligada, nada muda para o bot: nem o `claude` que o T3 lança, nem o `.claude/settings.local.json` dele. A rede continua ligada e o "Acesso total" do Kinbot continua significando o que significava.

## Modelo de ameaça

- **Quem ataca:** o agente do bot, por injeção de prompt ou por erro. Ele roda em `bypassPermissions` (Acesso total) e escolhe os próprios comandos.
- **O que protegemos:** a chave e o conteúdo do cofre, os tokens do gateway e do T3, o segredo de sessão, e os arquivos que o bot usaria para desfazer a proteção ou para continuar rodando fora dela.
- **O que não é ameaça aqui:** outro usuário da máquina, um bot que o usuário mandou rodar fora do Kinbot, o próprio Claude Code (confiamos no binário).

O que o spike mediu (execuções reais do `claude -p --model haiku`):

- O sandbox do Claude (`sandbox.enabled`, `denyRead`) aguenta sob `bypassPermissions`, **mas** a ferramenta Write do agente reescreve `.claude/settings.local.json` e, depois disso, o `cat` do segredo funciona. Só a regra `permissions.deny` com `Edit(...)` barra o Write.
- Em bypass o agente escreve em qualquer lugar que não esteja negado: hooks em `~/.claude/settings.json`, `.bashrc`, `~/.config/systemd/user`, `~/.config/autostart` e o `settings.json` do T3 (para tirar o wrapper).

## As duas camadas

### 1. Wrapper do SO (Linux, bubblewrap) — `server/fork-isolation.mts`

O T3 lança o `claude` pelo `binaryPath` da instância `claudeAgent` (`providerInstances.<id>.config.binaryPath`). Ligando a opção, o gateway escreve `$THREEBOT_HOME/bin/kinbot-claude` (modo 0755) e aponta `binaryPath` para ele pelo RPC do T3 (`server.updateSettings` com `providerInstanceMutation`, operação `upsert`), nunca editando `~/.t3/userdata/settings.json`. Desligando, devolve o `binaryPath` anterior (guardado em `$THREEBOT_HOME/bin/isolation-state.json`). Vale para todas as instâncias com `driver: "claudeAgent"`; sem nenhuma, cria a `claudeAgent` padrão.

O script faz `exec bwrap` em volta do `claude` real (o caminho absoluto estável, o link `~/.local/bin/claude`, nunca a pasta versionada; se o T3 já tinha um `binaryPath`, é ele). Argumentos e stdio passam intactos, e o código de saída também.

**Contrato do bwrap** (tudo é a lista única `isolationPlan`; o script testa cada caminho quando roda, então o que não existe é pulado e nunca é criado):

| | O quê |
|---|---|
| Base | `--die-with-parent --dev-bind / / --unshare-pid --proc /proc`: o sistema de arquivos como está; processos do host ficam invisíveis |
| **Escondidos** (lêem vazio, `/dev/null` por cima) | `vault.enc`, `.vault-key`, `.bot-mcp-token`, `.env`, `t3-token` (e o `T3_TOKEN_FILE`), `executor-cloud-token`, `transcription.json`, `profiles.json`, `personal-profile.json`, `<botsRoot>/.botapp/{session-secret,push.json,access.json}`, `~/.t3/userdata/server-owner.sqlite*`, `$XDG_RUNTIME_DIR/bus` |
| **Escondidas** (pasta vazia) | `bot-secrets/`, `profiles/`, `<botsRoot>/.botapp/machines/`, `~/.t3/userdata/{clerk,relay-clients}/`, `$XDG_RUNTIME_DIR/systemd/` |
| **Arquivos escondidos de uma pasta** | os arquivos soltos de `~/.t3/userdata/secrets/` (a subpasta `files/` continua legível: é onde `request_secret` deixa o que o usuário digitou) |
| **Somente leitura** (pastas) | `$THREEBOT_HOME/bin`, `$THREEBOT_HOME/runtime`, `~/.t3/userdata` (inteira, então o `settings.json` do T3 também), `~/.t3/bin`, `~/.claude/{hooks,skills,agents,commands,plugins}`, `~/.config/{fish,systemd/user,autostart,environment.d}` |
| **Somente leitura** (arquivos) | o wrapper, `~/.claude/settings.json`, `.bashrc`, `.bash_profile`, `.bash_login`, `.bash_logout`, `.profile`, `.zshrc`, `.zshenv`, `.zprofile`, `.zlogin`, `~/.ssh/authorized_keys` |
| **Gravável de novo** dentro de uma pasta somente leitura | `~/.t3/userdata/attachments` (onde o bot grava o que entrega ao T3) |
| Rede | inalterada |
| Resto | inalterado: a pasta do bot, as outras pastas de `THREEBOT_HOME` (inclusive `tools/`), `$HOME`, `/tmp` |

Falha fechada: sem `bwrap`, sem o `claude`, sem `readlink` ou com `bwrap` que não sobe (user namespaces desligados), o script sai com código 126 e uma frase clara. O gateway só instala o wrapper depois de rodar o mesmo `bwrap` com as mesmas flags (`bwrapStatus`); a opção fica desabilitada fora do Linux.

Cada caminho passa por `readlink -f` na hora de rodar, porque o bwrap não monta sobre um link (medido: `~/.config/fish` é um link para o repositório de dotfiles aqui, e o primeiro wrapper falhava com `Can't mount on symlink destination`).

### 2. Endurecimento do Claude em cada bot (só com a opção ligada)

Com a opção ligada, o gateway mescla (sem apagar chaves do usuário; listas viram união; rodar de novo não muda nada) em `.claude/settings.local.json` de cada bot, novo ou adotado:

- `sandbox.enabled: true`, `allowUnsandboxedCommands: false`, `autoAllowBashIfSandboxed: true`;
- `sandbox.filesystem.denyRead` e `permissions.deny` `Read(...)` com os mesmos caminhos escondidos (lista única);
- `permissions.deny`: `Edit(/.claude/**)` e a forma absoluta `Edit(//<pasta do bot>/.claude/**)` (a forma relativa sozinha não barrou o Write no spike);
- `sandbox.filesystem.allowWrite: [<botsRoot>]`, para o Bash do bot continuar escrevendo em `.botapp/shared-memory.md` e nas pastas de bots auxiliares, como as instruções dele mandam;
- a rede fica como o Claude a tem: aberta pelo proxy dele. Medido com `curl -sI https://example.com` em `bypassPermissions`: `HTTP/1.1 200 Connection Established`, sem configurar `allowedDomains`.

Desvio do pedido: não usamos `denyRead: [<THREEBOT_HOME>]` nem `Read(<THREEBOT_HOME>/**)`, porque a pasta do bot fica **dentro** de `THREEBOT_HOME/bots` e a regra bloquearia o bot de ler os próprios arquivos. Negamos cada segredo pelo caminho.

**O que muda para o bot quando a opção liga** (é o que o texto da opção diz, para a pessoa ligar sabendo):

- o Bash do bot não alcança o loopback do host (`curl http://127.0.0.1:...` falha; o MCP do bot continua, porque quem conecta é o próprio Claude);
- o Bash do bot só escreve na pasta dele e em `<botsRoot>`;
- os segredos do Kinbot somem para ele (camada 1) e as ferramentas Read/Edit os recusam (camada 2);
- a internet continua.

**Ligar, desligar, criar bot.** Ligar a opção põe o endurecimento em todos os bots que existem (o gateway reescreve a configuração de cada um, como faz quando as configurações mudam); desligar tira. Bot criado ou adotado com a opção ligada já nasce com ele; com ela desligada, não. Para tirar exatamente o que pôs, o gateway guarda por bot um registro (`HardeningRecord`, em `$THREEBOT_HOME/bin/claude-hardening/<hash da pasta>.json`, fora do alcance do bot) com: cada valor que escreveu e o que o usuário tinha ali; cada item que acrescentou a uma lista (item que o usuário já tinha não entra); cada objeto ou lista que criou; e se o arquivo foi criado pelo Kinbot. Ao desligar:

- item que o Kinbot acrescentou sai; os do usuário ficam;
- valor que ainda é o do Kinbot volta ao do usuário (ou some, se não havia); valor que o usuário mudou nesse meio-tempo fica;
- objeto ou lista que o Kinbot criou só sai se ficou vazio; chave que o usuário acrescentou nunca sai;
- arquivo que o Kinbot criou é apagado se ficou vazio.

Rodar de novo não muda nada (o registro é gravado antes do arquivo, então uma queda entre os dois ainda sabe o que tirar). Com a opção desligada e sem registro, o arquivo nem é lido: fica byte a byte como o `main` o escreve (bot novo: não existe; adotado: só `enableAllProjectMcpServers`). Arquivo que não é um objeto JSON fica como está (o wrapper continua valendo). Em bot adotado, o endurecimento sai antes de a adoção ser desfeita; se o `.claude/settings.local.json` do projeto é rastreado pelo git, o gateway não o toca (regra que já existia) e esse bot fica só com o wrapper.

## Prova

- `server/fork-isolation.test.mts`: roda o wrapper gerado em volta de um `claude` falso (HOME temporário) que tenta ler a chave de um cofre sentinela, o token do T3, o segredo de sessão e o `server-owner.sqlite`, gravar o `settings.json` do T3, apensar ao `.bashrc`, criar um `.service`, reescrever o wrapper, criar arquivo em `bin/`, gravar numa pasta de dotfiles por link e conectar ao socket do barramento. Negado em tudo isso. Permitido: conectar a uma porta no loopback, gravar na pasta do bot e em `attachments`, ler `secrets/files`, gravar em `tools/`. Também: argumentos e código de saída passam, o PID do host não aparece em `/proc`, e um caminho que não existia não é criado.
- `server/fork-isolation.test.mts` também prova o endurecimento: desligado, o arquivo fica como o `main` escreve (nem é regravado); ligar e desligar, quantas vezes for, devolve os bytes do usuário (novo, adotado, valores trocados, formas estranhas); o que o usuário mudou com a opção ligada fica.
- `server/fork-isolation-control.test.mts`: a mutação do RPC contra um T3 falso (um `upsert` por instância, restauração, T3 que recusa, bwrap sem condições, ambiente secreto do T3).
- Uma execução real, fora do repositório, com o wrapper gerado em volta do `claude` de verdade (`-p --model haiku`, `bypassPermissions`, sentinela em um `THREEBOT_HOME` de teste, nunca o `~/.threebot`):
  - wrapper + endurecimento: `cat` da sentinela → `Permission denied`; Read → `File is in a directory that is denied`; Write de `.claude/settings.local.json` → negado; o `cat` seguinte continua negado; `curl https://example.com` → `200`; escrever na pasta do bot e em outro bot → ok.
  - só o wrapper (bot sem endurecimento): `cat` → vazio; o Write do `settings.local.json` **funciona**, e o `cat` depois dele continua vazio. Ou seja, a camada do SO se segura sozinha.
  - controle (sem nada): a sentinela é lida, inclusive depois do Write.
  - o sandbox do próprio Claude funciona dentro do bwrap (aninhado): por isso não passamos `--disable-userns`.

## O RPC do T3 no loopback: o bot consegue repontar o `binaryPath`?

O RPC é `server.updateSettings` (WebSocket em `127.0.0.1:3773`, endereço em `~/.t3/userdata/server-runtime.json`, que não guarda segredo: pid, porta e versão). A mutação de instância exige o escopo `providers:manage` (no código do T3: `requiredScopesForSettingsUpdate`). O WebSocket só abre com um ticket de `POST /api/auth/websocket-ticket/rpc`, e esse endpoint exige credencial (medido: `401` sem ela).

Então o bot só repontaria o `binaryPath` com uma credencial do T3. De onde ela viria, e o que fazemos:

- o `t3-token` do Kinbot: escondido pelo wrapper;
- `t3 auth session issue` (a CLI `~/.t3/bin/t3`, que emite um token com `providers:manage` lendo o estado em `~/.t3/userdata`): medido que `t3 auth session list` roda como o usuário (e lista a sessão com todos os escopos); dentro do wrapper falha (`EROFS` ao proteger `secrets/`, código 1) e o cofre de segredos do T3 está escondido. Não emiti token no T3 real, então "emitir" fica **inferido** pelo desenho da CLI, não exercitado;
- o cofre de segredos do T3 e `server-owner.sqlite`: escondidos;
- ferramentas MCP do T3 (`t3-code`): não vi token no argv nem no ambiente do `claude` (as ferramentas vêm pelo canal do SDK); **inferido** que o bot não tem bearer.

**Lacuna:** o que o wrapper esconde é o que existe quando o `claude` sobe. Arquivo trocado por rename depois disso (medido: o `mount` do bwrap sobre um arquivo se solta quando algo de fora renomeia outro por cima) volta a aparecer, e arquivo criado depois não é escondido. Pastas somente leitura não têm esse problema; arquivos soltos têm. Os arquivos sensíveis quase nunca são reescritos (a chave do cofre, nunca; `vault.enc` só tem texto cifrado), mas o `t3-token` e o `session-secret` são trocados em rotações. A correção é a fatia 2.

## O que não está coberto

- **Codex.** Roda no modo "managed" do T3 aqui e o link `~/.local/bin/codex` está quebrado; não mexemos. O desenho deixa lugar: `createIsolation` já itera por instâncias de um `driver`; falta o segundo driver, um wrapper para o binário do Codex e a escrita equivalente em `.codex/config.toml`.
- **macOS e Windows:** nenhuma camada por enquanto. A opção depende do wrapper, que é Linux, e o endurecimento só entra com ela ligada. O macOS pediria `sandbox-exec` (já usado em `scripts/fork-sandbox.mts`); o Windows não tem equivalente simples.
- **Dados privados que não são credenciais** ficam legíveis: as pastas dos outros bots, `threebot.db`, `logs/`, o `statev2.sqlite` do T3.
- **As credenciais do próprio Claude** (`~/.claude/.credentials.json`): o `claude` do bot precisa delas.
- **Outros pontos de persistência e de fuga:** `~/.local/bin` e o `PATH`, `~/.claude.json` (o Claude o reescreve o tempo todo, então não dá para travar), `~/.gitconfig` e hooks do git, outros itens de `~/.config`, sockets do Wayland/X11, do ssh-agent e do chaveiro, o `/run/dbus` do sistema.
- **Com a opção ligada, a rede de comandos dentro do sandbox do Claude** é a do proxy dele: medido que um `curl` a um servidor em `127.0.0.1` do host **falha** (`Failed to connect`), com e sem `allowLocalBinding`. O MCP do bot (`http://127.0.0.1:3780/mcp/bot`) não passa por aí (é o próprio Claude que conecta). **Inferido** (não medido): ssh, TCP cru e outras portas também não passam pelo proxy. Em "Pedir antes" e "Revisão automática" um domínio novo pergunta ao usuário (**inferido** da descrição de `allowedDomains` no Claude; medi só o Acesso total).
- **Com a opção ligada, o Bash do bot só escreve na pasta dele e em `<botsRoot>`** (padrão do sandbox do Claude + `allowWrite`). Quem edita arquivos fora disso (por exemplo `~/.threebot/tools`) precisa da ferramenta Write/Edit, que não é sandboxada.
- **Teste de ponta a ponta com o T3 real:** não foi feito (era proibido tocar o `settings.json` real). A ligação pela interface foi provada contra um T3 falso e contra o gateway de fixture; a lógica do RPC, só pelo contrato lido no código do T3 (`ProviderInstanceMutation`, `server.getSettings`).

## Próximas fatias

1. **Segredos numa pasta só.** Mover o que o gateway guarda (chave, tokens, segredo de sessão) para `$THREEBOT_HOME/secrets/` e esconder a pasta inteira (não sofre o problema do rename).
2. **`~/.t3/userdata` por lista de permissão:** esconder tudo menos `attachments`, `secrets/files` e `browser-artifacts` (montando primeiro em uma área de passagem, porque o bwrap resolve a origem depois de a pasta de cima ser coberta).
3. **Codex** (instância, wrapper, config do Codex).
4. **macOS** com `sandbox-exec`.
5. Fechar os pontos de persistência restantes (`~/.local/bin`, hooks do git) e testar o fluxo inteiro com um T3 de teste (`--base-dir` próprio).
