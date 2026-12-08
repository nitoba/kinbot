# Memória dos bots no ai-memory do Kinbot (issue #112, passo 1: buscar e ler)

Status: passo 1 implementado. O passo 2 (#66, propostas de escrita aprovadas pelo dono) vem depois. A proposta original está no primeiro comentário da #112; esta página guarda o que foi decidido, o que foi **medido** e como atualizar o ai-memory.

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
