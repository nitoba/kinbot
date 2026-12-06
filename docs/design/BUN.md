# Servidor no Bun (entrega 0.5)

Plano para trocar o runtime do gateway de Node para Bun. Parte da decisão em `PLAN.md` ("Decisões tomadas") e do que o código mostra hoje. O que ainda não foi medido ou decidido está marcado como **Em aberto**, no fim.

## Ponto de partida

- O gateway é `server/gateway.mts`, rodando como TypeScript puro (type stripping do Node 22.18+). Bun é só tooling: `bun install`, `bun check`, `bun fmt`, instalador e atualizador.
- Medido em 2026-12-04 com Bun 1.4.5: 543/545 testes do servidor e 29/30 de fixture passam no Bun. As 3 falhas são a prova de permissões (`--permission` do Node), que o Bun não tem.
- Também medido nesta branch: `process.features.typescript` vale `"transform"` no Bun (os shims `gateway.mjs` e `cli.mjs` passam), `node:sqlite` existe (`server/db.mts` abre um banco em memória), e `server/profiles.test.mts` passa inteiro com `bun test`, subindo gateways filhos também em Bun.

## Onde o servidor depende do Node

| Onde | Dependência | O que vira |
|---|---|---|
| `server/profiles.mts` (spawn do filho de perfis) e `server/gateway.mts` (`process.connected`, `process.once("disconnect")`) | `stdio: [..., "ipc"]` do Node: o filho só usa o canal como cordão de vida (não há `process.send` nem `on("message")` em lugar nenhum) | Canal JSON por linhas no fd 3, `server/fork-ipc.mts`. **Fatia 1, pronta.** |
| `server/profiles.mts` (`spawn(process.execPath, [gateway])`), `server/release.mts` (`startUpdater`), `server/gateway.mts` (`command: process.execPath` do bridge MCP do Antigravity) | `process.execPath`: já é "o runtime que me roda". Sob Bun vira o `bun` | O spawn do filho de perfis e o `startUpdater` ficam em `process.execPath` (rodam agora, não ficam gravados). O `command` do bridge do Antigravity grava `stableRuntime(currentRuntime())`, o caminho do PATH e não a pasta versionada. **Fatia 2, pronta.** O arquivo (`mcp_config.json`) é reescrito no próximo sync, porque o comando muda. |
| `server/service.mts` (`stableNode`, `serviceSpec({ node })`, `launchdPlist`, `systemdUnit`, `windowsRunnerScript`) | Procura `node`/`node.exe` no PATH que seja o mesmo binário de `process.execPath`, para o caminho não apontar para a pasta versionada do Homebrew ou do nvm. O caminho vai escrito no plist, na unit e no `.cmd` | `stableRuntime()` (`server/fork-runtime.mts`) com os nomes `bun`/`bun.exe`; `serviceSpec` recebe o runtime. O Bun instalado pelo instalador oficial fica em `~/.bun/bin/bun` (já estável); o do Homebrew passa pela mesma busca no PATH. **Fatia 2, pronta.** |
| `server/cli.mts` (`update`, `service restart`) | `update` só troca o link `current` e chama `restartService`. Não reescreve unit, plist nem `.cmd` | Quem muda de runtime precisa reescrever o arquivo do serviço. Ver "Migração". |
| `server/cli.mjs`, `server/gateway.mjs` | Checam `process.features.typescript` e mostram "needs Node.js 22.18" | Passam no Bun como estão. A mensagem de erro some na virada. |
| `server/db.mts` | `node:sqlite` (`DatabaseSync`) | Funciona no Bun 1.4.5. Fica. |
| `install.sh`, `install.ps1` | Exigem Node 22.18+ **e** Bun (Bun instala as dependências do servidor). O wrapper `~/.local/bin/kinbot` (e `threebot`) é `exec "$NODE" .../current/server/cli.mjs` | Pedem o runtime que roda o gateway: Node por padrão, Bun com `--runtime bun` ou `KINBOT_RUNTIME=bun`. O Node só é exigido quando é o runtime; o Bun continua exigido para instalar as dependências nos dois casos. Wrapper com `exec "$BUN"` quando o Bun é o escolhido. **Fatia 5, pronta.** |
| `package.json` (`start`: `node --env-file-if-exists=.env server/gateway.mjs`), `engines` em `package.json` e `server/package.json` | Flags e versão do Node | `bun server/gateway.mjs`; `engines.bun`. Bun lê `.env` sozinho. |
| `server/release.mts` (`installRelease`, `startUpdater`) | `installRelease` já roda `bun install --frozen-lockfile --production` com `bun` do PATH. `startUpdater` relança com `process.execPath` | `installRelease`: nada. `startUpdater` monta o comando em `server/fork-updater.mts` (`updaterCommand`): o runtime do gateway com as flags dele (`--no-env-file` no Bun). **Fatia 5, pronta.** |
| `windows/launcher/main.go` (`runtime\node.exe`), `windows/build-bundle.ps1`, `windows/installer.iss` (`taskkill ... IMAGENAME eq node.exe`), `windows/README.*`, `.github/workflows/release.yml` e `windows-launcher.yml` (Node 24.22.3 fixado, copiado para o bundle) | O bundle do Windows leva o `node.exe` e o launcher o executa | `runtime\bun.exe`, filtro `bun.exe` no instalador, Bun fixado no workflow. |
| `scripts/fixture.mts`, `scripts/fixture.test.mts` | O gateway do fixture roda com `node --permission --allow-fs-read=... --allow-fs-write=...`; o teste "gateway permissions deny writes and reads outside fixture and deny subprocesses" prova que ele não lê, não escreve fora da pasta e não cria processos. No macOS o fixture usa `sandbox-exec` (`macSandboxProfile`) | Sandbox do sistema sob Bun: `bubblewrap` no Linux (`scripts/fork-sandbox.mts`), o `sandbox-exec` que já existia no macOS; Windows fica com o `--permission` do Node. **Fatia 4, pronta.** |
| `server/executor-gateway.test.mts` | `spawn(process.execPath, ['--import', guard.mjs, gateway.mts])` (o guard limita o `fetch` ao loopback) | `preloadFlag(currentRuntime())` (`--import` no Node, `--preload` no Bun). **Fatia 3, pronta.** |
| `server/gateway.mts` (`PORT=0`: `anyPort` é um `net.Server` que o servidor HTTP assume com `server.listen(anyPort)`) | No Bun o `listen(netServer)` aceita as conexões no SO e nunca as entrega ao servidor HTTP: toda requisição trava (medido; é o que o fixture usa) | `listenOnHeld` (`server/fork-listen.mts`): no Bun o listener encaminha cada `connection` ao servidor HTTP (o `upgrade` do WebSocket passa); no Node continua o `listen(anyPort)` de sempre. **Fatia 3, pronta.** |
| `scripts/check.mts`, `.github/workflows/check.yml` | `node --test` (com `--test-timeout`) e `setup-node` em 3 ambientes | Segundo passe com `bun test` (`--timeout=120000`), `bun run check:bun` e o job `bun` do CI, até o Bun ficar estável. **Fatia 3, pronta.** |
| `server/harness-bridge.mts` | `command: options.command ?? "node"` | O gateway passa o caminho estável do runtime que o roda (fatia 2); `kinbot bridge install` passa o runtime pedido por `--runtime`/`KINBOT_RUNTIME` e, sem nada, continua gravando `"node"`. Trocar o padrão na virada. |

