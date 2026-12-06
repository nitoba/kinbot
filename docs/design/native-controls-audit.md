# Controles nativos do navegador na interface

Auditoria de 2026-12-06, a pedido do product owner: "tive a impressão de ter visto um checkbox que não era personalizado". Varri `web/src` inteiro (código do fork **e** do upstream): tudo o que desenha um controle com a cara do navegador ou do sistema operacional, em vez da cara do Kinbot. Tooltips nativos (`title`) ficam de fora, como combinado.

O Kinbot não tem uma biblioteca formal de componentes. Há primitivas em `components/ui.tsx` (`Pill`, `Switch`, `Menu`, `Modal`…) e peças avulsas em `components/fork/` (`Segmented`, `ColorPicker`, `ModelPicker`). Faltava uma primitiva para cada tipo de controle de formulário; esta entrega cria as que faltavam e troca todos os usos.

## Como foi feito

Um script leu a árvore de sintaxe de todos os `.tsx` e listou cada `<input>`, `<select>`, `<textarea>` e `<button>` (592 elementos: 446 botões, 104 inputs, 27 textareas, 15 selects). Depois conferi, um a um, os que não carregam `className` (74) contra o CSS que os estiliza por ancestral, e busquei por `appearance`, `accent-color`, pseudo-elementos nativos e `outline` no CSS.

Uma coisa vale saber: o Tailwind (preflight) já zera `button`, `input`, `select` e `textarea` (fundo transparente, sem borda). Então um `<button>` ou `<input type="text">` sem classe não fica com cara de botão cinza do navegador. O que **de fato** aparece com a cara do sistema são os controles que o CSS não consegue redesenhar: caixa de marcar, bolinha de rádio, barra de range, calendário, relógio, a lista aberta de um `<select>`, as setas de um `<input type="number">`, a caixa de sugestões de um `<datalist>` e o triângulo de um `<details>`.

## Inventário (antes)

Linhas são as de `origin/main` antes desta entrega.

| Tipo | Usos | Onde |
|---|---|---|
| `<select>` | 15 | ver abaixo |
| checkbox | 6 | ver abaixo |
| radio | 3 (+2 já desenhados) | ver abaixo |
| range | 1 | Zoom do editor de avatar |
| date | 1 | Prazo (Projects) |
| time | 1 | Routines |
| datetime-local | 1 | Routines (uma vez) |
| number | 1 | Porta do perfil |
| `<datalist>` | 1 | Área (Projects) |
| file visível por `<label>` | 2 | Importar bot (inacessível por teclado) |
| `<details>` com o triângulo do navegador | 3 (+1 sem indicação) | ver abaixo |
| `type="search"` com o "x" nativo | 4 | ver abaixo |
| `<button>` sem estilo nenhum | 1 | "Stop task" |

**Pior ofensor: `<select>`.** 15 elementos, mais dois wrappers que espalham o problema: `Select` de `SettingsParts.tsx` (11 usos em Settings: Geral, Permissões, Máquinas…) e `Select` de `Rooms.tsx` (2 usos). A lista aberta de todos eles era a do sistema operacional, em nenhum tema nosso, e seis deles nem escondiam a seta nativa.

### `<select>`

| Arquivo:linha | Como aparecia | Tela |
|---|---|---|
| `components/SettingsParts.tsx:29` | `appearance: none` + chevron desenhado; lista nativa | Settings (11 linhas, via `SettingRows`, `SettingsYou`, `SettingsDialog`) |
| `components/fork/SettingsBots.tsx:71` | idem (`.settings-select`) | Settings → Bots, seção de cada bot |
| `components/NewBotDialog.tsx:113` | `appearance: none`, lista nativa | New bot → More options → Section |
| `components/fork/AdoptProject.tsx:185` | caixa `fill-1`, seta nativa | Usar um projeto do T3 → "Keep a different thread" |
| `components/Computer.tsx:410` | pílula branca/10, seta nativa | Computer, abas do navegador remoto |
| `components/MachinesPane.tsx:45` | borda `line`, seta nativa | Settings → Máquinas (fora do Settings) |
| `components/fork/BotMapPanel.tsx:81` | borda `line`, seta nativa | Bot map, painel do bot (Section) |
| `components/Projects.tsx:657,663,691` | `projects-input`, `appearance: none`; lista nativa | Work → Projects, propriedades (Part of, Machine, Priority) |
| `components/Rooms.tsx:585` | borda `line`, seta nativa | Rooms (modo e bots); 2 usos |
| `components/VoiceDock.tsx:102,103` | fundo `bg-hover`, seta nativa | Chat de voz, painel de ajustes (Language, Voice); **telefone** |
| `components/fork/RoutineSetup.tsx:112,280` | `field`, seta nativa | Routines → editor (Which bot, Unit) |

