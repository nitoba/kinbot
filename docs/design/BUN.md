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
| `server/profiles.mts` (`spawn(process.execPath, [gateway])`), `server/release.mts` (`startUpdater`), `server/gateway.mts` (`command: process.execPath` do bridge MCP do Antigravity) | `process.execPath`: já é "o runtime que me roda". Sob Bun vira o `bun` | Nada a mudar no código. O arquivo do Antigravity (`mcp_config.json`) é reescrito no próximo sync, porque o comando muda. |
| `server/service.mts` (`stableNode`, `serviceSpec({ node })`, `launchdPlist`, `systemdUnit`, `windowsRunnerScript`) | Procura `node`/`node.exe` no PATH que seja o mesmo binário de `process.execPath`, para o caminho não apontar para a pasta versionada do Homebrew ou do nvm. O caminho vai escrito no plist, na unit e no `.cmd` | `stableRuntime()` com os nomes `bun`/`bun.exe`; `serviceSpec` recebe o runtime. O Bun instalado pelo instalador oficial fica em `~/.bun/bin/bun` (já estável); o do Homebrew passa pela mesma busca no PATH. |
| `server/cli.mts` (`update`, `service restart`) | `update` só troca o link `current` e chama `restartService`. Não reescreve unit, plist nem `.cmd` | Quem muda de runtime precisa reescrever o arquivo do serviço. Ver "Migração". |
| `server/cli.mjs`, `server/gateway.mjs` | Checam `process.features.typescript` e mostram "needs Node.js 22.18" | Passam no Bun como estão. A mensagem de erro some na virada. |
| `server/db.mts` | `node:sqlite` (`DatabaseSync`) | Funciona no Bun 1.4.5. Fica. |
| `install.sh`, `install.ps1` | Exigem Node 22.18+ **e** Bun (Bun instala as dependências do servidor). O wrapper `~/.local/bin/kinbot` (e `threebot`) é `exec "$NODE" .../current/server/cli.mjs` | Exigir só Bun; wrapper com `exec "$BUN"`. |
| `package.json` (`start`: `node --env-file-if-exists=.env server/gateway.mjs`), `engines` em `package.json` e `server/package.json` | Flags e versão do Node | `bun server/gateway.mjs`; `engines.bun`. Bun lê `.env` sozinho. |
| `server/release.mts` (`installRelease`) | Já roda `bun install --frozen-lockfile --production` com `bun` do PATH | Nada. |
| `windows/launcher/main.go` (`runtime\node.exe`), `windows/build-bundle.ps1`, `windows/installer.iss` (`taskkill ... IMAGENAME eq node.exe`), `windows/README.*`, `.github/workflows/release.yml` e `windows-launcher.yml` (Node 24.22.3 fixado, copiado para o bundle) | O bundle do Windows leva o `node.exe` e o launcher o executa | `runtime\bun.exe`, filtro `bun.exe` no instalador, Bun fixado no workflow. |
| `scripts/fixture.mts`, `scripts/fixture.test.mts` | O gateway do fixture roda com `node --permission --allow-fs-read=... --allow-fs-write=...`; o teste "gateway permissions deny writes and reads outside fixture and deny subprocesses" prova que ele não lê, não escreve fora da pasta e não cria processos. No macOS o fixture já usa `sandbox-exec` (`macSandboxProfile`) | Sandbox do sistema: `bubblewrap` no Linux; `sandbox-exec` no macOS (já existe); Windows, ver **Em aberto**. |
| `server/executor-gateway.test.mts` | `spawn(process.execPath, ['--import', guard.mjs, gateway.mts])` (o guard limita o `fetch` ao loopback) | `--preload` no Bun. |
| `scripts/check.mts`, `.github/workflows/check.yml` | `node --test` (com `--test-timeout`) e `setup-node` em 3 ambientes | Segundo passe com `bun test` (timeout do Bun), em paralelo, até o Bun ficar estável. |
| `server/harness-bridge.mts` | `command: options.command ?? "node"` | O gateway sempre passa `process.execPath`; o `"node"` só vale sem opção. Trocar o padrão na virada. |

Não depende do runtime: `git` e `tailscale`/`cloudflared`/`t3` (executáveis do sistema), `systemctl`/`launchctl`/`powershell` (serviço), `ps` (`cli.mts` confere que o PID é um `server/(gateway|cli).m[jt]s`, vale para os dois).