Não depende do runtime: `git` e `tailscale`/`cloudflared`/`t3` (executáveis do sistema), `systemctl`/`launchctl`/`powershell` (serviço), `ps` (`cli.mts` confere que o PID é um `server/(gateway|cli).m[jt]s`, vale para os dois).

## Fatia 1: filho de perfis sem IPC do Node (feita)

`server/fork-ipc.mts`. O pai sobe o filho com `stdio: ["ignore", "inherit", "inherit", "pipe"]`. O pipe extra é o fd 3 do filho. Os dois lados falam JSON por linhas (`send`, `message`, `disconnect`, `malformed`), em ordem.

- **O que o gateway usa:** o cordão de vida. `disconnect()` do pai, ou a morte do pai por qualquer motivo (o kernel fecha o fd), faz o filho receber `disconnect` e chamar `stopGateway`. Sem canal (rodado à mão com `THREEBOT_PROFILE_ID`), o filho sai com 0, como com `!process.connected`.
- **Filho:** no Node, `net.Socket({ fd: 3 })`. No Bun isso falha ("Socket is closed", medido), então usa `fs.createReadStream`/`createWriteStream` sobre o fd. As quatro combinações pai/filho Node/Bun funcionam (medido).
- **Pai:** `child.stdio[3]` (um `Socket` nos dois runtimes).
- **Não implementado de propósito:** reconexão e confirmação. Nada envia mensagens hoje; o canal existe para o que vier depois.

## Fatia 2: runtime escolhido num lugar só (feita)

`server/fork-runtime.mts`. Sem nada configurado, unit, plist, `.cmd` e todo comando lançado são byte a byte os de antes (Node); os testes de `fork-runtime.test.mts` fixam os três arquivos.