### checkbox e radio

| Arquivo:linha | Como aparecia | Tela |
|---|---|---|
| `components/McpServers.tsx:338` | caixa nativa sem estilo | Settings → MCP, variável de ambiente ("Secret") |
| `components/ProfileManager.tsx:154` | caixa nativa sem estilo | Profiles ("Show on startup") |
| `components/UsageStats.tsx:86` | `accent-accent`: caixa nativa tingida | Diálogo "Share anonymous usage stats?" |
| `components/Rooms.tsx:405` | `accent-[var(--fg)]`: caixa nativa tingida | Nova sala / editar sala, membros |
| `components/fork/NewDiscussion.tsx:69` | caixa nativa sem estilo | Nova discussão, "Who takes part" |
| `components/ConnectApps.tsx:219` | radio ou checkbox nativo (`cardinality`) | Connect apps → contas de um app |
| `App.tsx:355` | radio nativo `accent-[var(--fg)]` | Escolher o bot principal |
| `components/AdoptProjectDialog.tsx:79` | `sr-only` + círculo desenhado à mão, **sem anel de foco** | Adotar projeto (Make a Bot) |
| `components/ProfileManager.tsx:229,242` | radio invisível sob um swatch desenhado | Profiles (cor e avatar). **Já correto**, mantido |

### Datas, horas, números, faixas

| Arquivo:linha | Como aparecia | Tela |
|---|---|---|
| `components/AvatarEditor.tsx:278` | `<input type="range">` nativo | Editor de avatar, Zoom do recorte |
| `components/Projects.tsx:696` | `<input type="date">`, calendário do SO (`color-scheme: light dark`) | Item do Work, Prazo |
| `components/fork/RoutineSetup.tsx:227` | `<input type="time">` com o ícone nativo escondido (`fork-lists.css:181`) e um relógio nosso que chamava `showPicker()` | Routines, hora |
| `components/fork/RoutineSetup.tsx:246` | `<input type="datetime-local">` nativo inteiro | Routines, "Once" |
| `components/ProfileManager.tsx:272` | `<input type="number">` com as setas nativas | Profiles, porta |
| `components/Projects.tsx:669-670` | `<input list>` + `<datalist>`: caixa de sugestões do navegador | Work → item, Área |

### Arquivos, `<details>`, busca, botão

- **file** — 9 `<input type="file">`, todos `hidden`/`sr-only`. Sete são acionados por um botão nosso (`ComposerActions.tsx:119,120,122`, `AvatarEditor.tsx:285,286`, `fork/HomeAsk.tsx:175`, `Vault.tsx:570`) e estão certos. Dois ficavam dentro de um `<label>` com o input escondido, o que não recebe foco por teclado: `fork/NewBot.tsx:231` e `NewBotDialog.tsx:137` ("Import a bot file").
- **`<details>`** — o triângulo do navegador aparecia em `ThreadFamily.tsx:37` ("Task result"), `RoomView.tsx:233` ("Technical details") e `ProfileManager.tsx:262`; `QueuedWork.tsx:25` escondia o marcador e ficava sem indicação nenhuma de que abre. Os outros quatro já desenham o próprio chevron (`Cards.tsx:103`, `AvatarEditor.tsx:190`, `ReleaseNotes.tsx:36`, `RoomView.tsx:319`).
- **search** — o botão "x" nativo do WebKit aparecia em `App.tsx:350`, `Projects.tsx:99`, `fork/ChatSwitcher.tsx:166` e `RichMarkdown.tsx:124`. `fork/SettingsNav.tsx:87` já o escondia sozinho.
- **password** — o olho de "revelar" do Edge (`::-ms-reveal`) aparece em todo `type="password"` (App, Settings, Cards, MCP, Profiles, Vault, RemoteAccess).
- **botão sem estilo** — `ThreadFamily.tsx:36` ("Stop task") era texto puro, sem pista de que clica.

