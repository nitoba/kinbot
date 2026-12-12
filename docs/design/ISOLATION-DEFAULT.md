# Quando o isolamento passa a vir ligado (#67)

Hoje o isolamento de bots ([ISOLATION.md](ISOLATION.md)) vem **desligado** e é experimental. Este documento define **quando isso muda**: cinco critérios, cada um com a condição exata, como o Kinbot a confere e onde o dono vê o estado (Configurações › Permissões, embaixo do interruptor do isolamento: "When it turns on by default"). Os critérios são condições que se conferem, não promessas; o padrão só muda quando **todos** estão cumpridos **e** o dono aprova.

## O que muda quando os cinco forem cumpridos

- **Só instalações novas.** O instalador e o primeiro início de uma instalação nova ligam o isolamento. Quem já tem o Kinbot instalado **mantém a escolha que tem** (ligado ou desligado); uma atualização nunca liga nem desliga.
- **A senha continua pré-requisito.** Com o isolamento ligado, o Kinbot pede a senha também neste computador, então uma instalação nova define a senha antes de ligar. Sem senha, o isolamento fica desligado e a tela diz por quê.
- **Só onde há como.** Linux com bubblewrap e macOS com `sandbox-exec`. No Windows e no Linux sem bubblewrap o padrão continua desligado, e a aba Access de cada bot diz "roda como você".
- **Quem muda é o dono.** Virar o padrão é uma mudança de código própria (e um aviso nas notas de versão), pedida e aprovada pelo dono. Este arquivo e a tela só dizem quando ela pode ser pedida.

Enquanto faltar um critério, a tela diz "N of 5 · new installs still start with isolation off".

## Os cinco critérios

Cada critério tem dois estados: **cumprido** (✓) ou **pendente** (–). A tela mostra o estado de **este computador**, lido na hora (`GET /api/isolation/criteria`; os dados em `shared/isolation-default.mts`, a conta em `evaluateCriteria`).

### 1. Toda lacuna de ISOLATION.md fechada ou com issue

- **Condição:** cada item das seções "Status: experimental", "O que não está coberto" e "Próximas fatias" de ISOLATION.md está no registro (`GAPS`) como **fechada** (com a razão) ou **em issue** (uma issue filha da #67, ou uma issue que já existia, como a #78 para o macOS).
- **Como se confere:** o registro vem no código; um teste lê ISOLATION.md e falha se um item novo não estiver nele, ou se uma issue citada não aparecer na seção "Registro das lacunas". Na tela: cumprido quando nenhuma lacuna está "em issue" sem número.
- **O que este critério não diz:** que as lacunas estejam **resolvidas**. Ele garante que nenhuma ficou sem dono. Fechar as lacunas que importam para o padrão (a #165, a #166 e a #169 já foram) é decisão do dono, item a item, antes de pedir a mudança.

### 2. O git do gateway roda no sandbox do bot

- **Condição:** quando o isolamento está ligado, o git que o gateway roda numa pasta de bot roda dentro de um bubblewrap próprio (`server/git-sandbox.mts`; no macOS, um perfil do `sandbox-exec`, `macHelperProfile`), e não no processo do gateway.
- **Como se confere:** este computador tem bubblewrap e é Linux, ou é um Mac onde o `sandbox-exec` sobe (a mesma resposta do interruptor, `wrapperStatus`). A tela diz se o git já roda no sandbox (isolamento ligado) ou se rodará quando ele for ligado.
- **Pendente quando:** sem bubblewrap no Linux, sem `sandbox-exec` no Mac, ou fora dos dois (o git sem bwrap tem a corrida descrita na lacuna `git-no-bwrap`, #172).

### 3. Segredos mascarados no chat e no audit

- **Condição:** um valor do Vault, um token do Kinbot ou algo com forma de credencial que um bot imprime aparece mascarado no chat, no audit e no log; "Show" revela só ao dono, por 10 s (ver "O que o bot alcança e os segredos mascarados" em ISOLATION.md).
- **Como se confere:** o mascarador está rodando e leu o Vault (`known` mostra quantos segredos ele conhece). Pendente se a leitura do Vault falhou (o log diz `[mask]`).
- **Limites que não impedem o critério:** um segredo dentro de um PDF, de uma planilha, de uma imagem ou da tela do navegador (#253, limite conhecido por decisão do dono). O segredo cortado entre deltas (#179) e as outras portas de texto (#180) foram fechados.

### 4. Duas semanas ligado, sem bot quebrado, no Linux

- **Condição:** neste computador o isolamento ficou **ligado por 14 dias seguidos** (`SOAK_DAYS`), com o T3 lançando o wrapper (`active`), e sem erro guardado pelo interruptor. Desligar zera a contagem.
- **Como se confere:** o interruptor guarda quando foi ligado (`since` em `bin/isolation-state.json`). "Sem bot quebrado" hoje é o que o Kinbot sabe medir sozinho: o estado `error` do interruptor vazio e o T3 usando o wrapper. Um bot que o dono viu quebrar e que o Kinbot não notou não está nessa conta: o dono desliga e liga de novo, e a contagem recomeça.
- **Quem cumpre:** o dono, no computador dele, ligando o isolamento e usando os bots. É a única evidência do critério; o Kinbot não a mede de outras instalações (não há telemetria disso).

### 5. O macOS tem o próprio sandbox

- **Condição:** `sandbox-exec` isola os bots no macOS com a mesma lista (`isolationPlan`) e há um teste que passa num Mac de verdade (#78, U11; os acertos pendentes do macOS estão na #138).
- **Como se confere:** `MACOS_SANDBOX` em `shared/isolation-default.mts` virou `true` no PR que trouxe o sandbox (#78: `server/isolation-macos.mts`, com `server/isolation-macos.test.mts` passando num Mac de verdade). O critério está cumprido em toda máquina; o que o macOS não faz que o Linux faz está na #276.
- **Por que conta mesmo para quem usa Linux:** o padrão é um só para todas as instalações novas; ligar por padrão em Linux e deixar o Mac "rodando como você" sem aviso daria duas promessas diferentes sob o mesmo nome. Se o dono preferir ligar o padrão só em Linux, ele tira este critério da lista numa decisão própria.

## Como a tela mostra

Um cartão com os cinco critérios, cada um com um ícone (✓ ou –), a frase do critério e, por baixo, o detalhe lido na hora (por exemplo "On for 3 days of 14"). Embaixo, a contagem ("3 of 5 · new installs still start with isolation off"). Um critério que muda de estado faz o ícone desenhar o próprio traço (movimento de 200 ms; com movimento reduzido, só aparece).

## Fora deste documento

- **Não** liga nada: nenhuma instalação muda por causa dele.
- **Não** depende de um usuário dedicado do SO (#157): o dono decidiu, em 2026-12-10, que por ora os bots não ganham um usuário próprio.