- **Escolha:** `kinbot up`, `kinbot service install` e `kinbot bridge install` aceitam `--runtime node|bun`; sem a opção vale `KINBOT_RUNTIME` (também lido de `THREEBOT_HOME/.env`, como as outras variáveis do CLI); sem nenhum dos dois, Node. Valor desconhecido (`deno`, `--runtime` sem valor, `--no-runtime`) é recusado com mensagem, antes de escrever qualquer coisa. Maiúsculas e espaços são aceitos (`Bun`). `kinbot service install --runtime node` reescreve o arquivo com Node: é a volta da "Migração".
- **`stableRuntime(name)`:** se `name` é o runtime que roda o CLI, o mesmo que `stableNode` fazia (a entrada do PATH que aponta para o mesmo binário, senão `process.execPath`). Se é o outro, o primeiro `name`/`name.exe` do PATH que não seja o binário do próprio processo (o Bun põe num PATH temporário um `node` que é link para ele mesmo; esse não vale), depois `$BUN_INSTALL/bin/bun` (padrão `~/.bun/bin/bun`). Sem achar, erro com a instrução de instalar; nunca devolve o outro runtime. `stableNode` saiu de `service.mts`.
- **`serviceSpec`:** recebe `runtime` (padrão `"node"`) e `bin` (o caminho; antes `node`) e devolve também `args`. O diretório do `bin` vai primeiro no PATH do serviço.
- **Flags:** unit, plist e `.cmd` não passavam nenhuma flag do Node (nem `--env-file-if-exists`, que só existe no `start` do `package.json`), então não há o que trocar. O Bun precisa de uma: `--no-env-file`. Sem ela o Bun carrega `.env`, `.env.local` e `.env.<NODE_ENV>` do diretório de trabalho do serviço (`THREEBOT_HOME`), o que o Node nunca fez; o CLI já lê `THREEBOT_HOME/.env` sozinho. O `--import` só aparece em testes (fatia 3) e o Bun o aceita como alias de `--preload`.
- **Consultar o serviço** (`status`, `restart`, `update`, `rollback`) usa o runtime que roda o CLI: só procura a unit, não escreve. Assim o CLI sob Bun não exige um Node no PATH.
- **Exemplo (Linux, `kinbot service install --runtime bun`):**

```ini
[Service]
ExecStart=/home/me/.bun/bin/bun --no-env-file /home/me/.threebot/runtime/current/server/cli.mjs serve
WorkingDirectory=/home/me/.threebot
Environment=PATH=/home/me/.bun/bin:<o seu PATH>:/usr/local/bin:/usr/bin:/bin
```

  No plist, `ProgramArguments` é `<bun>`, `--no-env-file`, `<cli.mjs>`, `serve`. No `.cmd`: `"C:\Users\me\.bun\bin\bun.exe" "--no-env-file" "<cli.mjs>" serve >> "<log>" 2>&1`.

## Fatia 3: testes nos dois runtimes (feita)

Um comando para cada runtime, na raiz: `bun run check` (Node, o portão de sempre) e `bun run check:bun` (`node scripts/check.mts bun`: `bun test --timeout=120000` nos `server/*.test.mts`, depois em `scripts/fixture.test.mts`). A parte `bun` está em `all`: `bun run check` roda os dois runtimes, porque o merge depende da checagem local.

