# Canais de conversa: Telegram e WhatsApp (issue #74)

Status: camada de canais, adaptadores do Telegram e do WhatsApp e a tela **Configurações › Canais** (Pencil seção 41) implementados. A tela e o CLI (`kinbot channels telegram …`) usam as mesmas rotas `/api/channels`. O WhatsApp vai pelo caminho decidido pelo dono em 2026-12-12: o número pessoal como aparelho vinculado (só pela tela; o CLI não tem WhatsApp).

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
| `server/channel-whatsapp.mts` | O adaptador do WhatsApp: só a conversa do dono consigo mesmo, ritmo de pessoa, teto do dia. Fala com a biblioteca pela interface `WhatsAppLibrary` (os testes usam uma falsa). |
| `server/channel-whatsapp-baileys.mts` | A biblioteca de verdade (Baileys), carregada por `import()` só quando o WhatsApp roda. |
| `server/channel-whatsapp-config.mts` | `whatsapp.json` na pasta de chaves: a sessão do aparelho vinculado e as referências dos arquivos recebidos seladas com a chave do cofre; quem vinculou, quando, as chaves da tela e por que a conexão caiu. |
| `server/channel-whatsapp-service.mts` | Liga config, adaptador e hub; conectar por QR (depois do aviso de risco), sessão caída, desconectar. |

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

## Horário de silêncio e regras de notificação (#316)