### CSS que deixava um controle pela metade

| Arquivo:linha | O que fazia |
|---|---|
| `index.css:494` `.new-bot-section` | `appearance: none` num `select`: caixa nossa, lista do sistema |
| `index.css:613` `.settings-select` | idem, com chevron desenhado por fora |
| `components/projects.css:174-175` | `select.projects-input { appearance: none }` e `color-scheme` no `date` |
| `fork-lists.css:181` | escondia o ícone do `time`, mas o seletor continuava o do sistema |
| `index.css:1312` | regra `select option { background… }` para consertar a lista nativa escura no tema escuro |
| `mobile-settings.css:36-37` | dimensionava `select` dentro de `.settings-row` |

### Foco

O anel de foco do app (`fork-motion.css`, "3. Focus ring": 2 px, `--focus`, só pelo teclado) vale para todo `button`, `input`, `select` e `textarea`. As exceções eram controles que escondem o input: o rádio `sr-only` de `AdoptProjectDialog.tsx` (anel invisível) e qualquer checkbox/radio nativo, cujo anel contorna a caixa do sistema, não a nossa. As primitivas novas desenham o anel no próprio desenho.

## Primitivas (depois)

Cada tipo tem exatamente um componente, em `web/src/components/fork/`, com os tokens do app (nada de cor fixa), claro e escuro, telefone e desktop, e micro-animação em hover, press, foco e mudança de estado (120–200 ms, `transform` e `opacity`, zerada por `prefers-reduced-motion`). O CSS está em `web/src/fork-controls.css`.

| Componente | Substitui | Como funciona |
|---|---|---|
| `Checkbox`, `Radio` (`Checkbox.tsx`) | checkbox e radio nativos | `<input>` real, invisível, sobre uma caixa desenhada: mantém clique, Espaço, setas do grupo, `name` e valor de formulário. O check se desenha (stroke), a bolinha cresce, a caixa afunda no press. Mesmo `onChange` do input, então a troca é `input` → `Checkbox` |
| `Select` (`Select.tsx`) | `<select>` | Gatilho `role="combobox"` + lista `role="listbox"` no `<body>`. O foco fica no gatilho (`aria-activedescendant`). Teclas: setas, Home/End, Enter/Espaço escolhe, Esc fecha, Tab fecha, digitar pula para a opção (digitar com a lista fechada escolhe, como o nativo). Opção desabilitada é pulada |
| `Popup` (`Popup.tsx`) | — | A superfície flutuante de `Select`, `DatePicker` e `TimeField`: abre embaixo, vira para cima se faltar espaço, acompanha o gatilho, fecha ao clicar fora, Esc e Tab. Usa a saída com fade de `overlayExit` |
| `Slider` (`Slider.tsx`) | `<input type="range">` | O range real, desenhado por CSS (trilho, parte preenchida via `--kin-fill`, thumb com hover e press) |
| `NumberField` (`NumberField.tsx`) | `<input type="number">` | O number real, setas nativas escondidas, botões − e + nossos (fora da ordem de Tab: as setas do teclado já servem) |
| `DatePicker`, `TimeField`, `DateTimeField` (`DateField.tsx`) | date, time, datetime-local | Calendário em grade (roving focus: setas por dia/semana, Home/End, PageUp/PageDown por mês, Shift por ano; Hoje e Limpar) e campo de hora digitado (`7:30`, `0730`, `730`) com lista de horas e minutos. **Os valores mantêm os formatos do navegador** (`YYYY-MM-DD`, `HH:mm`, `YYYY-MM-DDTHH:mm`), então nada que já foi salvo muda. A aritmética está em `lib/fork/dateFields.ts` |
| `Suggest` (`Suggest.tsx`) | `<input list>` + `<datalist>` | Campo de texto com lista de sugestões no mesmo desenho do `Select` |
| `FileButton` (`FileButton.tsx`) | `<label>` + `<input type="file" hidden>` | Botão que clica num `<input type="file">` escondido: alcançável por teclado |
| `kin-disclosure` (CSS) | triângulo de `<details>` | Classe que dá ao `<summary>` o chevron do app, que gira ao abrir |
| `input[type=search]`, `input[type=password]` (CSS) | "x" do WebKit, olho do Edge | Escondidos uma vez, para todo campo |