- **Medido (2026-12-06, Linux, 4 GB de teto):** suíte do servidor sob `bun test` com 20 s: 737 passam, 0 falham, 0 puladas (77 arquivos; a primeira rodada, antes dos ajustes abaixo, dava 732 e 2 falhas). Fixture (`scripts/fixture.test.mts`): 46 passam, 3 puladas, 0 falham, 54 s. O mesmo resultado no Bun 1.4.4 e no 1.4.5. No Node o fixture passa 47 e pula 2 (as duas do macOS).
- **O que falhava sob Bun, e por quê:** (1) as duas de `avatar-images.test.mts` ("gateway upload persists through restart…" e "notification images come from the drawn avatar…") e os outros 43 do fixture, porque `gatewayInvocation` lançava "Use Node >= 22.13 with --permission support." Sem `--permission`, o gateway do fixture agora sobe sem sandbox sob Bun. (2) Com isso o gateway subia mas não respondia: o `PORT=0` do fixture usa `server.listen(netServer)`, que o Bun não implementa (ver a tabela). Corrigido com `listenOnHeld`. Não eram as "3 falhas" da prova de permissões do plano, que eram uma só.
- **O que fica pulado no Bun, para a fatia 4:** só "gateway permissions deny writes and reads outside fixture and deny subprocesses" (`scripts/fixture.test.mts`). O Bun não tem `--permission`; com `FIXTURE_ISOLATION === 'none'` a prova de leitura, escrita e subprocessos não tem o que provar. Os dois testes de Vault que dependem de `sandbox-exec` (`real Vault contact…`, `repeatable Vault values…`) já eram só do macOS e continuam assim.
- **O que muda no fixture sob Bun:** o gateway roda com a lista de variáveis do `gatewayInvocation` e a pasta descartável como `HOME`, mas sem limite de leitura, escrita ou processos. É só o `bun test`; o portão do Node continua provando o isolamento. A fatia 4 troca isso por `bubblewrap`/`sandbox-exec`.
- **`--import`:** `preloadFlag(runtime)` (`server/fork-runtime.mts`). O Bun já aceitava `--import`, mas a flag certa é `--preload`.
- **Timeout:** o `bun test` para um teste em 5 s. "profile CLI and managed gateways…" leva 4,8 s sozinho no Bun (6 rodadas, 4,81 a 4,84 s), então qualquer carga o derruba. O passe `bun` usa `--timeout=120000`, o mesmo limite do `node --test`.
- **Bun fixo:** continua o 1.4.4 (CI, `packageManager`), que é também o mínimo medido: o passe `bun` dá o mesmo resultado no 1.4.4 e no 1.4.5. O job `bun` de `.github/workflows/check.yml` usa o 1.4.4 e só no Ubuntu (o Windows e o fd 3 seguem sem medida).
- **`.env` do filho de perfis:** sim, `--no-env-file` sob Bun. O filho herda o diretório de trabalho do gateway (a `THREEBOT_HOME` do serviço) e o Bun leria `.env.local` e `.env.<NODE_ENV>` de lá, coisa que o Node nunca fez e que o CLI e o gateway não leem. `spawn(process.execPath, [...runtimeArgs(currentRuntime()), gateway])`; no Node a lista é vazia, como antes. O teste de `fork-runtime.test.mts` prova a diferença (sem a flag o Bun lê o `.env.local`, com ela não).
- **`check:bun` entra no `check`?** Sim, já nesta fatia: não há falha sob Bun, custa 74 s a mais, e sem CI é a checagem local que pega o Bun quebrando.

## Fatia 4: prova de isolamento por sandbox do sistema (feita)

O escopo é a prova do **fixture** (o gateway de teste não sai da pasta dele), não o isolamento dos bots de quem usa o Kinbot, que é outro desenho, ainda não decidido. O gateway em produção roda como antes.

`scripts/fork-sandbox.mts` monta o comando; `FIXTURE_ISOLATION` (`scripts/fixture.mts`) escolhe quem isola:

| Onde | Isolamento | Contrato de arquivos |
|---|---|---|
| Node, Linux e Windows | `--permission` (como antes) | o de baixo |
| Bun, Linux | `linux-sandbox`: bubblewrap + filtro seccomp | o de baixo |
| Node e Bun, macOS | `macos-sandbox`: `sandbox-exec` (o perfil `macSandboxProfile`, que já existia) | o de baixo, mais rede só em `localhost` |
| Bun, Windows | nenhum (`none`): a prova **pula**, com o motivo; a do Node vale | não há equivalente |

**O contrato (o mesmo do `--permission` que o fixture passava):** lê só `server/`, `shared/`, `web/dist` e a pasta descartável do fixture; escreve só na pasta descartável; não cria processo (exceto o `git` do cenário `adopt`, como o `--allow-child-process`); rede como o fixture precisa (o gateway escuta em `127.0.0.1` e fala com o T3 de mentira em `127.0.0.1`).

**Como o bubblewrap monta isso** (`bwrapInvocation`): um sistema de arquivos novo, `/` só de leitura, com `/usr` e os links `/lib*`, `/bin`, `/sbin` (as bibliotecas que o carregador do SO lê, e o `git` do `adopt`), o arquivo do executável do runtime, `server/`, `shared/` e `web/dist` só de leitura, e a pasta descartável gravável. `/proc` e `/dev` são os do próprio sandbox. Namespaces de usuário, PID, IPC e UTS próprios, sem permissão de criar outro namespace de usuário, e `--die-with-parent`. O resto do disco (`/home`, `/etc`, `/tmp` do usuário, a pasta de teste de fora) não existe lá dentro: a leitura e a escrita fora dão `ENOENT`, e escrever num lugar só de leitura dá `EROFS`.

