# De quem é o que um bot lembra (proposta)

Status: aprovada pelo dono em 2026-12-21, as duas partes, na ordem da recomendação e depois da versão de segurança. A **parte 2 está feita**, com as mudanças que a medição pediu ([ISOLATION.md](ISOLATION.md), "As instruções do bot nas conversas com pessoas"). A **parte 1 também**: o que foi construído, e onde difere do texto aprovado, está em "O que foi construído na parte 1".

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

## O que foi medido antes de construir a parte 1

Com o Claude 2.1.346 de verdade, numa HOME de rascunho e com uma API de mentira (`server/own-memory-sessions.test.mts`):

| Pergunta | O que acontece |
|---|---|
| O texto do hook chega ao modelo? | Sim, no começo de toda sessão, sem `matcher` |
| Volta ao retomar (`--resume`)? | Sim: o hook roda de novo (`source: resume`) e o texto novo entra |
| Volta depois de `/compact`? | Sim: o hook roda com `source: compact`, e o texto está nos pedidos seguintes |
| E o texto das sessões de antes? | **Também volta.** Retomar traz tudo o que a conversa já carregou, do hook e do `AGENTS.md` de então, mesmo que o hook não diga mais nada. Só `/compact` o tira |
| O hook falha (sai com 1 ou 2, ou o programa não existe) | A sessão sobe igual, sem o texto, e o bot não fica sabendo |
| O hook demora | A sessão espera. Passado o `timeout` dele, sobe sem o texto |

O que isso decidiu:

- O hook serve, com um comando que responde pelos dois lados: se o Kinbot não dá a memória em 6 s, o próprio comando diz ao bot que ela não veio.
- **Encerrar a sessão não basta** quando alguém entra numa conversa: a retomada traria a memória de volta. A conversa recomeça num contexto novo, e o bot recebe de novo o que foi dito na sala.

## O que foi construído na parte 1

`server/own-memory.mts` guarda as duas; `own-memory-wire.mts` diz quando separar; `people-lock.mts` cuida das sessões.

**Onde fica.** Em `~/.config/kinbot/keys/<instalação>/bot-memory/<slug>/`, com o registro dela em `bot-memory-ledger/`. Não em `$KINBOT_HOME/bot-memory/`, como estava aprovado: uma versão anterior do Kinbot não esconde essa pasta, e quem voltasse à 0.12.0 abriria tudo ao shell de uma sala. A pasta das chaves toda versão esconde.

**Quem recebe.** O wrapper cria uma chave nova para cada sessão de um bot separado e a manda ao Kinbot junto com a pergunta "de quem é esta conversa?". O Kinbot só a guarda (o hash) se a conversa é do dono, e pergunta de novo a cada uso. O hook e as ferramentas `memory_*` mostram a chave. Sem chave, com uma chave que não vale mais, ou sem saber de quem é a conversa: só o que é comum. Uma sala é sempre comum, mesmo quando só o dono está nela. A arrumação da memória também: ela mexe nos arquivos da pasta do bot. Onde se sabe que só o comum vale (uma sala só do dono, a arrumação), o hook não diz nada, não espera e não fala de outra parte. Cada conversa guarda a chave da sessão atual e a da anterior, que pode ainda estar terminando.

**O que uma conversa com pessoas não acha na pasta do bot:** `memory/`, `.bot/routines/` e o `.git` (que tem as três como eram) aparecem vazios. Enquanto a memória não está separada, o wrapper tira também o bloco `<memory>` do `AGENTS.md`.

**Quando separa.** Quando alguém além do dono lê uma sala com o bot, pode falar a sós com ele ou o gerencia, e o bot pode atender pessoas. É conferido antes de cada mensagem numa conversa com pessoas, e de tempos em tempos. Passos, cada um repetível: tirar a memória do `AGENTS.md`; copiar `memory/` e o registro; escrever a do dono; deixar na comum só o que tem prova; dizer que terminou. Um processo morto no meio continua no próximo início. **A prova** é o registro do T3: a linha foi salva por `memory_remember` na conversa daquela sala, onde pessoas leem. De onde o registro da memória diz que uma linha veio não basta: para a que o bot escreveu direto no arquivo, isso é um palpite. Conta só o que foi salvo desde a primeira mensagem que a sala ainda tem: o que veio antes de "Começar de novo" ninguém que entrou depois lê. Sem prova (a conversa não existe mais, o registro não guarda mais aquela vez), a linha é do dono. Se o T3 não responde, isso não é resposta: a separação para ali e tenta de novo, e até lá as conversas com pessoas não recebem nenhuma lembrança; as do dono recebem tudo, porque nada saiu do lugar ainda. Uma tentativa sem resposta vale por um minuto para quem pedir de novo, menos para o "Tentar de novo" do dono. Uma conversa só, da qual o T3 nunca responde enquanto responde das outras, deixa de contar depois de 4 tentativas em 5 minutos: o que foi salvo nela é do dono. As notas das rotinas seguem a mesma regra, com `routine_progress_save`. Juntar e separar de novo pergunta tudo outra vez.

