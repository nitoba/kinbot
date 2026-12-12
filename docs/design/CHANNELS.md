# Canais de conversa: Telegram agora, WhatsApp depois (issue #74)

Status: camada de canais, adaptador do Telegram e a tela **Configurações › Canais** (Pencil seção 41) implementados. A tela e o CLI (`kinbot channels telegram …`) usam as mesmas rotas `/api/channels`. O WhatsApp é o próximo PR, pelo caminho decidido pelo dono em 2026-12-12: número pessoal como aparelho vinculado.

## O que o dono ganha

O dono conversa com os bots do Kinbot pelo Telegram como conversaria no app: texto, áudio (transcrito neste computador), foto e arquivo. A resposta volta na mesma conversa, cortada no tamanho que o Telegram aceita e com a formatação que ele mostra. Aprovações chegam com botões **Aprovar** e **Agora não**. O que o chat não consegue mostrar (cartões, diagramas, gráficos, o mapa de bots) vira uma frase curta e um link de volta ao Kinbot.

## Peças

| Arquivo | O que faz |
|---|---|
| `server/channels.mts` | O **hub**: recebe do adaptador, guarda, decide o bot, entrega ao T3, acompanha o turno, responde, anuncia pedidos, trata botões e links de uso único. Não sabe nada de Telegram. |
| `server/channel-store.mts` | Caixa de entrada e de saída no SQLite do Kinbot (`kinbot.db`), qual bot cada conversa usa, quem escreveu cada mensagem enviada, botões e links. Nada secreto: links e botões só por token aleatório (links guardados como hash). |
| `server/channel-text.mts` | Markdown → pedaços do tamanho do canal (bloco de código fechado e reaberto no corte) → HTML do Telegram. Troca diagramas e gráficos por uma frase. Puro, sem rede. |
| `server/channel-telegram.mts` | O adaptador do Telegram: Bot API oficial com *long polling* (`getUpdates`), sem webhook nem endereço público. |
| `server/channel-config.mts` | `telegram.json` na pasta de chaves: token selado com a chave do cofre, dono pareado, hash do código de pareamento, Precisa de você ligado ou não. Também o pedido do CLI, com a hora em que foi feito: o gateway descarta um pedido com mais de 60 s, e o CLI o apaga ao ser interrompido (Ctrl+C). |
| `server/channel-service.mts` | Liga config, adaptador e hub; conectar, parear, desconectar; atende o CLI. |
| `server/channel-ports.mts` | O que o hub pede ao gateway: bots, T3 (pelo pool de máquinas), nível de acesso, máscara, endereço remoto, transcrição. |
| `server/channel-routes.mts` | `/api/channels…` (para a futura tela) e `/go/<token>` (o link de uso único). |
| `server/channel-voice.mts` | Áudio → `ffmpeg` → PCM 16 kHz → `POST /api/voice/transcribe` do T3 deste computador (o mesmo caminho do ditado, #277). |
| `server/channel-cli.mts` | `kinbot channels telegram connect|pair|status|needs-you on|off|disconnect`. |

## A interface de um adaptador

Um canal novo é só um `ChannelAdapter` (em `channels.mts`); o hub não muda.

```ts
interface ChannelAdapter {
  id: "telegram" | "whatsapp";
  limits: { maxText: number; maxRendered: number; minGapMs: number; jitterMs: number; buttons: boolean };
  render(markdown: string): string;   // Markdown na marcação do canal
  plain(text: string): string;        // texto escapado para a marcação
  bold(text: string): string;
  start(receive: (m: InboundMessage) => Promise<void>): void; // só confirma ao canal depois que `receive` resolver
  stop(): Promise<void>;
  send(m: OutboundMessage): Promise<{ externalId: string }>;  // falha: ChannelSendError { retryAfterMs, permanent }
  pressed?(eventId: string, text?: string): Promise<void>;    // botão apertado (Telegram: answerCallbackQuery)
  clearButtons?(chatId: string, externalId: string): Promise<void>;
  typing?(chatId: string): Promise<void>;
  media(ref: string, maxBytes: number): Promise<{ bytes: Buffer; mime: string }>;
  status(): { state: "stopped" | "connecting" | "ok" | "offline" | "refused" | "conflict"; error: string | null; lastOkAt: string | null };
}
```

E a identidade do dono no canal (`ChannelIdentity`): `owner()`, `pairingMatches(code)`, `bindOwner(id, name)`, `needsYou()`.

Regras que o hub garante para qualquer canal:

- **Nada se perde.** A mensagem é gravada na caixa de entrada antes de o adaptador confirmar ao canal (no Telegram, o `offset` do próximo `getUpdates`). Uma parada no meio faz o canal mandar de novo, e a chave única `(canal, id externo)` descarta a cópia. A entrega ao T3 usa um `messageId` derivado do id externo, então repetir é o mesmo comando; e antes de entregar de novo (uma parada entre a entrega e a marcação) ou quando o T3 recusa, o hub pergunta ao T3 se a conversa já tem a mensagem, então nada depende de como o T3 trata um comando repetido. Ao parar, o gateway espera a passada em curso (com prazo) antes de fechar o banco. Uma mensagem que chegou com o Kinbot desligado é entregue na volta, com o aviso “você mandou isto às HH:MM”. Com o T3 fora do ar, a mensagem espera (com recuo exponencial) e o dono é avisado uma vez; depois de um dia sem conseguir, o dono é avisado e ela para. Um turno que ainda rodava quando o gateway parou é acompanhado de novo na volta.
- **Ordem.** Uma mensagem por conversa de cada vez, na entrada e na saída.
- **Só o dono.** Só a conta pareada é atendida. Estranhos e grupos são ignorados; o log diz só “uma conta que não é o dono” e o id, uma vez por hora por conta, nunca o que foi escrito.
- **Ritmo.** No máximo 30 mensagens do dono por minuto por conversa (o resto espera, nada é descartado); na saída, `minGapMs` + até `jitterMs` aleatório entre mensagens para a mesma conversa; `retry_after` do canal é respeitado.
- **Respostas longas** são cortadas em `maxText` (num parágrafo quando dá), e um bloco de código cortado é fechado e reaberto. Um pedaço que cresceu ao virar a marcação do canal (as colunas de uma tabela) além de `maxRendered` é cortado de novo; se o canal ainda o achar longo (400 “message is too long”), é cortado de novo na mesma linha da fila, sem perder a ordem.
- **Estranhos.** Uma mensagem de quem não é o dono é ignorada e perde o texto; fica só quem e quando, até a limpeza da semana.
- **O que o canal não mostra** (diagramas, gráficos, cartões `ui_show`) vira frase + link de volta.
- **Segredos.** O que o bot escreveu passa pela mesma máscara do push (#180) antes de sair.

## Telegram, passo a passo

1. **Criar o bot.** No Telegram, falar com `@BotFather`, mandar `/newbot`, escolher nome e usuário, copiar o token.
2. **Conectar.** `kinbot channels telegram connect` pede o token (do terminal ou stdin, nunca da linha de comando). O gateway confere com `getMe`; nada é salvo se o Telegram recusar. O token é selado com a chave do cofre em `telegram.json` e entra na troca de chave do cofre (`keyRotation`, `at: "sealed"`).
3. **Parear.** A resposta é um link `https://t.me/<bot>?start=<código>`, de uso único, por 15 minutos. O primeiro `/start <código>` torna aquela conta do Telegram a dona; o código é gasto. `kinbot channels telegram pair` gera outro (o dono antigo continua até outro parear).
4. **Conversar.** Por padrão a conversa vai para o **Bot Principal**. `/bots` lista a equipe com botões; `/use <nome>` troca; responder a uma mensagem de um bot continua com aquele bot. Quando há mais de um bot, a resposta começa com o nome dele.
5. **Áudio.** O áudio é baixado, convertido pelo `ffmpeg` e transcrito pelo T3 **deste** computador. O `ffmpeg` só lê o pipe (`-protocol_whitelist pipe`) e só o formato que o tipo do áudio diz (`-f ogg` para a nota de voz); um tipo fora da lista nem chega a ele. O dono vê a transcrição (“🎤 …”) e o bot recebe o texto. Sem `ffmpeg`, o dono é avisado de como resolver.
6. **Foto e arquivo** vão como anexo para a conversa do bot (como um compartilhamento), até 20 MB. Um arquivo maior (pelo tamanho que a mensagem diz, ou pelo 400 “file is too big” do Telegram) ou recusado de vez é avisado uma vez e pulado: o texto da mensagem e as mensagens seguintes seguem na hora.
7. **Aprovações.** Só o que apenas lê chega com **Aprovar** / **Agora não**: ler um arquivo, ou um comando simples da lista de `isSafeCommand` (`ls`, `cat`, `git status`…), sem nada perto de senha ou do Cofre (nomes lidos com `_`, `__` e `.` como espaço). Antes de responder, o hub lê o pedido de novo: ainda esperando, o mesmo pedido (impressão digital de `approval-rules`). Cada botão vale uma vez.
8. **O que nunca termina no Telegram:** todo o resto (uma lista de permitidos, não de proibidos): alterar arquivo, permissões, rede, apps e ferramentas conectados, interpretadores, comandos encadeados ou desconhecidos, qualquer tipo novo de pedido, pedidos de segredo, formulários de apps conectados e perguntas. Esses chegam como texto e um **link de uso único** (30 minutos) para a conversa no Kinbot, onde o login ainda é pedido. Sem acesso remoto ligado, a mensagem diz para abrir o Kinbot no computador.
9. **Precisa de você.** `kinbot channels telegram needs-you on` manda também os avisos de “esperando por você” que o push manda, mascarados como o push, com o link de uso único.
10. **Desconectar** apaga token, dono e mensagens do canal.

## Isolamento

- A ponte roda no gateway, nunca no sandbox de um bot. Um bot não recebe o token nem fala com a Bot API.
- `telegram.json` e o pedido do CLI ficam na pasta de chaves, que o wrapper de isolamento esconde inteira (docs/design/ISOLATION.md). O banco (`.botapp`) aparece vazio para um bot isolado, e não guarda nada secreto.
- A mensagem do dono vai ao T3 dentro da fila de acesso do bot (`withThreadAccess`), como a de um membro de sala: o nível do bot é confirmado antes.
- O token nunca aparece em log nem em erro: toda mensagem de erro do cliente da Bot API passa por `hideToken`.

## WhatsApp (próximo PR)

Decisão do dono (2026-12-12): **número pessoal como aparelho vinculado**, com biblioteca não oficial (Baileys ou equivalente), pareamento por QR. Grátis, mas com risco de bloqueio do número pela Meta.

Como encaixa sem mudar o hub:

- `WhatsAppAdapter implements ChannelAdapter` com `id: "whatsapp"`, `limits.buttons: false` (o hub já lista as opções numeradas de `/bots` e aceita “1”, “2”… como resposta; uma aprovação num canal sem botões vai sempre pelo link, e um número nunca a responde), `render` para `*negrito*`, `_itálico_`, ```` ``` ```` e listas, sem HTML.
- **Pareamento**: em vez do token, o adaptador mostra um QR (o app escaneia em Aparelhos conectados). A identidade do dono é o próprio número que vinculou: só a conversa **consigo mesmo** (“Mensagem para você”) ou de um número que o dono escolher é atendida; nada de grupos.
- **Sessão**: os arquivos de sessão da biblioteca ficam numa pasta do Kinbot dentro da pasta de chaves (escondida dos bots), nunca no workspace de um bot; desconectar apaga a pasta.
- **Confirmar só depois de guardar**: o `receive` do hub resolve depois da gravação; o adaptador só marca como lida/processada depois disso, e na volta pede o histórico recente que a biblioteca oferece, deixando a chave única descartar o que já entrou (o problema do OpenBot #13160, mensagens perdidas depois de reiniciar).
- **Mídia**: a biblioteca baixa o arquivo para a pasta de sessão; `media(ref)` lê de lá.

Risco de bloqueio e como manter o volume humano:

- Avisar **antes de ligar**, na tela, que um cliente não oficial pode levar ao bloqueio do número.
- Só responder ao dono, nunca iniciar conversa com outro número, nunca grupos, nunca mensagens em massa.
- `minGapMs` alto (≈ 2–4 s) com `jitterMs` aleatório, “digitando…” antes de responder, respostas longas em poucos pedaços maiores em vez de muitos pequenos, teto diário de mensagens enviadas com aviso ao dono quando chegar perto.
- Sem links encurtados e sem pré-visualização automática de links.
- Se a biblioteca reportar sessão encerrada ou bloqueio, parar de tentar, mostrar o estado e não reconectar em laço.

## A tela (Configurações › Canais)

`web/src/components/kinbot/SettingsChannels.tsx` e `ChannelsTelegram.tsx`. O Telegram conecta em três passos: o token do BotFather (colar a mensagem inteira também serve; o token vai para o cofre e a página o esquece assim que o Telegram o aceita), o link de pareamento com QR (no celular, o botão abre o Telegram) esperando o `/start`, e pronto, com **Mandar um teste**. Conectado, o cartão mostra quem responde (o bot da conversa do dono: escolhido aqui ou por `/use`), **Mandar o Precisa de você**, **Áudios viram texto aqui** (desligado, a gravação vai ao bot como arquivo), a fila, e os estados reconectando (com o que chegou com o Kinbot fora), token recusado, bot em uso por outro programa, e desconectar com confirmação. O WhatsApp aparece como “Em breve”, com o aviso de risco de bloqueio, sem botão.

Rotas a mais para a tela: `PATCH /api/channels/telegram` aceita um de `needsYou`, `voice` ou `answers`; `POST /api/channels/telegram/test` manda um oi na conversa do dono.

## O que falta

- O adaptador do WhatsApp (acima).
- Precisa de você com botões (hoje é texto + link).
- Respostas a perguntas (`user_input_request`) direto no chat; hoje vão para o Kinbot pelo link.