**Subprocessos: o bubblewrap sozinho não nega `exec`.** Ele carrega o filtro seccomp um instante antes do seu próprio `execve` do comando, então um filtro que negasse `execve` negaria também a subida do gateway. O filtro (`noSubprocessFilter`, classic BPF montado em TypeScript, sem libseccomp) nega **criar** processo: `fork` e `vfork` dão `EPERM`; `clone` dá `EPERM` salvo com `CLONE_THREAD` (threads funcionam); `clone3` dá `ENOSYS`, porque os flags dele ficam atrás de um ponteiro que o filtro não lê, e a libc volta ao `clone`. Chamada de outra arquitetura (32 bits no x86-64, x32) mata o processo. Qualquer `spawn`, `exec*` do Node e `Bun.spawn` falham com `EPERM`. O que o filtro **não** nega é o `execve` do próprio processo, que o troca por outro programa dentro do mesmo sandbox: não é subprocesso e não ganha nada que o sandbox não deixe. x86-64 e arm64; em outra arquitetura o sandbox não existe (cai no caso "sem bwrap", abaixo). O filtro vai para o bwrap pelo fd 3: um `/bin/sh -c 'exec "$@" 3<arquivo'` vira o bwrap, então quem faz `spawn`, `kill` e espera a saída lida com um processo comum. O arquivo fica numa pasta `0700` fora da pasta descartável (o gateway pode escrever lá dentro, e um filtro adulterado valeria no próximo reinício), apagada na saída do processo.

**Como o teste prova cada parte, nos dois runtimes** (`gateway permissions deny…`, em `scripts/fixture.test.mts`, o mesmo código; a diferença é só quais códigos de erro valem): (1) antes de tudo lê o arquivo-sentinela com o mesmo runtime **sem** sandbox, então a negação lá dentro é do sandbox e não de um caminho que não existe; (2) o gateway sandboxado escreve dentro da pasta (e o arquivo está lá fora depois); (3) escrever e ler o sentinela de fora dão `ERR_ACCESS_DENIED` no Node e `ENOENT` no bubblewrap, e o sentinela fica intacto; (4) escrever em `server/`, que ele pode ler, dá `ERR_ACCESS_DENIED` / `EROFS`, e o arquivo de prova não existe depois; (5) `spawn` dá erro (`ERR_ACCESS_DENIED` no Node, `EPERM` sob o filtro). `scripts/fork-sandbox.test.mts` prova o bubblewrap com o runtime que roda o teste (Node **e** Bun) e mais: lê o filtro como o kernel faz (x64 e arm64: `fork`, `vfork`, `clone` com e sem `CLONE_THREAD`, `clone3`, `execve`, outra arquitetura), threads rodam (`Worker`), só os processos do próprio sandbox aparecem em `/proc`, `/etc/passwd` e a home não existem, `/` e `/usr` são só de leitura, a rede de `127.0.0.1` do host é alcançada, com subprocessos liberados (o `adopt`) um `spawn` roda, e matar o bwrap não deixa nada vivo.

**O `--permission` do Node no Linux continua** (decidido): o sandbox não prova *estritamente* mais. Lê mais (todo o `/usr`, as bibliotecas do SO, onde o `--permission` só lista as pastas do fixture), não nega o `execve` do próprio processo e não limita a rede (o Node 24 também não: `--allow-net` ainda não existe lá). Ganha o que o modelo do Node não dá: nega o `fsync` (por isso o Vault durável só rodava no macOS) e vê só os processos do próprio sandbox. Por isso o teste do Vault durável (`real Vault contact…`) roda agora também sob Bun no Linux, e o gate do Node fica como era.

**Sem `bwrap` (ou sem poder usá-lo)** em Linux sob Bun, por exemplo sem pacote, ou Ubuntu 24.04 com `kernel.apparmor_restrict_unprivileged_userns=1`: decidido que o resto do fixture **continua** (gateway sem limite, como na fatia 3, com um aviso no `stderr` que diz como instalar), e a prova **falha** com a mesma mensagem, nunca passa nem pula. A checagem usa os mesmos flags do fixture (`bwrapStatus`), então "instalado mas não consegue subir" também é detectado. Os testes de `scripts/fork-sandbox.test.mts` que precisam do bwrap falham do mesmo jeito. Quem só quer rodar o `bun test` do resto do fixture numa máquina sem bwrap vê um teste vermelho com a instrução, não um verde falso.

**macOS:** o `sandbox-exec` com o perfil que já existia no Node passa a valer também sob Bun (o perfil usa `process.execPath`, que agora é o `bun`). Não rodei aqui, e o Bun pode precisar de uma leitura que o Node não precisa: se o gateway do fixture não subir no macOS sob Bun, é aí que se olha (a mensagem do gateway sai no `logs` do fixture).