### Decisões

- **`Select` é um popover, também no telefone.** Uma folha inferior por cima da folha inferior (quase todo diálogo no telefone já é uma) esconderia justamente o campo que a escolha preenche, e a lista é curta e ancorada ao campo, como os menus do app. No telefone as linhas têm 44 px e a fonte é 15 px. Um `<select>` nativo só estilizado ficaria com a lista do sistema, que era o problema.
- **`DatePicker` e `TimeField` não são o picker do sistema.** `showPicker()` abre o do sistema. A hora é um campo digitado (aceita colar e digitar rápido) com a lista como atalho.
- **`Checkbox`/`Radio`/`Slider`/`NumberField` mantêm o input real**: formulário, teclado e leitor de tela ficam por conta do navegador, só o desenho é nosso.
- **`Switch`** já existe em `ui.tsx` e continua sendo o controle de liga/desliga dos ajustes. Nenhum dos checkboxes encontrados era um ajuste desse tipo (são "marcar para incluir" em formulário), então nenhum virou `Switch`.
- **Valores e comportamento não mudam.** Os testes que escolhiam opção com `select.value = …` passam a abrir a lista e clicar na opção; nenhuma asserção foi enfraquecida.

## O que ficou nativo de propósito

| O quê | Onde | Por quê |
|---|---|---|
| `<input type="file">` escondido | `ComposerActions`, `AvatarEditor`, `HomeAsk`, `Vault`, `FileButton` | É a única forma de abrir o seletor de arquivos do sistema, e nunca aparece |
| Rádios invisíveis sob swatches | `ProfileManager.tsx:229,242` | O controle visível já é o swatch desenhado, com anel de foco próprio |
| `<input type="text\|search\|password\|url">`, `<textarea>` | todo o app | O Tailwind já os zera; todos carregam borda, fundo, foco e fonte dos tokens. O que sobrava de nativo era o "x" e o olho, escondidos |
| `<audio controls>` / `<video controls>` | `WorkspaceResource.tsx:156,157` | O player de mídia do navegador, em visualizador de arquivo. Trocar exige um player inteiro (rolagem, legendas, tela cheia). Fica como próximo passo. O player de áudio das mensagens (`MessageFileStack`) já é nosso |
| `<dialog>` | `Cards.tsx:583` (tela cheia de página) | Estilizado por `.page-viewer`; o elemento nativo dá o foco preso e o Esc de graça |
| `<details>` com chevron próprio | `Cards`, `AvatarEditor`, `ReleaseNotes`, `RoomView` | Já desenham o próprio chevron |

## Regressão

`web/tests/fork-native-controls.test.mts` lê todo `.tsx` de `web/src` (sem comentários) e falha em: `<select>`, `<datalist>`, `<progress>`, `<meter>`; um `input` checkbox, radio, range, number, date, time, datetime-local, month, week ou color fora da primitiva (a exceção é o radio invisível sob um swatch); um `type="file"` que apareça; um `<details>` sem `kin-disclosure` nem chevron próprio; `accent-color`, `accent-*` e estilo de pseudo-elemento de picker nativo. `web/tests/fork-controls.test.mts` cobre teclado, aria e estado de cada primitiva.
