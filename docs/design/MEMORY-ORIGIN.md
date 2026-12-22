# De quem é o que um bot lembra (proposta)

Status: aprovada pelo dono em 2026-12-21, as duas partes, na ordem da recomendação e depois da versão de segurança. A **parte 2 está feita**, com as mudanças que a medição pediu ([ISOLATION.md](ISOLATION.md), "As instruções do bot nas conversas com pessoas"). A parte 1 não está no código; o que já valia antes está em "O que já vale".

## O problema

Um bot tem uma memória só. O que o dono contou a ele vai para `memory/MEMORY.md`, e o `AGENTS.md` leva uma cópia desse arquivo para **toda** sessão, também a de uma sala com pessoas e a de uma conversa a sós. `memory/log.md` e `memory/notes/` ficam na pasta do bot, que o shell dele lê em qualquer conversa. Pedir ao modelo para não contar não é proteção.

O problema irmão vai no sentido contrário. Uma pessoa pode fazer o shell do bot **escrever** na pasta dele: no texto do `AGENTS.md`, em `memory/` ou em `.bot/routines/`. As sessões do dono leem isso depois e obedecem, com o Cofre e os conectores que a pessoa não tem.

**O que já vale:** no turno de uma pessoa, `memory_search` e `memory_read` não devolvem o diário nem nota cuja origem essa pessoa não lê; uma conversa a sós não escreve na memória sem o sim da pessoa; e as telas avisam que o que o bot lembra pode aparecer.

## Proposta

### 1. Duas memórias: a comum e a do dono

- **Comum:** a de hoje, na pasta do bot. Vai no `AGENTS.md` de toda sessão.
- **Só do dono:** notas e diário fora da pasta do bot, em `$KINBOT_HOME/bot-memory/<slug>/`, escondida pelo wrapper em toda sessão. Só o gateway lê e grava.

O arquivo do `AGENTS.md` é um para todas as sessões, então a parte do dono não pode ir nele. Ela chega por um hook `SessionStart` do Claude, no mesmo `settings.local.json` e pelo mesmo caminho do hook que já pergunta ao gateway pelos servidores MCP: manda a chave do bot e a conversa, e recebe as notas só se a conversa é do dono. Sem resposta, a sessão sobe sem elas e o bot diz isso.

**Conversa do dono** é a que nenhuma pessoa lê nem escreve: a principal, os chats e os ajudantes deles. Decide-se pela conversa e não pelo turno, porque o que entra numa sessão fica no contexto dela.

`memory_remember` numa conversa do dono salva na memória do dono; numa sala, na comum. A aba Memória mostra a etiqueta "Só você" e o botão **Tornar comum** (e o de volta, que avisa que o que já foi dito numa sala não se desfaz).

### 2. As instruções do bot ficam somente leitura nas conversas com pessoas

Feita. O texto abaixo é o que foi aprovado. No que foi construído, o wrapper pergunta ao gateway e a lista só vale sem resposta; `.agents/` e `CLAUDE.local.md` também ficam presos; e `.bot/tools` não fica gravável, porque o que se instala ali roda nas conversas do dono: as instalações dessas conversas vão para `.bot/people/tools`.

O gateway grava uma lista que o wrapper lê ao subir a sessão. Ela diz quais conversas têm pessoas. Nelas, `AGENTS.md`, `CLAUDE.md`, `bot.json`, `memory/` e `.bot/` sobem somente leitura, menos `.bot/tmp`, `.bot/cache` e `.bot/tools`. O bot continua salvando pelas ferramentas, que sabem de quem é o turno. Uma conversa fora da lista e que não é sabidamente do dono conta como de pessoas.

Isto fecha as instruções que o Claude carrega sozinho. **Não fecha** um script ou documento que a pessoa deixa na pasta e o dono manda usar depois, nem um `CLAUDE.md` numa subpasta. Para isso, um passo seguinte: conversas com pessoas trabalham em `people/<conversa>/`, e o resto da pasta fica somente leitura.

## Migração

1. Cada linha de `MEMORY.md` tem origem no registro da revisão. Se todas as origens são salas que pessoas leem, fica comum. O resto, inclusive o que não tem origem conhecida, vai para a do dono.
2. `log.md` inteiro e as notas de `memory/notes/` vão para a do dono. O bot começa um diário comum vazio.
3. Só acontece em bots que pessoas alcançam, ou quando a primeira passa a alcançar. Antes, uma cópia da pasta `memory/`; a aba Memória mostra o que mudou, com **Tornar comum** em lote.

O efeito visível: nas salas, o bot deixa de saber coisas que sabia. O aviso precisa dizer isso, ou parece defeito.

## Efeitos

| Onde | O que muda |
|---|---|
| Salas com pessoas | Só a memória comum, mesmo quando é o dono que escreve ali. Para usar uma nota dele, ele a torna comum |
| Rotinas | Do dono e sem sala: memória do dono. Que postam numa sala, ou criadas por uma pessoa: só a comum |
| `.bot/routines/` | As notas de progresso das rotinas do dono vão para a pasta dele; o bot continua usando a mesma ferramenta |
| Memória de todos os bots | Continua uma por organização. Uma linha que vem de uma conversa do dono passa a pedir o sim dele antes de entrar |
| Codex e outros | Sem isolamento, não atendem pessoas, então não há de quem separar: as duas memórias vão no `AGENTS.md`, como hoje. Compartilhar um deles vai exigir algo equivalente ao hook |

## Alternativas

- **Um bot por público.** Funciona hoje e é o mais seguro, mas o dono mantém dois bots e copia o que quer dividir.
- **Tirar toda a memória das conversas com pessoas.** Simples, e o bot das salas não aprende nada.
- **Decidir por turno.** Não funciona: o que o dono carregou na sala continua no contexto quando a pessoa escreve.

## Recomendação

1. Fazer primeiro a parte 2 (somente leitura nas conversas com pessoas): é a menor, e fecha o caminho em que uma pessoa usa os poderes do dono.
2. Depois a parte 1, com a memória do dono fora da pasta e entregue pelo hook.
3. Na migração, o que não tem origem conhecida é do dono.
4. Decidir pela conversa, nunca pelo turno.
5. Até lá, para assunto sensível, um bot separado do que atende pessoas.

**A medir antes de construir a parte 1:** se o texto do `SessionStart` volta ao retomar e depois de `/compact`.

**Fica para depois:** a memória só do dono (parte 1) e a pasta `people/<conversa>/`.