**Parada do gateway:** o bubblewrap não repassa o `SIGTERM` ao comando; matar o `bwrap` mata o gateway com `SIGKILL` (`--die-with-parent`). O fixture não depende de parada limpa (todo o fixture passa assim), mas o gateway sandboxado não roda o `stopGateway` no fim.

**Medido (2026-12-06, Linux, 4 GB de teto, Bun 1.4.5, Node 24.22.1):** `scripts/fixture.test.mts` + `scripts/fork-sandbox.test.mts` sob Bun: 58 passam, 1 pulada (o Vault repetível, só do macOS), 0 falham, 54,7 s (antes, sem sandbox: 46 passam, 3 puladas, 54 s). Sob Node: 57 passam, 2 puladas (as duas do macOS), 0 falham, 68 s (igual a antes, mais os 10 testes novos). A prova negada sem sandbox: sem `bwrap` no PATH ela falha com a instrução; sem o filtro (`--seccomp` tirado) falha no `spawn`; com `/tmp` visível falha na escrita fora.

## Fatia 5: instaladores e atualizador (feita)

Sem nada escolhido, o que os dois instaladores escrevem e dizem é o de antes, byte a byte; `server/fork-installers.test.mts` roda o `install.sh` de verdade e compara o wrapper e a saída com o texto de antes.

- **Escolha:** `install.sh` aceita `--runtime node|bun` (`curl … | sh -s -- --runtime bun`) ou `KINBOT_RUNTIME`; `install.ps1` só `KINBOT_RUNTIME` (`$env:KINBOT_RUNTIME = "bun"; irm … | iex`), porque o `iex` não passa argumentos. A opção ganha da variável. Maiúsculas e espaços são aceitos. Valor desconhecido, `--runtime` sem valor e argumento desconhecido são recusados com mensagem, antes de escrever qualquer coisa. Sem nada escolhido, vale o runtime que o wrapper já instalado tem (rodar o instalador de novo mantém o Bun), senão Node. `--runtime node` é a volta.
- **O que cada runtime exige:** Node (o padrão): Node 22.18+ e Bun, como antes, com as mesmas mensagens. Bun: só o Bun, 1.4.4 ou mais novo (o mínimo medido, ver "Bun fixo"), sem Node na máquina. O Bun roda `bun install` do servidor nos dois casos, porque o release só traz `server/bun.lock`; ver "Em aberto".
- **Wrapper:** o caminho do runtime é o de `command -v` (a entrada do PATH, nunca a pasta versionada do Homebrew), o mesmo que `stableRuntime` devolve. Com Bun, ele roda o CLI com `--no-env-file` (sem a flag o Bun leria os `.env*` da pasta onde o comando for digitado, o que o Node nunca fez) e exporta `KINBOT_RUNTIME=bun`, a menos que o shell já defina a variável. Exemplo (Linux, `install.sh --runtime bun`):

```sh
#!/bin/sh
# Written by the Kinbot installer: runs the installed version.
THREEBOT_HOME="${THREEBOT_HOME:-/home/me/.threebot}" KINBOT_RUNTIME="${KINBOT_RUNTIME:-bun}" exec "/home/me/.bun/bin/bun" --no-env-file "/home/me/.threebot/runtime/current/server/cli.mjs" "$@"
```

  No Windows, o `.cmd` ganha `if not defined KINBOT_RUNTIME set KINBOT_RUNTIME=bun` e a linha de execução vira `"<bun.exe>" --no-env-file "%THREEBOT_HOME%\runtime\current\server\cli.mjs" %*`.
- **Como a escolha persiste:** `KINBOT_RUNTIME` vem do wrapper, então `kinbot up`, `kinbot service install` e `kinbot bridge install` escrevem o serviço e a ponte do Antigravity com Bun sem `--runtime` (o `--runtime` do comando ainda ganha). `kinbot update` e o relançamento do atualizador não escrevem o arquivo do serviço (só trocam `current` e reiniciam), então a unit, o plist ou o `.cmd` seguem com o runtime que tinham, e a nova versão sobe nele. Quem volta o serviço para Node com `kinbot service install --runtime node` precisa também de `install.sh --runtime node`, senão o próximo `kinbot up` pede Bun de novo.
- **Atualizador:** `startUpdater` relança com `process.execPath`, e isso continua certo sob um gateway Bun: é o `bun` que roda o gateway (o teste de `fork-updater.test.mts` roda o comando e confere que o filho é o runtime do pai, nos dois runtimes). Ele não vira `stableRuntime` porque o comando roda agora e não fica gravado. A única mudança é a flag `--no-env-file` sob Bun, para o atualizador não ler os `.env*` da pasta do serviço, como já faz o filho de perfis (fatia 3). O comando saiu para `updaterCommand` (`server/fork-updater.mts`) para poder ser testado; no Node ele é o mesmo de antes (golden).
- **Sem teste aqui:** o `install.ps1` (não há PowerShell: os testes fixam o texto do launcher que ele escreve sem escolha e conferem que o tratamento do runtime está lá), e o `install.sh` no macOS (`shasum`/`sed` do BSD; usa só os mesmos comandos de antes mais `tr` e `grep`).