## Fatia 1: filho de perfis sem IPC do Node (feita)

`server/fork-ipc.mts`. O pai sobe o filho com `stdio: ["ignore", "inherit", "inherit", "pipe"]`. O pipe extra é o fd 3 do filho. Os dois lados falam JSON por linhas (`send`, `message`, `disconnect`, `malformed`), em ordem.

- **O que o gateway usa:** o cordão de vida. `disconnect()` do pai, ou a morte do pai por qualquer motivo (o kernel fecha o fd), faz o filho receber `disconnect` e chamar `stopGateway`. Sem canal (rodado à mão com `THREEBOT_PROFILE_ID`), o filho sai com 0, como com `!process.connected`.
- **Filho:** no Node, `net.Socket({ fd: 3 })`. No Bun isso falha ("Socket is closed", medido), então usa `fs.createReadStream`/`createWriteStream` sobre o fd. As quatro combinações pai/filho Node/Bun funcionam (medido).
- **Pai:** `child.stdio[3]` (um `Socket` nos dois runtimes).
- **Não implementado de propósito:** reconexão e confirmação. Nada envia mensagens hoje; o canal existe para o que vier depois.

## Fatias, em ordem

Cada uma entra sozinha na `main` com o Node ainda como runtime padrão. Só a última muda o padrão.

1. **Filho de perfis sem IPC do Node.** Feita nesta branch.
2. **Runtime escolhido num lugar só.** `server/fork-runtime.mts` com `stableRuntime(name)` (a generalização do `stableNode`) e `serviceSpec` que recebe o runtime. O padrão continua Node; `kinbot service install --runtime bun` e uma variável `KINBOT_RUNTIME` escrevem unit, plist e `.cmd` com `bun`. Testes de `service.test.mts` para os três formatos.
3. **Testes dos dois runtimes.** `--import` vira `--preload` por runtime; `fixture.mts` sem `process.allowedNodeEnvironmentFlags` obrigatório; job de CI com `bun test` nos arquivos do servidor (em paralelo ao `node --test`), com o Bun fixado. O `bun test` tem limite de 5 s por teste e o `node --test` não tem: `profiles.test.mts` ("profile CLI and managed gateways…") leva perto disso e falha por tempo uma vez em três; o job passa `--timeout` alto.
4. **Prova de isolamento por sandbox do sistema.** `bubblewrap` no Linux, `sandbox-exec` no macOS (o perfil já existe), no lugar de `--permission`. O teste passa a provar o mesmo: sem leitura e escrita fora da pasta, sem subprocessos. Roda o gateway em Bun dentro do sandbox. Primeira fatia que faz o fixture inteiro passar no Bun.
5. **Instaladores e atualizador.** `install.sh` e `install.ps1` pedem só Bun (e o instalador grava o wrapper com `bun`, atrás de `KINBOT_RUNTIME`, ainda Node por padrão). `startUpdater` já usa `process.execPath`, então não muda; testes de `release.test.mts` com o runtime como parâmetro.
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
- **Isolamento no Windows.** Hoje o fixture usa `--permission` do Node também no Windows (só o macOS tem `sandbox-exec`). Sem equivalente do Bubblewrap lá. Opções a avaliar: manter a prova só no Linux/macOS e documentar o Windows, ou um job object/AppContainer. Não decidi.
- **Quais são as 3 falhas.** O plano registra que são a prova de permissões; não reidentifiquei qual teste é qual. A fatia 4 começa rodando `bun test` nos arquivos do servidor e no fixture para listá-las.
- **`.env`.** O Bun carrega `.env` do diretório atual sozinho; o `start` de hoje usa `--env-file-if-exists`. Confirmar se há risco de ler um `.env` que o Node ignoraria (o serviço roda com `WorkingDirectory=<home>`).
- **Bun fixo.** CI e release fixam o Bun 1.4.4; esta máquina tem o 1.4.5. Escolher a versão mínima suportada na fatia 3.
- **Bridge do Antigravity.** O `mcp_config.json` guarda o caminho absoluto do runtime. Com Homebrew ele é o da pasta versionada; usar o `stableRuntime` ali também.
- **Fim do Node em `engines`.** Quando o job de Node sai do CI, e se o T3 Code ou alguma ferramenta do usuário ainda precisa dele. Depende de quando o Bun for considerado estável.
