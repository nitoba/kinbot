# O recibo do que um bot mudou nos apps

Decisão: DESIGN.md, 2026-12-24, seção 53 (#424). Aqui fica o que o gateway vê de verdade, porque o recibo não promete mais do que isso. Lido no código do Kinbot, no do Executor (público, UsefulSoftwareCo/executor, branch `v2`, commit `b96e676f`, a linha 2.0 ainda em teste) e na definição pública das APIs do Google, em 2026-12-24. **Nada foi conferido com uma conta real do Google.**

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
| Apagar evento | nada | pode ser lido **depois**: o Google guarda o evento como `cancelled`, com título e horário, e deixa voltar para `confirmed` |
| Mudar evento | o evento já mudado | só lendo **antes** |
| Marcadores do Gmail (lido, arquivar, lixeira) | os marcadores de depois, ou nada quando são vários | só lendo **antes** |
| Enviar e-mail | o `id` | não tem volta |

## Ler antes sem atrapalhar

Criar e apagar não esperam nada. Mudar um evento e mexer em marcadores só têm volta se o estado de antes for lido antes da chamada, e isso não dá para fazer com espera zero: lendo ao mesmo tempo, não se sabe qual chegou primeiro ao Google.

O limite escolhido é **1 segundo**, só nessas mudanças. Passou disso, falhou, ou o bot não pode ler por conta própria naquele app: a chamada segue como iria, e a linha fica com "Pedir para desfazer". Uma leitura que chega tarde é jogada fora. Nenhuma outra chamada espera. O recibo nunca impede uma chamada: o que falha nele vai para o log.

## O que fica guardado

Um arquivo por bot em `receipts/`, na pasta das chaves, fora do alcance dos bots: até 1.000 linhas, 30 dias e 4 MB. Fica o que o cartão mostra, em texto puro e com os segredos conhecidos mascarados, nunca os argumentos da chamada nem o corpo de um e-mail. O que saiu por falta de espaço ou não pôde ser lido é dito ao dono.