## Fatias, em ordem

Cada uma entra sozinha na `main` com o Node ainda como runtime padrão. Só a última muda o padrão.

1. **Filho de perfis sem IPC do Node.** Feita nesta branch.
2. **Runtime escolhido num lugar só.** Feita nesta branch. `server/fork-runtime.mts` com `stableRuntime(name)` (a generalização do `stableNode`) e `serviceSpec` que recebe o runtime. O padrão continua Node; `kinbot service install --runtime bun` e uma variável `KINBOT_RUNTIME` escrevem unit, plist e `.cmd` com `bun`. Testes de `fork-runtime.test.mts` para os três formatos, a recusa de valor desconhecido e a volta para Node.
3. **Testes dos dois runtimes.** Feita nesta branch. `--import` vira `--preload` por runtime; `fixture.mts` sem `process.allowedNodeEnvironmentFlags` obrigatório; job de CI com `bun test` nos arquivos do servidor (em paralelo ao `node --test`), com o Bun fixado. O `bun test` tem limite de 5 s por teste e o `node --test` não tem: `profiles.test.mts` ("profile CLI and managed gateways…") leva perto disso e falha por tempo uma vez em três; o job passa `--timeout` alto. Localmente, `bun run check:bun`.
4. **Prova de isolamento por sandbox do sistema.** Feita nesta branch. `bubblewrap` no Linux, `sandbox-exec` no macOS (o perfil já existia), no lugar de `--permission` sob Bun; o Node mantém o `--permission`. O teste prova o mesmo nos dois: sem leitura e escrita fora da pasta, sem subprocessos. Primeira fatia em que o fixture inteiro, com a prova de isolamento, passa no Bun no Linux. Ver a seção da fatia.
5. **Instaladores e atualizador.** Feita nesta branch. Os instaladores servem aos dois runtimes: `--runtime node|bun` (só no `install.sh`) ou `KINBOT_RUNTIME`, Node por padrão, e escrevem o wrapper com o runtime escolhido. Pedem o Node só quando ele é o runtime e o Bun só para instalar as dependências (nos dois casos); "pedem só Bun" fica para a fatia 7, quando o padrão muda. O atualizador relança com o runtime do gateway e as flags dele. Ver a seção da fatia.
6. **Bundle do Windows com `bun.exe`.** Launcher Go, `build-bundle.ps1`, `installer.iss`, README e os dois workflows. Sem isso o Windows não pode virar.
7. **Virada do padrão.** O runtime padrão passa a ser Bun: `serviceSpec`, wrapper, `package.json`, `engines`, README, `docs/architecture.md`, `docs/self-hosting.md`, `FORK.md` ("Runtime") e `PLAN.md`. Inclui a migração das instalações existentes e deixa um job de CI em Node até o Bun ficar estável.

## O que muda para quem usa (na virada)

| Plataforma | Hoje | Depois |
|---|---|---|
| Linux | `~/.config/systemd/user/threebot.service`, `ExecStart=<node> <home>/runtime/current/server/cli.mjs serve` | O mesmo arquivo com `<bun>` no `ExecStart` e o diretório do `bun` no `PATH` do serviço |
| macOS | `~/Library/LaunchAgents/tools.threebot.gateway.plist`, `ProgramArguments[0]` = `<node>` | `ProgramArguments[0]` = `<bun>` |
| Windows | Sem tarefa agendada: `%THREEBOT_HOME%\threebot-serve.cmd` (`"<node.exe>" "<cli.mjs>" serve`) e um atalho em `shell:startup` (`Threebot Gateway.lnk`) que o chama. `ThreebotGateway` (schtasks) só é removido. O launcher `Threebot.exe` sobe `runtime\node.exe` | `.cmd` e launcher com `bun.exe`; `runtime\bun.exe` no bundle |
| Todas | Wrapper `~/.local/bin/kinbot` (e `threebot`) com `exec <node> .../cli.mjs` | `exec <bun> ...` |
| Atualizador | `systemd-run --user ... <node> cli.mjs update --yes <versão>` (Linux), processo solto nas outras | Igual, com `<bun>`, porque usa `process.execPath` |

