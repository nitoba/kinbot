# O recibo do que um bot mudou nos apps

Decisão: DESIGN.md, 2026-12-24, seção 53 (#424). Aqui fica o que o gateway vê de verdade, porque o recibo não promete mais do que isso. Lido no código do Kinbot e no do Executor (público, UsefulSoftwareCo/executor, 1.6.12) em 2026-12-24; nada foi conferido com uma conta real do Google.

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

## O que as ferramentas devolvem

Os apps do Google no Executor vêm da API do Google. A resposta é o JSON do Google sem mudança, e `null` quando ele não devolve nada.

| Mudança | O que a resposta traz | Estado de antes |
| --- | --- | --- |
| Criar evento | o evento inteiro, com `id`, `etag` e `updated` | não precisa |
| Apagar evento | nada | pode ser lido **depois**: o Google guarda o evento como `cancelled`, com título e horário, e deixa voltar para `confirmed` |
| Mudar evento | o evento já mudado | só lendo **antes** |
| Marcadores do Gmail (lido, arquivar, lixeira) | os marcadores de depois, ou nada quando são vários | só lendo **antes** |
| Enviar e-mail | o `id` | não tem volta |

## Ler antes sem atrapalhar

Criar e apagar não esperam nada. Mudar um evento e mexer em marcadores só têm volta se o estado de antes for lido antes da chamada, e isso não dá para fazer com espera zero: lendo ao mesmo tempo, não se sabe qual chegou primeiro ao Google.

O limite escolhido é **1 segundo**, só nessas mudanças. Passou disso, falhou, ou o bot não pode ler por conta própria naquele app: a chamada segue como iria, e a linha fica com "Pedir para desfazer". Uma leitura que chega tarde é jogada fora. Nenhuma outra chamada espera. O recibo nunca impede uma chamada: o que falha nele vai para o log.

## O que fica guardado

Um arquivo por bot em `receipts/`, na pasta das chaves, fora do alcance dos bots: até 1.000 linhas, 30 dias e 4 MB. Fica o que o cartão mostra, em texto puro e com os segredos conhecidos mascarados, nunca os argumentos da chamada nem o corpo de um e-mail. O que saiu por falta de espaço ou não pôde ser lido é dito ao dono.

## Desfazer

O caminho de volta é uma tabela curta (`server/receipt-ways.mts`). Fora dela não há "Desfazer": o bot pode ser pedido para tentar, ou não tem volta (enviado, pago, publicado).

| O bot | O Kinbot faz | Não vale quando |
| --- | --- | --- |
| criou um evento | apaga o evento | tem convidados |
| apagou um evento | volta o evento para `confirmed` | tem convidados, se repete, é de outra pessoa ou o Google não o devolve mais |
| mudou um evento | põe de volta só os campos que mudaram (título, lugar, início, fim, cor, ocupado, visível) | tem convidados, se repete, ou mudou outro campo: a descrição, por exemplo, teria de ser guardada, e o cartão não a mostra |
| mexeu em marcadores do Gmail | devolve a cada e-mail os marcadores que ele perdeu e tira os que ganhou | são mais de 100 e-mails |

- **Os valores são fixos.** Ficam na linha do recibo quando a mudança é feita. A página manda só o número da linha.
- **Olha antes e olha depois.** Se já voltou, não faz nada. Se alguém mudou o evento, diz quando e não mexe; "Desfazer assim mesmo" vale só para a versão que a pessoa viu. Depois de mandar, o que conta é o que está no app, não a resposta do pedido.
- **Uma vez só.** Um toque de cada vez por linha: duas pessoas ou duas páginas recebem o mesmo resultado, com o nome de quem desfez.
- **Escrito antes de feito.** Se o Kinbot parar no meio, a linha fica "Não sei se voltou" e nada é repetido sozinho.
- **24 horas** no relógio do servidor. Depois o recibo fica, com "Pedir para desfazer".
- **O nível do bot vale.** Se a ferramenta da volta está em Não, o Kinbot não desfaz. Se está em Pedir aprovação, o toque da pessoa é a aprovação.
- **Quem vê e quem toca.** O dono do servidor, tudo. Uma pessoa vê só o que foi feito com certeza numa sala que ela lê, sem valores; vê os valores e desfaz quem poderia aprovar ali. Ninguém além do dono vê o que veio de uma conversa dele ou de uma conversa a sós.
- **Pedir para desfazer** é uma mensagem da pessoa ao bot, com a hora, o app e a ferramenta. O título de um evento ou o assunto de um e-mail não vão nela: seriam palavras de um estranho faladas em nome da pessoa.
