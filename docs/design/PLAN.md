# Plano de implementação do Kinbot (fork do Threebot)

Base: ThreeBot 0.1.29 (`swk-tools/threebot`, commit `dcbb702`), MIT. Design: `docs/design/kinbot-redesign.pen` (página *Kinbot · Redesign*) e `docs/design/DESIGN.md`. Como manter o fork: `FORK.md` na raiz.

## O que o código atual impõe

- **O upstream anda muito rápido.** Foram 631 commits nos últimos 30 dias, cerca de 25 por dia, e uma release por semana (v0.1.27 → v0.1.29). Um redesign que reescreve arquivos existentes vai gerar conflito em toda sincronização. A estratégia de fork abaixo existe por causa disso.
- **Versionamento:** `package.json` e `web/package.json` levam a versão. `release.yml` só publica se a tag `vX.Y.Z` bater com o `package.json`. Tag com `-` vira *prerelease* e some do canal *stable* (`server/release.mts`, `channel === "preview" || !r.prerelease`).
- **Atualizador e instalador** buscam releases em `REPO = "RokaSwK/threebot"` (`server/release.mts:13`, `install.sh:15`, `install.ps1`). Sem mudar isso, o fork instalado se atualizaria para o original e perderia as mudanças.
- **Telemetria** envia para `https://stats.swk.tools/v1/ping` (`server/telemetry.mts:15`). Está desligada por padrão, mas o endpoint é do autor original.
- **Gate de qualidade:** `npm run check` roda testes web (node:test), build com type-check (tsrs), testes do servidor e testes de fixture. O CI roda em Ubuntu (Node 22.18 e 24) e Windows. O `CONTRIBUTING.md` pede mudanças pequenas e com teste.
- **Fixtures:** `scripts/fixture.mts --scenario <nome>` roda o gateway real contra um T3 roteirizado. Cada feature nova ganha um cenário e um teste em `scripts/fixture.test.mts`.
- **Peças que já existem e serão aproveitadas:**
  - `Chat` já recebe `threadId`.
  - Os rascunhos têm a chave `[slug, threadId]`.
  - `thread.create`, `thread.archive` e `thread.delete` já são usados em `threadsSlice.ts` e `botsSlice.ts`.
  - `sidebarCompact` já existe.
  - `runtimeMode` vem de `settings.autoReview`, de forma global (`server/gateway.mts:186`, `server/provisioner.mts:129`).
  - Tailwind v4 e lucide-react.

## Estratégia de fork e versionamento

1. **Repositório:** fork no GitHub com `upstream` apontando para `swk-tools/threebot`. A branch `main` é a do fork, e ninguém faz commit direto nela.
2. **Branches:** `feat/<entrega>` para cada entrega, com PR para `main`. A branch `sync/upstream-vX.Y.Z` traz uma release do original, com PR próprio.
3. **Sincronização com o upstream:** a cada release do original (cerca de uma por semana), faço merge da **tag** do original numa branch `sync/…`. Rodo o `check` e abro PR. Não faço rebase, para preservar o histórico e não reescrever a `main`. Ligo o `git rerere` para lembrar resoluções de conflitos repetidos.
4. **Regras para reduzir conflitos** (vão no `FORK.md`):
   - Componentes novos ficam em arquivos novos (`web/src/components/fork/…`, `web/src/lib/fork/…`).
   - Tokens e estilos novos ficam em `web/src/fork.css`, importado depois do `index.css`. Os seletores originais não são editados.
   - Em arquivos originais, a mudança é a menor possível (um import, uma linha de roteamento) e marcada com `// fork:`.
   - O servidor ganha módulos novos (`server/fork-*.mts`) em vez de mudanças grandes em `gateway.mts`.
5. **Versão própria:** o fork sobe para **0.2.0** e segue semver próprio (0.2.x a cada entrega). O original continua em 0.1.x, e a versão dele não é usada. A versão do upstream incorporada fica registrada no arquivo `UPSTREAM` (por exemplo, `v0.1.31 @ <sha>`) e nas notas de cada release. No merge de sync, o conflito do `version` no `package.json` sempre fica com o valor do fork.
6. **Pontos que mudam para o fork,** cada um no seu commit:
   - `REPO` em `server/release.mts`, `install.sh` e `install.ps1`, para o atualizador e o instalador buscarem as releases do fork.
   - O endpoint de telemetria.
   - O README.
   - O NOTICE, que passa a creditar o original (exigência da licença MIT).
7. **Commits:** seguem Conventional Commits e são atômicos (`feat(chat): …`, `chore(sync): upstream v0.1.31`). As notas de release continuam usando `--generate-notes` do GitHub.
8. **Design no repositório:** `docs/design/DESIGN.md`, `docs/design/PLAN.md` e `docs/design/kinbot-redesign.pen` são versionados junto com o código.

## Entregas (cada uma vira uma release 0.2.x)