**As conversas de antes recomeçam.** As salas e as conversas a sós com o bot abrem um contexto novo na próxima mensagem, com o que foi dito ali contado de novo. Uma rotina presa a uma delas passa a abrir um contexto novo a cada execução. As do dono só ganham uma sessão nova, com chave.

**O que aparece na pasta do bot sem passar pelo Kinbot** (o diário, uma nota, uma linha, um título ou um bloco em `MEMORY.md`, e o que outro computador ou uma cópia restaurada trouxer) é do dono, qualquer que seja a conversa que estava rodando: adivinhar quem escreveu poria em comum o que é só dele. Só o Kinbot põe algo em comum, pelas ferramentas ou pela aba, e só isso chega a uma sessão com pessoas. O que o dono já tinha esquecido some, em vez de voltar. Uma nota escrita de novo com o mesmo título toma o lugar da anterior, que fica guardada em `older/`. Para corrigir ou tirar uma linha sua, dos dois lados, o bot usa `memory_remember` com `instead`, e só nas conversas em que está só o dono. A arrumação também: uma linha comum que ela reescreve direto no arquivo passa a ser só do dono.

**Ninguém fica sabendo.** Uma recusa numa sala usa as palavras de sempre. Algo que o dono esqueceu na parte dele e que volta numa sala espera o sim do dono, como o que vem de uma página. Quem gerencia o bot vê só a memória comum, sem etiqueta.

**A linha que só o dono vê numa sala** (`own-memory-hint.mts`): quando um bot diz claramente que não sabe, e a última mensagem tem pelo menos duas palavras raras em comum com uma lembrança que está só na parte do dono (o nome de alguém não conta, nem uma pergunta sozinha), a página do dono pede essa linha ao Kinbot e a mostra. Ela não entra na sala, no histórico, no contexto do bot nem num aviso. "Agora não" vale para aquela lembrança naquela sala.

**O `AGENTS.md` é conferido.** Antes de escrever o de um bot separado, antes de cada mensagem numa conversa com pessoas e a cada volta do vigia, o Kinbot compara o que o arquivo diz da memória com a parte comum, e o reescreve se não for exatamente ela, seja quem for que o escreveu. Numa worktree, cujo `AGENTS.md` vem de um commit antigo, a sessão com pessoas nunca recebe o bloco da memória.

**Dois computadores sincronizados** (`node-sync.mts`). As instruções e a memória de um bot separado ficam só no computador onde foi separado: não saem e não entram. O outro continua com o que tinha, inteiro, e a aba Memória dele diz em que computador a memória é guardada à parte. Um Kinbot mais antigo do outro lado continua mandando a dele, que é recusada; a dele não muda. Um computador ligado depois, que ainda não tem as instruções do bot, as recebe uma vez, só com a parte comum da memória; daí em diante são dele. Limite aceito: um Kinbot mais antigo que entra com o código e sincroniza primeiro escreve as instruções padrão dele antes de receber estas, e fica com as padrão. A aba Instruções também diz que não sincroniza. O resto do bot (nome, biblioteca, lugar) sincroniza como antes. Juntar as duas não religa a sincronização dessa memória: as duas cópias já seguiram caminhos diferentes, e na regra de hoje (vence o arquivo mais novo) uma apagaria a outra.

**O que não muda:** a memória de todos os bots já existente não é separada. Uma linha nova que vem de uma conversa do dono pede o sim dele antes, se há outras pessoas na organização.

| Situação | O que vale |
|---|---|
| Codex, Mac, Windows, isolamento desligado, bot feito de um projeto | O bot não atende pessoas, então a memória continua uma só, no `AGENTS.md`, como antes. Se o dono escreve a esse bot numa sala que outros leem, ele responde com tudo o que sabe, como hoje |
| Um bot já separado que perde o isolamento ou muda para um desses | Com outras pessoas ainda nas salas, o `AGENTS.md` fica só com o que é comum, e o dono fica sem a parte dele até voltar. Sem mais ninguém, as duas partes vão no `AGENTS.md` |
| Exportar, importar, mover um perfil | Só a memória comum vai. A do dono fica neste computador e neste perfil |
| Apagar o bot | A do dono vai para `bot-memory/.removed/`, fora do alcance de um bot novo com o mesmo nome |
| Voltar a uma versão anterior | Ela lê só a comum; a do dono fica guardada e escondida. O que o bot salvar enquanto isso fica no arquivo comum; de volta a esta versão, tudo isso passa para a parte do dono, que torna comum o que quiser |

**Fica para depois:** a pasta `people/<conversa>/`.