Visível no dia a dia: o processo aparece como `bun` no `ps`, no Activity Monitor e no Gerenciador de Tarefas; o Node deixa de ser requisito do Kinbot. O Bun já é requisito do instalador hoje.

## Migração de uma instalação Node existente

O fato que manda: `kinbot update` roda no código **antigo** (`startUpdater` executa o `cli.mjs` da versão instalada), troca `current` e reinicia o serviço com a unit, o plist ou o `.cmd` antigos, que apontam para o Node. A versão nova sobe, portanto, em Node na primeira vez. Proposta:

1. A versão da virada, ao subir sob o serviço (`THREEBOT_SERVICE=1`) em Node, com `bun` achado e o arquivo do serviço ainda apontando para Node, reescreve o arquivo (`installService` com o runtime Bun) e reinicia o serviço uma vez. No Windows reescreve o `.cmd`; o atalho do Startup não muda, e o launcher do bundle novo já traz `bun.exe`.
2. Sem `bun` no PATH, continua em Node e avisa na tela de updates. O código das duas pilhas fica até a virada ser estável, então isso não quebra.
3. Voltar: `kinbot service install --runtime node` (fatia 2) reescreve com Node. `previous` continua sendo a versão anterior, como hoje.

Os dados em `~/.threebot` não mudam de formato. O `vault.enc` e o SQLite são abertos pelo mesmo código.

## Em aberto

- **Windows e o fd 3.** Não tenho como testar aqui. No Node, o CI do Windows (`check.yml`, `windows-latest`) roda `fork-ipc.test.mts` junto de todos os testes do servidor e vai dizer; sob Bun no Windows está sem medida. Se `fstat` não ver o pipe como FIFO, a checagem em `openChannelToParent` precisa afrouxar.
- **Isolamento no Windows.** O fixture usa `--permission` do Node no Windows, e a prova só vale lá sob Node. Sob Bun no Windows o gateway do fixture roda sem limite e a prova pula (não há equivalente do bubblewrap; um job object/AppContainer ficaria para quando o Windows rodar o gateway em Bun, fatia 6). Isso fecha a decisão da fatia 4, mas o Windows sob Bun continua sem prova.
- **A prova sob Bun no macOS.** O `sandbox-exec` serve o Bun com o perfil do Node, sem teste aqui. Rodar `bun run check:bun` num macOS antes da fatia 7.
- **bubblewrap no CI.** O job `bun` do `check.yml` roda no `ubuntu-latest`. Lá o bwrap pode faltar e, no Ubuntu 24.04, o AppArmor restringe namespaces de usuário (`kernel.apparmor_restrict_unprivileged_userns`): a prova falha (de propósito) até o job instalar `bubblewrap` e liberar isso. Não mexi no workflow: o CI não roda hoje e eu não tenho como medir.
- **bubblewrap também no Node?** Deixaria o Vault durável rodar no Linux no gate do Node, mas muda o gate (depende de bwrap e de namespaces). Não entrou.
- **Rede.** Linux (as duas formas) e Windows não limitam a rede do gateway; só o macOS limita a `localhost`. Limitar no Linux pede um namespace de rede e um jeito de o teste alcançá-lo.
- **`.env` do `start`.** O serviço (fatia 2) e o filho de perfis (fatia 3) já passam `--no-env-file` sob Bun. O `start` do `package.json` troca `--env-file-if-exists=.env` na virada.
- **Reinstalar sem opção mantém o runtime instalado.** `kinbot up` ou `kinbot service install` sem `--runtime` nem `KINBOT_RUNTIME` leem o arquivo do serviço já instalado (unit, plist ou `.cmd`) e mantêm o runtime dele; sem serviço instalado, Node até a fatia 7.
- **Bun para instalar as dependências, também com Node.** O instalador com Node (o padrão) continua pedindo Bun, só para o `bun install` do servidor; o release traz `server/bun.lock` e não um lockfile do npm. Tirar isso para quem só quer Node pede um lockfile do npm no release (ou as dependências no tarball) e reabre a escolha do gerenciador; a fatia 7 torna o ponto discutível, porque Bun passa a ser o runtime.
- **`kinbot bridge install` sem `--runtime` grava `node`** quando o wrapper não exporta `KINBOT_RUNTIME` (um CLI de Bun rodado à mão). Com o wrapper do Bun o Antigravity já recebe o `bun`.
- **Bun fixo.** Decidido na fatia 3: 1.4.4, medido também no 1.4.5. Subir o pino quando um recurso novo do Bun fizer falta.
- **Fim do Node em `engines`.** Quando o job de Node sai do CI, e se o T3 Code ou alguma ferramenta do usuário ainda precisa dele. Depende de quando o Bun for considerado estável.
