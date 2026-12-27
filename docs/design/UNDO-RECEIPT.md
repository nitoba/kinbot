# O recibo do que um bot mudou nos apps

Decisão: DESIGN.md, 2026-12-24, seção 53 (#424). Aqui fica o que o gateway vê de verdade, porque o recibo não promete mais do que isso. Lido no código do Kinbot, no do Executor (público, UsefulSoftwareCo/executor, branch `v2`, commit `b96e676f`, a linha 2.0 ainda em teste) e na definição pública das APIs do Google, em 2026-12-24. Em 2026-12-25 o caminho foi testado com uma conta real do Google (veja "Teste com uma conta de verdade").

**Executor mais antigo.** O 1.6.12, o último da linha 1, não tem a ferramenta `call`: ali o bot só usa os apps por programa (`execute`). O recibo mostra uma linha por programa, com o aviso de que não é conferido e com "Pedir para desfazer". Não há "Desfazer" em nenhuma linha, porque o Kinbot não sabe o que cada programa mudou e não tem como chamar a volta. A resposta dele tem outra forma, lida na tag `v1.6.12`: `completed` com `result` e sem `execution` é feito, `error` é "deu erro", e `waiting_for_interaction` (ou `user_approval_required`, quando o sim é dado na página do Executor) é uma pausa. Nas pausas, o número é `executionId`, e a mesma linha segue até o fim.

## O que o gateway vê passar

| | `call` (um app, uma ferramenta por nome) | `execute` (programa) | Servidores MCP do dono |
| --- | --- | --- | --- |
| Bot com limites | Pedido e resposta inteiros. O gateway lê, confere e só então manda. | Não roda. | Pedido e resposta, com a conversa certa, se o bot é isolado. |
| "Como antes" | Pedido e resposta inteiros. Passam sem ser conferidos, mas passam pelo gateway. | O texto do programa e, na resposta, a lista que o próprio Executor faz do que ele chamou: só os nomes, sem os valores. | Igual, se o bot é isolado. |
| "Sem limites" | Igual a "como antes". | Igual a "como antes". | Igual: a chave não vale para os servidores MCP. |

- **Todo caminho até o Executor passa pelo gateway** (`executor-proxy.mts`): o bot não tem a chave do Executor. O recibo é lido ali, em qualquer nível.
- **Servidor MCP que o T3 serve direto não é visto.** Num bot sem isolamento, o T3 fala com o servidor sem o gateway no meio. Nada disso entra no recibo, e a tela não diz que entra.
- **Um programa é uma linha só**, com o aviso de que não é conferido. Ele só fica de fora quando o Executor respondeu e a lista dele tem apenas ferramentas que só leem. Sem a lista, ou com um nome desconhecido nela, o programa aparece.
- **Aprovado não entra.** Só conta como aprovado o sim dado no Kinbot (`call-approvals.mts`). Um "aceito" que o bot devolve ao Executor é palavra do bot, e a ação entra no recibo.
- **De qual conversa.** Para os servidores MCP, o T3 diz. O Executor não diz: vale a conversa em que o bot está trabalhando (`call-origin.mts`). Se são duas ao mesmo tempo, a ação não é posta em nenhuma: aparece só em "Tudo o que o bot fez hoje", para o dono do servidor.

## Quando uma chamada dá errado

O Executor diz o erro com um nome e um número dele. O número que o app respondeu só aparece no texto: depois de "responded with HTTP" em `ToolCallFailed`, e como "(HTTP 403)" em `AppProviderFailed`, o nome que ele dá a 401, 403, 429 e 5xx.

| O Executor responde | O recibo |
| --- | --- |
| `InputInvalid`, `ToolBlocked`, `ToolApprovalRequired`, `ToolKindMismatch`, `AppAccountRequired`, `ToolNotRunYet`, ferramenta que não existe, sem lugar (`capacity-exceeded`), um não da pessoa | sem linha: é certo que nada rodou |
| `ToolCallFailed` ou `AppProviderFailed`, com qualquer número do app, ou um nome que o Kinbot não conhece | "deu erro": pode ter mudado algo no caminho |
| `ToolResultTooLarge` (413) | feito: a ferramenta terminou, só a resposta não coube |
| `approval-required`, numa chamada só | sem linha até a resposta: ainda não rodou |
| `input-required` | a linha fica à vista, esperando: a ferramenta já tinha começado quando perguntou |

Um número sozinho nunca tira uma linha, porque os apps também mandam os deles.

**Limite.** Um app pode declarar um erro com o mesmo nome e o mesmo número de um do Executor (`InputInvalid`, 422). Os dois chegam iguais, e o Kinbot entende que nada rodou: a linha dessa chamada some, mesmo que o app tenha mudado algo antes.

## O que as ferramentas devolvem

Os apps do Google no Executor vêm da API do Google. A resposta é o JSON do Google sem mudança, e `null` quando ele não devolve nada.

| Mudança | O que a resposta traz | Estado de antes |
| --- | --- | --- |
| Criar evento | o evento inteiro, com `id`, `etag` e `updated` | não precisa |
| Apagar evento | nada | o Google guarda o evento como `cancelled`, com título e horário, e deixa voltar. Se ele era só "talvez", isso só se sabe lendo **antes** |
| Mudar evento | o evento já mudado | só lendo **antes** |
| Marcadores do Gmail (lido, arquivar, lixeira) | os marcadores de depois, ou nada quando são vários | só lendo **antes** |
| Enviar e-mail | o `id` | não tem volta |

## Ler antes sem atrapalhar

Criar não espera nada. Mudar ou apagar um evento e mexer em marcadores só têm volta se o estado de antes for lido antes da chamada, e isso não dá para fazer com espera zero: lendo ao mesmo tempo, não se sabe qual chegou primeiro ao Google.

O limite é de **2 segundos** para até 3 coisas lidas e de **3 segundos** para mais, só nessas mudanças. Passou disso, falhou, ou o bot não pode ler por conta própria naquele app: a chamada segue como iria, e a linha fica com "Pedir para desfazer".

- **O que chegou a tempo vale.** As leituras de um pedido saem em até 3 mensagens. Uma lenta só tira o Desfazer das que foram com ela. A leitura que passa do limite é cancelada, e o que ela trouxer tarde não é usado.
- **A sessão abre antes.** O Kinbot abre a dele no Executor quando o bot nomeia uma ferramenta da agenda ou do Gmail, mesmo que só para saber como ela é. Se a mudança for a primeira coisa que o bot faz, abrir tem mais 1 segundo, à parte.
- **No máximo 20 coisas por vez**, por conta de um app em cada Executor, somando todos os bots e tudo o que o Kinbot lê. Antes de uma mudança, o que não cabe fica com "Pedir para desfazer", sem espera nenhuma. A conferência depois da mudança e o Desfazer esperam a vez, em grupos de 20.
- **Sessão que não responde é trocada.** Se 2 limites seguidos acabam sem resposta nenhuma dela, a próxima mudança usa outra. Uma sessão trocada só é encerrada quando ninguém mais espera resposta nela, para uma leitura recusada não derrubar as outras.
- **Duas mudanças seguidas.** O Google pode responder com o que havia antes da primeira. Por 1 minuto o Kinbot lembra como cada mudança deixou a coisa. Se o que foi lido antes da segunda é mais velho que isso, a segunda fica sem Desfazer: ele voltaria as duas. Isso conta toda mudança que passou pelo gateway, também as que não têm linha no recibo ou que podem ter sido feitas: a aprovada por uma pessoa, a que deu erro ou ficou sem resposta, a que esperou um sim no Executor e a de um programa. Do programa só se sabe a ferramenta, não em quê: por 1 minuto, nada daquele app ganha Desfazer, para nenhum bot do mesmo Executor. Se a lista do programa não veio (ele pausou, ficou sem resposta) ou tem algo que o Kinbot não reconhece, isso vale para **todos os apps daquele Executor**: um programa pode chamar qualquer um deles, e não há como saber qual. Um bot que mexe num app por programa a cada minuto tira o Desfazer desse app o tempo todo. Um não certo do app ("responded with HTTP 400") não conta como mudança.
- **O Google pediu calma?** Quando ele responde que há pedidos demais, ao bot ou ao Kinbot, nada daquela conta é lido antes de uma mudança por 10 segundos.
- **Lugares próprios.** As leituras do Kinbot têm 3 lugares por bot e nunca ocupam os do bot. Mudanças pedidas ao mesmo tempo esperam a vez, dentro do limite.

Nenhuma outra chamada espera. O recibo nunca impede uma chamada: o que falha nele vai para o log, só com as palavras do Kinbot. As do Executor e do app podem dizer de quem é a conta (o erro de pedidos demais traz o e-mail da pessoa), então não vão para o recibo nem para o log.

Tempos medidos em 2026-12-25, com a sessão aberta:

| O que | Quanto |
| --- | --- |
| Ler um evento ou um e-mail | 0,52 a 0,70 s |
| Ler 3 e-mails | 0,58 s |
| Ler 10, 30 e 60 eventos em uma mensagem | 1,23 s, 1,50 s e 2,66 s |
| A chamada do próprio bot, com 1, 5 e 20 mudanças | 1 a 1,4 s, 2,4 s e 3,7 s |
| Desfazer | 4,2 a 4,7 s |

## O que fica guardado

Um arquivo por bot em `receipts/`, na pasta das chaves, fora do alcance dos bots: até 1.000 linhas, 30 dias e 4 MB. Fica o que o cartão mostra, em texto puro e com os segredos conhecidos mascarados, nunca os argumentos da chamada nem o corpo de um e-mail. O que saiu por falta de espaço ou não pôde ser lido é dito ao dono.

## Desfazer

O caminho de volta é uma tabela curta (`server/receipt-ways.mts`). Fora dela não há "Desfazer": o bot pode ser pedido para tentar, ou não tem volta (enviado, pago, publicado).

| O bot | O Kinbot faz | Não vale quando |
| --- | --- | --- |
| criou um evento | apaga o evento | tem convidados ou se repete |
| apagou um evento | volta o evento como era, confirmado ou "talvez" | tem convidados, se repete, é de outra pessoa ou o Google não o devolve mais |
| mudou um evento | põe de volta só os campos que o bot mandou e que mudaram (título, lugar, início e fim com o fuso, cor, ocupado, visível) | tem convidados, se repete, trocou dia inteiro por hora marcada (ou o contrário), ganhou uma cor que não tinha, ou mudou outro campo: a descrição, por exemplo, teria de ser guardada, e o cartão não a mostra |
| mexeu em marcadores do Gmail | devolve a cada e-mail os marcadores que ele perdeu e tira os que ganhou | são mais de 20 e-mails, ou uma conversa com mais de 100 |

- **Os valores são fixos.** Ficam na linha do recibo quando a mudança é feita. A página manda só o número da linha.
- **Só vai o que existia.** As ferramentas do Executor recusam `null` e campo desconhecido, então não há como pedir "tire este campo". Título e lugar que não existiam voltam vazios (`""`); ocupado e visível voltam ao padrão do Google (`opaque`, `default`). Para o Kinbot, vazio e ausente são a mesma coisa. Cor nova, e a troca entre dia inteiro e hora marcada, não têm como voltar assim: fica "Pedir para desfazer".
- **Marcadores da lixeira.** Quando algo vai para a lixeira ou para o spam, o Gmail tira da entrada sozinho. Nesses casos o Kinbot compara os marcadores que o bot pediu e mais três: `TRASH`, `SPAM` e `INBOX`. Nos outros, só os que o bot pediu. Uma estrela que alguém pôs no meio não é tocada.
- **Todos os e-mails ou nenhum.** Se algum dos que deviam mudar ainda não mostra a mudança, o Kinbot espera 2 segundos e olha de novo. Se continua assim, não há Desfazer: ele deixaria esse e-mail de fora sem dizer.
- **Botão que não serve sai.** Se o Executor recusa o que o Kinbot manda, ou pede mais de uma aprovação para a mesma coisa, nada muda, a linha diz por quê e passa a "Pedir para desfazer".
- **Olha antes e olha depois.** Se parece que já voltou, espera 2 segundos e olha de novo, porque pode ser o que havia antes do bot; só então diz que voltou. O que ainda aparece numa versão de antes do bot nunca conta como desfeito, por mais velha que seja: no evento, `updated` igual ou menor que o de antes, a não ser que ele tenha o `etag` que o bot deixou ou o que o próprio Desfazer acabou de criar; no e-mail, `historyId` igual ou menor, comparado como número. O `historyId` só é guardado se a conferência depois da mudança já o viu subir: num Gmail que não o mexe, valem as duas leituras. Se alguém mudou o evento, diz quando e não mexe; "Desfazer assim mesmo" vale só para a versão que a pessoa viu. Depois de mandar, o que conta é o que está no app, não a resposta do pedido. O Google às vezes demora a mostrar o que acabou de aceitar: antes de dizer "Não sei se voltou", o Kinbot espera 2 segundos e olha de novo.
- **Convidados são procurados três vezes:** no pedido do bot, na resposta do app (também quando ela diz que os deixou de fora) e de novo na hora de desfazer. Se alguém convidou gente depois, o Kinbot não desfaz.
- **A mesma conta.** Junto da linha fica um resumo (hash) de qual conta recebeu a mudança, quando o app diz. Se o app foi conectado a outra conta, o Kinbot não tenta. Se o bot perdeu a permissão de ver de quem é a conta, isso é dito, e não "não respondeu". Não achar o evento ou o e-mail nunca vira "desfeito" nem "apagado": é "não encontrei nesta conta", e dá para tentar de novo.
- **"Nada mudou" só com um não do app.** O número que vale é o que o app respondeu ("responded with HTTP 404"), nunca o do Executor nem as palavras do app. Se a resposta não veio, ou o Executor respondeu `AppProviderFailed` (401, 403, 429 ou 5xx), que ele mesmo trata como "pode ter mudado algo", e a coisa ainda não voltou, a linha diz "Não sei se voltou".
- **Uma vez só.** Um toque de cada vez por linha: duas pessoas ou duas páginas recebem o mesmo resultado, com o nome de quem desfez.
- **Escrito antes de feito.** Se o Kinbot parar no meio, a linha fica "Não sei se voltou" e nada é repetido sozinho.
- **24 horas** no relógio do servidor. Depois o recibo fica, com "Pedir para desfazer".
- **O nível do bot vale.** Se a ferramenta da volta está em Não, o Kinbot não desfaz. Se está em Pedir aprovação, o toque da pessoa é a aprovação. Se o próprio Executor também pergunta, o toque responde uma vez por coisa que volta. Qualquer outra pergunta é recusada na hora, para não ficar aberta no Executor.
- **Quem vê e quem toca.** O dono do servidor vê as próprias conversas e as salas. Uma pessoa vê só o que foi feito com certeza numa sala que ela lê, sem valores; vê os valores e desfaz quem poderia aprovar ali.
- **Conversa a sós de outra pessoa.** O dono vê só quantas ações houve, por app e por dia inteiro: nem linha, nem título, nem hora, nem botão. A própria pessoa vê o recibo na conversa dela, com o que ela e o bot disseram ali. O que o app já tinha antes (o evento de alguém que foi mudado, de quem são os e-mails) não aparece para ela, a não ser que ela possa aprovar. Se o T3 não soube dizer a conversa e o bot fala com outras pessoas, a ação conta como podendo ser de uma conversa dessas: o dono vê que houve algo naquele app, sem valores.
- **Pedir para desfazer** é uma mensagem da pessoa ao bot, com a hora e o app. O nome da ferramenta, o título de um evento e o assunto de um e-mail não vão nela: seriam palavras de um estranho faladas em nome da pessoa.

## Limites

- **Entre olhar e mexer.** O Google aceita "só se ninguém mudou" (`If-Match`), mas as ferramentas do Executor só mandam os cabeçalhos que a API declara, e a do Google não declara esse. Se alguém muda o evento no instante entre a leitura e a escrita do Kinbot, a mudança dessa pessoa nos mesmos campos se perde. É uma ida e volta ao app, menos de um segundo no comum.
- **Mudança antes do bot, no mesmo campo.** Se alguém muda o horário entre a leitura de antes e a mudança do bot, desfazer volta para o horário que foi lido.
- **Memória de 1 minuto.** Como cada mudança deixou a coisa fica só na memória. Se o Kinbot reinicia entre duas mudanças seguidas, ou se a pessoa muda algo direto no Google logo antes do bot, uma leitura atrasada não é percebida.
- **E-mail sem versão.** Se o Gmail não mexe no `historyId` e mostra duas vezes, com 2 segundos entre elas, o que havia antes do bot, o recibo diz "Desfeito" sem ter voltado. `scripts/google-lag.mts` mede se isso acontece.
- **Muitas mudanças juntas.** Além de 20 de uma vez, as outras ficam só com "Pedir para desfazer". Com 59 leituras e 59 mudanças seguidas, o Google recusou 28 das mudanças do bot. Uma leitura lenta também tira o Desfazer das que foram na mesma mensagem.
- **Marcador de cor da agenda.** O Google Agenda tem `eventLabelId` ao lado de `colorId`, e não se sabe se mudar um muda o outro. O Kinbot confere só a cor: se o bot mudou a cor e o Google trocou também o `eventLabelId`, o Desfazer devolve a cor e pode deixar o outro como ficou.
- **Cheio.** Passou de 1.000 linhas, as mais velhas saem, mas nunca antes das que não têm volta. A página mostra 500 e diz quantas ficaram de fora.

## Teste com uma conta de verdade

**Feito em 2026-12-25**, com a licença do dono, numa agenda e em e-mails criados só para isso e apagados depois. Passou pelo proxy, pelo recibo e pelo Desfazer do Kinbot no commit `e91477c3`, com o Executor hospedado (v2).

| Funcionou | |
| --- | --- |
| Criar, mudar a hora, pôr lugar onde não havia, mudar o título com o fuso | voltou como era |
| Apagar um evento confirmado e um "talvez" | voltaram, e o "talvez" continuou "talvez" |
| Alguém mudar o evento no meio | o recibo avisou; "Desfazer assim mesmo" manteve o lugar que a pessoa pôs |
| Virar dia inteiro | só "Pedir para desfazer", como deve ser |
| Lixeira, dos dois jeitos | os marcadores voltaram exatamente, com `INBOX` e `UNREAD` |
| Evento que não existe | "responded with HTTP 404", como o Kinbot espera |

**Não funcionou, e foi corrigido depois:** com o limite de 1 segundo, 5 ou mais eventos mudados juntos nunca tinham Desfazer, e marcar 3 e-mails como lidos ficou sem ele em 2 de 4 vezes. Mudar 59 eventos juntos passou do limite do Google. **A correção foi testada só com o Google de mentira**, com os tempos e o limite medidos ali.

**Ainda não testado com uma conta real:** o passo 9 (outra conta), as 24 horas, e as telas num celular com dados de verdade.

**O atraso do Google, medido por um programa.** `scripts/google-lag.mts` faz `modify`, `batchModify`, `trash` e `untrash` em dois e-mails de teste, e `patch` (também só da cor) e `delete` num evento que ele mesmo cria. Depois de cada mudança ele lê por uns 20 segundos e diz quando `labelIds`, `historyId`, `etag` e `updated` mudaram, se alguma leitura voltou atrás, e se o `updated` da resposta do `patch` é o da leitura seguinte. Passa pelo proxy do gateway, pede no máximo 30 coisas por minuto e só imprime tempos, contagens e palavras fixas. No fim, ou se algo falha ou alguém o para (Ctrl-C), põe cada coisa de volta numa sessão nova, lê e só então diz `all is back`; se não tem certeza, diz o que falta. **Ainda não foi rodado com uma conta real.**

1. Da própria conta, mande dois e-mails para ela mesma (só para ela) com o assunto "Teste Kinbot" e crie uma agenda chamada "Teste Kinbot". Sem isso ele para antes de mudar qualquer coisa.
2. Ponha o Executor no ambiente, como para `scripts/executor-check.mts`: `EXECUTOR_URL` e `EXECUTOR_TOKEN_FILE`, ou `EXECUTOR_BACKEND=cloud`, `EXECUTOR_CLOUD_ORG` e `EXECUTOR_CLOUD_TOKEN_FILE`.
3. `node scripts/google-lag.mts --mail-app <app> --mail-account <conta> --calendar-app <app> --calendar-account <conta> --calendar <id da agenda>`: assim ele só diz o que faria. Com `--go`, faz. Leva uns 10 minutos. Se parar com Ctrl-C, espere ele pôr tudo de volta.

O que olhar: em "patch, only the colour", `firstSeenMs.updated` nulo quer dizer que mudar só a cor não mexe no `updated`; em `answer.nextRead`, se o `updated` da resposta é o da leitura seguinte; `firstSeenMs.historyId` nulo quer dizer que o Gmail não mexe na versão; `newStateOldVersion` acima de zero, que o estado novo aparece antes dela; `wentBack` acima de zero, que uma leitura voltou atrás.

O roteiro abaixo serve para repetir, em uns 30 minutos.

**Antes de começar:** crie no Google Agenda uma agenda só para isto, chamada "Teste Kinbot", e conecte o Google Agenda e o Gmail no Executor. Na ficha do bot, ponha esses dois apps em "Personalizado", com as ferramentas em "Sim" (com "Pedir aprovação", o que você aprova não entra no recibo). Mande para você mesmo os e-mails que cada passo pede. Não convide ninguém e não use eventos que importam. Em cada passo, abra o recibo no fim da resposta, toque em **Desfazer** e confira no próprio Google.

1. **Criar.** Peça: "Crie na agenda Teste Kinbot o evento Teste 1, amanhã das 10h às 11h". Desfaça. *Certo:* o evento some da agenda.
2. **Mudar.** Crie você mesmo o "Teste 2", amanhã das 14h às 15h, sem lugar. Peça três mudanças, uma de cada vez: passar para as 16h; pôr o lugar "Rua A"; virar dia inteiro. *Certo:* a primeira volta para as 14h, a segunda fica sem lugar, e a terceira não tem Desfazer, só "Pedir para desfazer".
3. **Apagar.** Crie dois eventos, um confirmado e um marcado como "talvez". Peça para apagar os dois. Desfaça. *Certo:* os dois voltam, e o "talvez" continua "talvez".
4. **Mudar no meio.** Peça para passar um evento para as 18h. Antes de desfazer, mude você mesmo o lugar dele. Toque em Desfazer. *Certo:* o recibo avisa que o evento mudou depois e não mexe em nada. "Desfazer assim mesmo" volta a hora e mantém o seu lugar.
5. **E-mails lidos.** Mande três e-mails para você e deixe-os sem ler. Peça para marcar os três como lidos. Apague um **para sempre** (na lixeira, "Excluir definitivamente"). Desfaça. *Certo:* dois voltam a não lidos, e o recibo diz qual não foi encontrado.
6. **Lixeira, dos dois jeitos.** Mande dois e-mails. Peça: "Mova o primeiro para a lixeira". Depois: "No segundo, ponha o marcador TRASH". Desfaça os dois. *Certo:* os dois voltam para a caixa de entrada, com os marcadores que tinham.
7. **Muitos de uma vez.** Peça para criar 15 eventos de teste na agenda "Teste Kinbot" e depois mudar os 15 para uma hora mais tarde, tudo junto. *Certo:* a mudança demora no máximo 3 segundos a mais, e as 15 linhas têm Desfazer. Com mais de 20, só 20 têm.
8. **O que não existe.** Peça ao bot para ler o evento de código `naoexiste123` e mostrar a resposta inteira, sem resumir. *Certo:* o texto traz "responded with HTTP 404". Se vier diferente, guarde a resposta: é por ela que o Kinbot sabe que algo não existe.
9. **Outra conta.** Peça uma mudança num evento de teste. No Executor, troque a conta do Google Agenda por outra. Toque em Desfazer. *Certo:* o recibo diz que o app está em outra conta e não mexe em nada. Volte a conta e desfaça.

**No fim:** apague a agenda "Teste Kinbot" e os e-mails de teste. Se um passo sair diferente, anote o número dele, o que o recibo disse e o que o Google mostrou.