| # | Entrega | Principais mudanças | Depende de |
|---|---|---|---|
| **0** | **Fork pronto** (0.2.0-dev, sem mudança visual) | Fork, `upstream`, `FORK.md`, `UPSTREAM`, `REPO`, telemetria, README e NOTICE. CI verde. Release de teste numa tag `v0.2.0-rc.1`, que é *prerelease* e não afeta ninguém | — |
| **1** | **Fundações visuais** | `fork.css` com tokens por papel (neutros em 12 passos, cores de status, `bot-*` por bot) sobre as 8 paletas. Fontes Geist, Geist Mono e Bricolage servidas localmente, para o PWA funcionar offline. `tw-shimmer` no lugar dos spinners. Personagem com brilho, sombra interna e selo de estado | 0 |
| **2** | **Várias conversas por bot** (primeira entrega funcional) | Listar as threads do projeto do bot, excluindo side chats, rotinas, desenhos e subagentes. Botão "New chat" (`thread.create` com o `runtimeMode` do bot). Renomear, fixar e arquivar ou reabrir (`thread.archive` já existe). Excluir de vez só quando arquivada (`thread.delete`). Painel do bot com grupos Pinned, Today e This week. Painel de troca no celular. Chip `@conversa` que referencia outra thread | 1 |
| **3** | **Barra lateral recolhível** | Variantes de 72 e 264 px com a animação de 240 ms. Popover com hover quando recolhida. Grupo de salas com rostos. Aproveita `sidebarCompact` | 1 |
| **4** | **Precisa de você + acesso por bot** | Página Needs you com atalhos J, K, ↵ e Esc. Nível de acesso por bot guardado pelo gateway em `.botapp/access-levels.json` (nunca no `bot.json`, que o próprio bot edita), mapeado para o `runtimeMode` do T3: Ask first → `approval-required`, Auto-review → `auto`, Full access → `full-access`. O app muda o nível por `PUT /api/bots/:slug/access` e o gateway o aplica a todas as threads do bot (principal, chats e salas), uma mudança por vez por bot. As regras Always Ask continuam globais, mas são instruções que o bot segue, não algo que o T3 impõe. Menu "Always for <bot>" no cartão de aprovação | 2 |
| **5** | **All chats + busca ⌘K** | Lista filtrável, prévia, seleção múltipla e busca em títulos, mensagens e arquivos. A busca ⌘K atual ganha grupos e trechos destacados | 2 |
| **6** | **Salas com discussões** | O bot responde no canal e abre uma discussão só para trabalho longo. Painel da discussão. Chamar com @ adiciona o bot à sala. Antes, preciso investigar como o T3 representa uma thread filha de uma sala | 2, 3 |
| **7** | **Home, Routines, Work e Bot map** | As 4 telas redesenhadas. Bot map em organograma por seções | 1, 3 |
| **8** | **Modais e Settings** | New bot em 2 passos, modais redesenhados, Settings como página inteira com salvamento por campo | 1, 4 |

As entregas **2 a 4** são o núcleo: resolvem o problema que originou o fork, a falta de várias conversas. As entregas **5 a 8** podem mudar de ordem.

## Como cada entrega é validada

- Testes `node:test` no padrão do repositório, em `web/tests` e `server/*.test.mts`. Não migro para Vitest, para não divergir do upstream.
- Um cenário de fixture por entrega, como `conversations`, `needs-you` e `per-bot-access`, com um teste em `scripts/fixture.test.mts`.
- `npm run check` verde no CI (Linux e Windows) antes do merge.
- Comparação visual manual da tela no fixture com o quadro correspondente do Pencil.
- O critério de aceite da entrega 2 vem do relatório inicial. Abro o bot, crio "Choose a monitor", volto a "Production server" com o rascunho e a rolagem intactos, arquivo e reabro, recarrego o app e tudo continua lá.

## Riscos

| Risco | Mitigação |
|---|---|
| Conflitos constantes com o upstream | Regras de arquivos novos, merge por tag e não por commit, `rerere`, sincronização semanal enquanto o volume de diferenças é pequeno |
| O T3 muda um contrato (threads, `runtimeMode`) | Os cenários de fixture quebram primeiro. O upstream costuma adaptar antes, e o sync traz a adaptação |
| As threads extras do bot aparecem em listas do original (Work, side chats) | Marcar as conversas do fork pelo título ou por metadados e filtrar onde for preciso. Coberto por teste |
| O atualizador do fork instala uma versão do original | Trocar `REPO` na entrega 0, com teste em `server/release.test.mts` |
| Fontes externas quebram o PWA offline | Fontes servidas localmente e incluídas no cache do service worker |

## Decisões tomadas

- Repositório `nitoba/kinbot`, privado, criado com o histórico completo do Threebot; `upstream` só para leitura.
- Nome Kinbot no que as pessoas veem; nomes internos (THREEBOT_HOME, pacotes) seguem os do Threebot.
- Bun como tooling (instalação, scripts, `bun check`, `bun fmt`, CI, instalador, atualizador) e oxlint como linter, só no código do fork.
- Servidor no Bun (virada feita na fatia 7, ver `docs/design/BUN.md`), com o Node como volta (`--runtime node`). Entrega **0.5 · servidor no Bun**: serviço e atualizador rodando `bun`, processo filho de perfis sem IPC do Node, prova de permissões do gateway trocada por sandbox do sistema (bubblewrap no Linux, `sandbox-exec` no macOS), CI com as duas pilhas até a do Bun ficar estável (o gate de Node continua no `bun run check` e no CI). Medido em 2026-12-04: 543/545 testes do servidor e 29/30 de fixture passam no Bun; as 3 falhas são a prova de permissões.
- Telemetria desligada; sincronização semanal por merge de tag (`bun run sync:upstream`).