As regras de **Configurações › Notificações** (#289: horário de silêncio com a exceção do que expira, escolhas por tipo, bot silenciado) valem também para o que a camada de canais manda **por conta própria**: hoje, os avisos de Precisa de você (`needsYou` do hub, que recebe o mesmo envio do push e pergunta ao gateway pela porta `notifyPolicy`, as mesmas regras e o mesmo bot silenciado que o push usa).

- **Bot silenciado**: o aviso não sai, nem agora nem depois, e não fica guardado. O pedido continua em Precisa de você, que lê as conversas, não os envios.
- **Dentro do horário de silêncio**: o aviso é **segurado** na tabela `channel_held` (um por canal e por pedido; o mesmo pedido de novo troca o anterior; um reinício não perde). Passa na hora só o pedido que expira antes de o horário acabar, quando o dono deixou essa exceção ligada.
- **Quando o horário acaba** (ou o dono o desliga), o hub manda **um resumo curto** por canal: quantas coisas esperaram, até cinco linhas (“…e mais N”) e um link de uso único (para o pedido, se é um só; para o Kinbot, se são vários). Fora do resumo ficam o pedido já respondido (o “resolved” do push apaga o que estava guardado), o que expirou, o que o dono silenciou nesse meio-tempo e o canal que desligou o Precisa de você. Se as regras não puderem ser lidas, nada é solto nem perdido: continua guardado.
- **Não é aviso, sempre sai**: a resposta a uma mensagem que o dono acabou de mandar e o que surge no turno dela (pedido com botões, “você mandou isto às…”, “guardei sua mensagem”). O dono está na conversa; segurar isso a travaria.

## Isolamento

- A ponte roda no gateway, nunca no sandbox de um bot. Um bot não recebe o token nem fala com a Bot API.
- `telegram.json` e o pedido do CLI ficam na pasta de chaves, que o wrapper de isolamento esconde inteira (docs/design/ISOLATION.md). O banco (`.botapp`) aparece vazio para um bot isolado, e não guarda nada secreto.
- A mensagem do dono vai ao T3 dentro da fila de acesso do bot (`withThreadAccess`), como a de um membro de sala: o nível do bot é confirmado antes.
- O token nunca aparece em log nem em erro: toda mensagem de erro do cliente da Bot API passa por `hideToken`.
- A sessão do WhatsApp mora em `whatsapp.json`, na mesma pasta de chaves, selada; um bot não a lê nem fala com o WhatsApp. O registro da biblioteca só escreve os erros dela, sem os dados que vêm junto (que podem ter texto).

## WhatsApp, passo a passo

Decisão do dono (2026-12-12): **número pessoal como aparelho vinculado**, pareamento por QR, grátis, com risco de bloqueio do número pela Meta.

**A biblioteca.** [Baileys](https://github.com/WhiskeySockets/Baileys) (`baileys`, licença MIT), versão **7.2.0 fixa** em `server/package.json`. É a biblioteca não oficial de WhatsApp Web multi-aparelho mais usada e mantida em Node (WhiskeySockets; a linha 7 saiu em 2026-12-01 e recebe correções toda semana), fala o protocolo direto por WebSocket, sem navegador, e roda no Bun e no Node. As dependências dela vêm todas dos mesmos mantenedores ou de pacotes comuns (`ws`, `pino`, `protobufjs`); os scripts de instalação que o Bun bloqueia (conferência de versão do Node) não fazem falta. Atualizar a versão é uma decisão: a biblioteca muda rápido, e uma versão nova pode mudar o comportamento perante o WhatsApp.

1. **Conectar.** Em **Configurações › Canais**, o cartão do WhatsApp mostra primeiro o risco de bloqueio. **Conectar com QR** manda `{ risk: true }`: sem isso o gateway recusa. A biblioteca só é carregada (e só abre conexão) a partir daqui.
2. **Escanear.** A tela desenha o QR que o gateway recebe (renovado a cada ~20 s) com os três passos: abrir o WhatsApp no celular, **Aparelhos conectados › Conectar**, apontar para o código. O número que escaneou é o dono; não existe outro jeito de virar dono (`pairingMatches` sempre recusa). O QR que expira sem ser lido encerra a tentativa (“Gerar outro”).
3. **Conversar.** Só o que o dono manda **para si mesmo** (“Mensagem para você”) vira pedido; a resposta volta nessa mesma conversa. `/bots`, `/use` e responder a uma mensagem de um bot funcionam como no Telegram; sem botões, `/bots` vem numerado e “1”, “2”… escolhem da lista (e só dela).
4. **Aprovações** vão sempre pelo **link de uso único**: no WhatsApp nada é aprovado no chat, e um número nunca responde uma aprovação.
5. **Áudio.** A nota de voz (Ogg/Opus, `ptt`) é baixada depois de o tamanho ser conferido e transcrita neste computador, como no Telegram (`-f ogg`). Foto, vídeo e documento vão como anexo até 20 MB; o tamanho que a mensagem diz é conferido **antes** de baixar, e o download para ao passar do limite.
6. **Desconectar** tira o Kinbot dos aparelhos conectados do celular (quando alcança o WhatsApp) e apaga sessão, dono e mensagens do canal. Quando não alcança (sem rede, ou um QR novo por cima de uma sessão que não conecta), o cartão pede para remover o Kinbot em **Aparelhos conectados** no celular, até o próximo vínculo.

**Só o dono, nada guardado de outros.** O adaptador descarta, antes do hub, tudo que não é a conversa do dono consigo mesmo: mensagens de outras pessoas, grupos, status, transmissões, canais, as conversas do dono com outros, reações, figurinhas, edições e o que veio antes do vínculo. Nada disso entra no banco, nem quem mandou. Quem decide é a conversa (`remoteJid`), que tem de ser o próprio dono (pelo número ou pelo LID): o Baileys 7.2.0 põe em `remoteJidAlt` o outro id de **quem mandou**, que é o dono em tudo que ele escreve, até para um amigo, então esse campo só confirma, nunca admite. Mensagens entre os aparelhos do próprio dono (`category: "peer"`: sincronização, chaves, sem destinatário), status e listas de transmissão ficam de fora. O que o Kinbot mandou nunca volta como pedido: os ids são os da própria biblioteca (como os de qualquer WhatsApp Web, sem marca de automação), e o Kinbot reconhece os seus por uma lista; as últimas 50 mensagens ficam seladas para o celular poder pedi-las de novo depois de um reinício. A biblioteca ainda decifra o que chega ao aparelho (é assim que o protocolo funciona) e guarda as chaves de criptografia disso na sessão selada, nunca o texto.

**Ritmo de pessoa.** Uma mensagem a cada 2,5 s + até 2 s ao acaso; respostas em poucos pedaços grandes (até 6 000 caracteres); no máximo **200 mensagens por dia**, com um aviso ao dono em 150; passou do teto, o resto espera o dia seguinte (nada é descartado). Sem confirmação de leitura, sem “online” ao conectar, sem “digitando…”, sem pré-visualização de links (nada é buscado de um link numa resposta), sem histórico sincronizado. O adaptador só escreve na conversa do dono: `send` recusa qualquer outro número ou grupo.

**Conexão.** Queda de rede ou reinício do WhatsApp: tenta de novo com espera crescente (até 5 min), nunca em laço; o pedido de nova conexão logo depois do QR (515) reconecta na hora até 3 vezes seguidas, e daí espera como qualquer queda. Sessão encerrada no celular (ou 14 dias sem o celular online), número recusado, conexão tomada por outro programa ou sessão estragada (500, 411): para de tentar, apaga a sessão, e o cartão diz por quê e oferece **Conectar de novo** (e, quando o aparelho pode ter ficado na lista do celular, pede para removê-lo lá).

**Nada se perde.** Como no Telegram, a mensagem é gravada na caixa de entrada antes de seguir, e a chave única `(canal, id)` descarta a cópia que o WhatsApp entrega de novo depois de um reinício (as mensagens que chegaram com o Kinbot desligado vêm na volta, como `append`). A biblioteca confirma o recebimento ao WhatsApp um instante antes de entregar a mensagem ao Kinbot, e o WhatsApp não manda de novo: por isso o socket é criado com `autoConnect: false` e `reconnect: false` (no padrão, o Baileys se encerra sozinho quando a conexão cai e solta os ouvintes junto), e, ao parar ou quando a conexão cai, o socket primeiro para de ler, depois espera a fila da biblioteca entregar o que já tinha lido (até 1,5 s), e só então é encerrado; o que chega nesse meio é guardado como qualquer outra mensagem. Ao parar, o gateway faz isso e grava a sessão antes de fechar o banco, com o WhatsApp e o Telegram parando lado a lado, cada um com o seu prazo de 3 s. Um limite conhecido: um corte de energia entre a confirmação e a gravação ainda pode perder aquela mensagem.

**Sessão.** `whatsapp.json` na pasta de chaves (escondida dos bots inteira): a sessão e as referências dos arquivos recebidos (endereço e chave de cada arquivo, por 7 dias) ficam no campo `sealed`, selado com a chave do cofre e re-selado na troca de chave (`keyRotation`, `at: "sealed"`). A sessão cresce (megabytes num número movimentado) e as chaves mudam a cada mensagem, então uma mudança só marca a sessão: o texto dela é montado e selado no máximo a cada 15 s, na hora só quando as credenciais da conta mudam, e sempre antes de parar e antes da troca de chave. Nada dela é podado: as chaves das conversas que o Kinbot ignora ainda decifram o que chega ao aparelho, e sem elas a biblioteca pediria aos celulares dos remetentes para mandar de novo (barulho que o WhatsApp vê). Só o perfil pessoal roda o WhatsApp.

**Limites conhecidos.** O celular pode não avisar as mensagens que o próprio dono recebe do Kinbot na conversa consigo mesmo (são do mesmo número). No celular, a tela pede para abrir o QR num computador (o celular que escaneia é o mesmo). Não há CLI do WhatsApp.

## A tela (Configurações › Canais)

`web/src/components/kinbot/SettingsChannels.tsx` e `ChannelsTelegram.tsx`. O Telegram conecta em três passos: o token do BotFather (colar a mensagem inteira também serve; o token vai para o cofre e a página o esquece assim que o Telegram o aceita), o link de pareamento com QR (no celular, o botão abre o Telegram) esperando o `/start`, e pronto, com **Mandar um teste**. Conectado, o cartão mostra quem responde (o bot da conversa do dono: escolhido aqui ou por `/use`), **Mandar o Precisa de você**, **Áudios viram texto aqui** (desligado, a gravação vai ao bot como arquivo), a fila, e os estados reconectando (com o que chegou com o Kinbot fora), token recusado, bot em uso por outro programa, e desconectar com confirmação. O WhatsApp (`ChannelsWhatsApp.tsx`) mostra o aviso de risco e **Conectar com QR**; depois o QR com os três passos, conectado (quem responde, as mesmas duas chaves, a fila, **Mandar um teste**), reconectando, a conexão encerrada pelo WhatsApp (**Conectar de novo**, ou **Gerar outro** para um QR que expirou) e desconectar com confirmação.

Rotas a mais para a tela: `PATCH /api/channels/telegram` aceita um de `needsYou`, `voice` ou `answers`; `POST /api/channels/telegram/test` manda um oi na conversa do dono. O WhatsApp tem as mesmas em `/api/channels/whatsapp` (`POST` com `{ risk: true }` começa o vínculo; o `GET /api/channels` traz o QR enquanto espera).

## O que falta

- Precisa de você com botões (hoje é texto + link).
- Respostas a perguntas (`user_input_request`) direto no chat; hoje vão para o Kinbot pelo link.
