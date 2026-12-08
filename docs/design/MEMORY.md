# Memória dos bots no ai-memory do Kinbot (issue #112, passo 1: buscar e ler)

Status: passo 1 implementado. Passo 2 (#66, memória revisável) implementado: veja "Passo 2" no fim. A proposta original está no primeiro comentário da #112; esta página guarda o que foi decidido, o que foi **medido** e como atualizar o ai-memory.

Legenda: **[medido]** rodei e vi; **[fonte]** li no código ou na documentação do ai-memory; **[inferido]** conclusão minha, não verificada.

## O que é

Os bots deixam de depender só dos arquivos `.md`: o Kinbot instala um release **fixado** do [ai-memory](https://github.com/akitaonrails/ai-memory) (MIT) e roda uma instância **só dele**, nunca a do dono (a lacuna do ai-memory do dono é a #111, já corrigida). A pessoa não configura nada: o app mostra uma busca na aba Memória e uma linha na página Health; os bots ganham `memory_search` e `memory_read` no MCP `bot` que o gateway já serve. Os `.md` continuam sendo a fonte da verdade e o backup; o vigia de memória existente copia o que muda.

## Decisões

| Decisão | Por quê |
|---|---|
| Release fixado, com SHA-256 de cada arquivo, em `THREEBOT_HOME/runtime/ai-memory/<versão>/`. O `install.sh` e `kinbot memory install` baixam; **o gateway também baixa o release fixado na subida quando o binário não está lá** (uma tentativa por início; `KINBOT_MEMORY_INSTALL=off` desliga isso, `KINBOT_MEMORY=off` desliga a busca). A busca roda com o **serviço em segundo plano** (`THREEBOT_SERVICE=1`) ou com `KINBOT_MEMORY=on`; um gateway iniciado de outro jeito (teste, `kinbot serve` num terminal) não baixa nem inicia nada | `runtime/` é somente leitura no isolamento; `~/.local/share/kinbot` (citado na tarefa) só passou a ser travado na #114, para o programa do serviço do proxy. O gateway só inicia o binário se `mayRun()` aceitar |
| Uma instância, porta de loopback sorteada a cada início, dados em `THREEBOT_HOME/memory/ai-memory` (`hideDirs`) | um processo e ~50 MB; os bots não alcançam a pasta nem o token root |
| Sem rede, sem LLM, sem hooks: `embedding_provider = "none"`, sem provedor, `[auto_improve.scheduler] enabled = false` | busca FTS/entidades/grafo já serve; sem baixar modelo na subida |
| `new_projects_restricted = true`, um projeto por bot (`bot-<slug>`) e `shared`, nunca `_global` | `_global` é legível por qualquer chave |
| Uma chave `aim_` por bot, só **leitura** no próprio projeto e em `shared` | duas barreiras: o gateway fixa quem pergunta e a chave só alcança o que é do bot. Os bots nunca seguram a chave |
| Leitura pela API REST `/api/v1` (somente leitura por construção); escrita só pelo gateway, com o token root | nenhuma ferramenta de escrita chega ao bot no passo 1 |
| Os `.md` seguem como fonte; a cópia é idempotente e espelha | o passo 2 muda isso |

## Medidas (3.7.4, Linux x86_64) [medido]

Laboratório descartável e testes (`server/fork-memory-store.test.mts`, que roda o programa de verdade):

- **Isolamento.** A chave de um bot lê o próprio projeto e `shared`; o projeto de outro bot, `memory_query`, escrita e exclusão dão `not authorized`; `global=true` não acha nada que ela não possa ler; escrever em `_global`, em `shared` e no próprio projeto é negado (chave só de leitura). Qualquer chave consegue **criar** um projeto (também em outro workspace), mas com `new_projects_restricted` ele é só do criador: outro bot recebe `not authorized`. Chave revogada: 401. `Host` diferente de loopback: 403. Sem token: 401 (só `/healthz` abre). O usuário do bot não entra por senha.
- **Sem rede.** Subiu, gravou e buscou dentro de `bwrap --unshare-net` (só `lo`); no teste, todos os sockets do processo são de loopback e nenhuma conexão sai da máquina.
- **Ambiente.** O processo recebe `HOME` próprio, `PATH=/usr/bin:/bin` e nada do ambiente do gateway (o teste planta `AI_MEMORY_LLM_PROVIDER`, `AI_MEMORY_AUTH_TOKEN`, `AI_MEMORY_DATA_DIR` e confirma que não chegam).
- **Recursos.** 46 MB de RSS ocioso; 52 a 97 MB com 6 a 9 páginas e buscas; 1,1 a 5 MB em disco (o banco inicial pesa o grosso); uma busca leva 4 a 5 ms (média de 20, com o gateway na frente). Início: cerca de 1 a 2 s com a pasta já inicializada.
- **Português.** "emissao" acha "emissão" e o inverso.
- **Idempotência.** Reescrever o mesmo texto devolve `checkpoint: null`: o ai-memory não cria versão nova. Rodar a cópia duas vezes não grava nada; os arquivos `.md` ficam com o mesmo hash.
- **Reinício.** Depois que existe qualquer usuário humano, o servidor **não volta a subir** sem um root humano com senha (`human authentication is enabled but no recoverable root user exists`): o gateway cria o `kinbot` (root, senha aleatória descartada) antes do primeiro bot. As chaves sobrevivem ao reinício enquanto o `token_pepper` do `config.toml` for o mesmo.
- **Cuidados do CLI.** `api-key revoke` e outros comandos podem perguntar: o gateway fecha o stdin e passa `--yes`.

## Cópia: o que a cópia deixa de fora, e o que ela garante

- **O filtro de segredos é de melhor esforço**, não uma garantia. Ele tira da **cópia** (nunca do arquivo) as linhas com: caracteres de controle e de direção de texto; blocos `PRIVATE KEY` (PEM); tokens do GitHub (`ghp_`, `gho_`, `ghu_`, `ghs_`, `ghr_`, `github_pat_`); chaves da AWS (`AKIA…`, `ASIA…`); tokens do Slack (`xox…`); chaves `sk-`/`sk-proj-`; JWTs (`eyJ….eyJ….eyJ…`); `Bearer <20+ caracteres>`; e frases de sobrescrita de instruções ("ignore/disregard/forget previous instructions", "override/reveal the system instructions"). É a mesma regra do `memoryTextError`, a que a aba Memória já aplica ao salvar.
- **Não pega:** senhas e códigos em texto corrido, chaves de outros serviços ou mais curtas que esses padrões, segredos em várias linhas que não sejam PEM, blobs em base64, números de documento, e qualquer outra forma de pedir ao modelo que ignore o que leu.
- **Os `.md` continuam legíveis pelo bot.** Ele os lê e edita como sempre (e o bloco `<memory>` do `AGENTS.md` não passa por esse filtro): o que o filtro protege é só o que a busca devolve e o que o ai-memory guarda. O lugar de segredo é o Vault.
- A cópia é **espelho confiável por um tempo**: o que o gateway gravou não é regravado por 5 minutos (`RECHECK_MS`); depois, e no primeiro passe de cada início, toda página é gravada de novo (o mesmo texto não cria versão) e páginas sob `memory/` ou `notes/` que nenhum arquivo tem são apagadas. Assim, uma página alterada no store por qualquer coisa que não seja uma cópia volta a ser a do arquivo.
- **Bots que somem.** A cada passe e quando o store fica pronto, o gateway compara com a lista de bots que existem: revoga a chave de quem não existe mais e apaga os projetos `bot-<slug>` sem bot (um bot apagado com o store fora do ar, ou durante uma cópia). A lista é consultada de novo logo antes de criar o usuário, a chave e o projeto de cada bot. Um projeto `bot-<slug>` que já exista quando o bot ainda não tem chave não é do bot (uma chave qualquer pode criar projetos): é apagado e o primeiro conteúdo é gravado pelo root, para só o root e a chave do bot terem acesso.
- **Inicialização lenta.** Uma subida que não responde em 30 s é morta e tentada de novo (backoff de 1 s dobrando até 30 s, 5 tentativas); a busca fica indisponível, não "falha para sempre". Com o store pendurado, `status()` e a busca verificam `/healthz` por 1 s e caem para os arquivos em vez de esperar 16 s.

## Atualizar o ai-memory

1. Escolha a versão 3.x estável e confira os quatro `.sha256` (`gh release view v<versão> --json assets` lista os digests; os arquivos `.sha256` ao lado de cada `.tar.gz` dizem o mesmo).
2. Troque `AI_MEMORY_VERSION` e os quatro digests juntos em `server/fork-memory-release.mts`.
3. Rode `server/fork-memory-store.test.mts` (use `KINBOT_TEST_AI_MEMORY=<binário>` para testar um candidato) e `scripts/fork-fixture-memory.test.mts`: são as sondas de isolamento (leitura cruzada, `global=true`, `_global`, projeto novo, sem rede) e o contrato `/mcp`, `/api/v1` e a CLI (`user add-human`, `api-key add`, `user grant`, `purge-project`) que o gateway usa.
4. A pasta do release antigo é removida depois que o novo está no lugar; o banco é migrado pelo próprio ai-memory na primeira subida. Não há como voltar a versão do banco: o plano de recuo é apagar `THREEBOT_HOME/memory` e deixar o gateway copiar os `.md` de novo (nada se perde, os arquivos são a fonte).

## Limites conhecidos

- **Sem isolamento ligado** os bots rodam como o usuário e podem ler `THREEBOT_HOME/memory`: o fixador por bot (gateway) e a chave de leitura valem, mas o token root fica ao alcance. O isolamento (experimental) esconde a pasta.
- A história git do wiki do ai-memory e os bytes livres do SQLite mantêm texto apagado (`purge-project` é um apagamento lógico). Os `.md` continuam sendo o que o usuário apaga e edita.
- No macOS o binário e o instalador existem (digests fixados) mas **não rodaram num Mac**; Windows não tem arquivo e os bots seguem com os `.md`.
- Bots em outra máquina (remotos) não têm chave: a busca diz que não está disponível.
- `kinbot doctor` diz, numa linha "Memory search", se o ai-memory está instalado, desligado ou ausente (só pelos arquivos): é uma dica, nunca um problema, e não muda o código de saída. As ferramentas `memory_search` e `memory_read` só aparecem para os bots enquanto a busca faz parte da máquina (não quando está desligada ou sem o programa).

## Passo 2 (#66): o bot salva sozinho, só o que veio de fora espera um "Keep it?"

Decisão do dono (2026-12-08, `DESIGN.md`): revisar cada memória virava mais uma caixa de entrada. O bot grava sozinho; só o que veio de **fora** (página, e-mail, arquivo) espera o "Keep it?"; toda memória mostra a origem; o que o dono escreveu fica travado; cada uma pode ser desfeita ou editada (editar torna a memória do dono, e então ela trava).

| Decisão | Por quê |
|---|---|
| Um **livro de registro** por bot em `<chaves>/memory-ledger/<bot>.json` e as **configurações** em `<chaves>/memory-settings.json` (modo e "Show Remembered in the chat") | a pasta das chaves é a única que nenhum bot escreve (o isolamento a esconde inteira). Um bot que pudesse gravar o livro destravaria uma linha ou aprovaria a própria memória; nunca em `bot.json` |
| `memory/MEMORY.md` continua sendo o que uma sessão nova lê: uma linha por memória ativa, `- texto`, e `- texto <!-- yours -->` para o que o dono escreveu. O livro diz o que cada linha é; o arquivo segue o livro | o espelho no ai-memory e a busca continuam como no passo 1. O ai-memory segue sendo cópia para busca, não a fonte |
| **Nada chega a uma sessão sem julgamento.** Títulos, comentários HTML e blocos cercados (` ``` `) são julgados como linhas (`server/fork-memory-doc.mts`): com evidência de fora (ou "Off") saem do arquivo; numa conversa quieta ficam e entram na lista `blocks` do livro. O `<memory>` do `AGENTS.md` e a cópia para a busca são montados **pelo livro** (`judge`): só linhas ativas e blocos conhecidos, mesmo que o arquivo tenha algo escrito depois do último tick | um `## De evil.com: …` ou um `<!-- … -->` não era julgado e ia para toda sessão |
| **Memória compartilhada** (`.botapp/shared-memory.md`): o bot salva com `memory_remember(…, everyBot: true)`, julgado como qualquer memória e listado na aba do bot que salvou; a linha vai para o arquivo compartilhado. O que já estava no arquivo antes vira conhecido uma vez (`memory-ledger/_shared.json`), e o que o dono salva na aba (editor do arquivo compartilhado) também. Uma linha que um bot escreve direto no arquivo **fica no arquivo mas não é lida** por sessão nem pela busca até o dono salvar o arquivo na aba | `.botapp` é gravável mesmo com isolamento, e o arquivo vai para o `<memory>` de todos os bots |
| **Notas** (`memory/notes/*.md`): a busca só copia as linhas de uma nota que foram memórias salvas (ativas ou movidas para fora do `MEMORY.md` pelo Tidy, que move palavra por palavra) e os blocos conhecidos. O que um bot escreve direto numa nota não é buscável | o Tidy move seções para `notes/`, e `memory_search` as busca |
| A edição do dono no editor da aba é adotada **dentro da mesma vez de escrita** do arquivo (`saveMemoryFile({ adopt })`): um tick do vigia na fila não lê a linha recém-digitada como do bot. Uma linha esquecida ou recusada que o dono digita de novo no editor volta como dele | antes um tick já na fila ganhava: a linha virava "pendente, de fora" e saía do arquivo |
| Um tick que repõe uma linha do dono e acha uma linha nova do bot trata a nova como **reescrita**: ela vai para a fila, e a do dono volta no lugar onde estava (no lugar da reescrita) | o bot não contradiz o dono sem perguntar |
| Guardar, desfazer, refazer, editar: **o arquivo é gravado antes do livro**; se o livro não grava, o arquivo volta ao que era | uma falha não deixa "guardada" uma memória sem a linha (que o tick seguinte apagaria) |
| O bot salva com `memory_remember(text, label?, group?)` no MCP `bot`. A ferramenta **não aceita origem**: o gateway a descobre | um bot pode afirmar qualquer origem; a confiança está no registro dos turnos do T3 |
| Origem: `server/fork-memory-evidence.mts` lê `getThreadProjection` **só da conversa que chamou** `memory_remember`: o T3 registra a chamada (com o `text`) antes de a ferramenta responder, e o gateway procura, entre as conversas vivas do bot, a que tem essa chamada com o mesmo texto. Sem chamada encontrada, pergunta. Uma linha escrita direto no arquivo é julgada pelas conversas que editaram `memory/MEMORY.md`; se nenhuma diz que editou, por todas as recentes | uma página que outra conversa leu não faz esperar a memória de uma conversa quieta (esconder a memória é o produto: perguntar demais é defeito), e o bot não escolhe a conversa |
| A conversa conta **inteira, desde a última compactação**, não só o último turno: "lê a página, diz ok, salva" ainda pergunta. O livro guarda por conversa um sinal "leu algo de fora" (`threads` no livro), ligado no primeiro acesso de fora e desligado só quando o contexto é compactado (item `compaction` concluído). Uma sessão nova do provedor **não** desliga o sinal: o T3 entrega a conversa anterior à sessão nova | o que o bot leu continua no contexto dele; o sinal cobre o que o T3 já não devolve |
| Conta como "de fora": `web_search`/`WebFetch`/navegador (`browse`, `preview_*` do T3), e-mail (Gmail, Outlook, IMAP…), comando que baixa (`curl`, `wget`, `gh api`, `git clone`…), **intérprete rodando código que vai à rede** (`python3 -c 'import http.client'`, `node -e "require('https')…"`, heredoc, `deno run https://…`, ou um script — `python3 scrape.py`, `node fetch.js`, `./x.sh` — cujo código o gateway abre e lê; um script que não abre também conta), arquivo numa pasta `downloads/`, `inbox/`, `attachments/`, anexo da mensagem, mensagem de outro bot, subagente (`Task`, `Agent`) e **qualquer servidor MCP que o código não conhece**. Conta como "de dentro": as ferramentas de arquivo e de rotina (`Read`, `Edit`, `TodoWrite`, `update_plan`, `ToolSearch`, `ListMcpResources`, `Monitor`, `TaskOutput`, `view_image`…), e `ReadMcpResourceTool`/`NotebookRead` de um arquivo dentro da pasta do bot | "na dúvida, pergunte"; o `ToolSearch` carrega as ferramentas MCP no Claude Code, e contá-lo como "de fora" faria toda memória esperar |
| Modos: **Save on its own** (padrão: só o que veio de fora espera), **Ask me first for everything**, **Off** (a ferramenta responde "off", e o que o bot escreve direto no arquivo é apagado) | do #66 |
| **Texto do dono travado, no servidor**: (1) `memory_remember` não altera linha nenhuma; (2) a cada tick do vigia (e a cada leitura da aba) o gateway compara o arquivo com o livro: linha do dono que sumiu ou foi reescrita **volta**; linha do dono removida de propósito na aba é "esquecer"; (3) o prompt do Tidy manda não tocar em linhas `<!-- yours -->`, e se o Tidy tocar o gateway repõe | vale também contra quem escreve o arquivo sem a ferramenta (o bot tem as ferramentas de arquivo) |
| Uma linha nova que o bot escreve **direto no arquivo** é julgada como se viesse da ferramenta (mesma evidência, mesmo modo): se pede aprovação ou o modo é Off, a linha sai do arquivo e vai para a fila | fechar o contorno "escrevo no arquivo e não na ferramenta" |
| Esquecer (`forgotten`) e "Don't keep" (`declined`) ficam no livro só para o bot não salvar nem perguntar a mesma coisa de novo; o dono pode "Redo" | substitui as `tombstones.json` (que ainda valem para o que já havia) |
| Linhas que já estavam no arquivo antes do #66 viram entradas "Earlier notes", **sem trava** (não dá para saber se foi o dono ou o bot) | o que o dono escrever a partir daqui trava |

### Limites conhecidos

- Sem o isolamento ligado o bot roda como o usuário e pode escrever na pasta das chaves, como já podia nas regras de aprovação e nos níveis de acesso. O isolamento esconde a pasta.
- O arquivo editado à mão num editor de texto (fora da aba) conta como linha de bot: sem como saber quem escreveu. A aba (`PUT /api/memory`) trava o que o dono salva.
- Uma linha escrita direto no arquivo fica nele até o próximo tick do vigia (cerca de 250 ms depois da mudança), mas o `<memory>` de uma sessão nova é montado pelo livro, então ela não a lê; só o próprio bot, abrindo o arquivo, a vê.
- **O que a detecção não vê** (passa como "de dentro"):
  - um script local que importa outro módulo local que vai à rede (o gateway lê o script rodado, não o que ele importa), ou que monta a URL ou o nome do módulo em tempo de execução (`__import__(nome)`, `require(variavel)`);
  - um programa compilado ou uma ferramenta que baixa sem o nome dizer (`make`, `npm run x`, `bun run build`, `npx pacote`, um binário próprio), e um comando que lê rede por um caminho que não conhecemos;
  - um arquivo baixado e gravado numa pasta que não se chama `downloads`, `inbox`, `attachments`…, lido depois em outra conversa;
  - o script lido é o de agora: se mudou desde que rodou, julga-se a versão atual;
  - o que um subagente ou um MCP desconhecido devolveu já pergunta, e não é "não visto".
- Uma sessão nova do provedor não desliga o sinal da conversa (só a compactação desliga), porque o T3 leva a conversa anterior para a sessão nova; um resumo de compactação pode ainda carregar o que veio de fora.
- O registro de trabalho (`memory/log.md`) continua buscável como está: é diário de trabalho, não memória, e não entra no `<memory>`.
- Um fato compartilhado salvo por um bot que é apagado deixa de ser lido até o dono salvar o arquivo compartilhado na aba.
- O texto que a origem mostra ("while in 'Compare VPS providers'", a mensagem do dono) vem do registro do T3, nunca do que o bot disse.
