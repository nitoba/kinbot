# The finish

How a Kinbot screen is made, so that every one of them has the finish of the approved boards (26 to 35 and 37 to 39) in every theme. Read it before touching a screen. **Fix the piece, not the place**: a look that is wrong in one screen is wrong in `web/src/finish.css` or `web/src/components/kinbot/finish/`.

- See every piece in every state: `bun run --cwd web pieces` (no gateway; pick the theme, the mode and the accent on the page; `?palette=midnight&lead=%231ec7b4&only=cards,rows&hold` goes straight to one look, and `hold` keeps the loading shapes and the busy buttons up).
- See a screen loading: `node scripts/fixture.mts --scenario accounts --slow 1500`, then open its "Slow URL".
- Check the themes: `web/tests/finish.test.mts` measures the steps in every preset and in themes made from two colours.

## Which piece for what

| You need | Use | Notes |
| --- | --- | --- |
| A surface | `Card` | `tint` = the colour of the thing (provider, app, bot): the corner glows. `tone` = a state (`warn` waits for the person, `danger` failed): the whole edge. `selected`. `onClick` makes it a button that lifts. `dashed` = a place for what isn't there yet. |
| A darker panel in a card | `Inset` | A command, a figure, a note. |
| Rows | `Rows` + `Row` | `lead`, `title`, `detail`, `end`. Controls at the right line up by themselves. `onClick` = the whole row is a button with a chevron. |
| A setting | `Setting`, `SwitchSetting`, `SelectSetting`, `TextSetting` (`SettingRows.tsx`) | Already rows; they save in place, show "Saved" for 2 s, and on failure say why with Try again. |
| The square behind an icon | `Tile` | 38 in a row, 44 in a card. No `tint` = a bright icon on a lighter square. `ConnectorParts`' `Tile` is this one; the request cards keep `RichCard`'s. |
| Headings | `PageHead`, `Section`, `SectionHead` | Their left edge is the cards' edge. Never pad a title. |
| A button | `Pill` (`ui.tsx`) | See below. |
| A switch, a list, a few choices | `Switch`; `Select` with `settings-select`; `SettingsKit`'s `Segmented` (one answer) or `kinbot/Segmented` (tabs) | Don't colour them: they wear the accent. |
| A field | `settings-input` or `kf-input`; `kf-search` around a search | |
| A state in words | `Chip` (`ok`, `warn`, `bad`, `bot`) | `plain dot` beside a chevron. |
| A count | `Badge` | Keyed on the number: a new one pops. |
| How much is left | `Meter` | Draws itself from 0, then moves. |
| A number that changes | `Count` | |
| A banner, an error | `Note`, `ErrorNote` | Plain words, what to do, one button. |
| A page, or a pane, with nothing in it | `ScenePage` (`kinbot/Scene.tsx`) | The hill with the person's own bots: `sleeping` when there is nothing to do, `happy` when all is done. The title, one line, one action over it. One per view. |
| A panel of a page with nothing in it | `Scene size="card"` in the panel, with the words over it | As Home's "All clear". |
| The bar at the top of a page | `PageBar`, with `RangeSwitch` for a period (`kinbot/PageBar.tsx`) | Icon tile, name, one line, controls at the right; on a phone the tile is the way back. |
| Nothing here yet | `Empty` | A character, a title, one line, one action, inside a card. Never a line of text in a void. |
| The card a page opens with | `Hero` (`SettingsKit.tsx`) | A face or a small drawing (`art`), what is going on in the display face, one line, one action or switch. `on` = the whole card wears its colour. One per page, and only where there is something to say. |
| One of a few ways, with its explanation | `Choice` in a `kin-choices` with `role="radiogroup"` (`SettingsKit.tsx`) | A card that is a radio: tile, title, line, ring. |
| A button that is only an icon | `kf-icon-btn` | 34, or 44 under a finger. `data-danger` for a bin. |
| A tooltip | `Tip` | It names nothing: keep the `aria-label`. |
| A dialog's foot | `ModalFooter` | |
| A menu | `MenuPopup`, `MoreMenu` (`SettingsKit.tsx`), `Menu` (`ui.tsx`) | |

Classes a piece can't cover: `kf-card`, `kf-row`, `kf-row-main`, `kf-row-copy`, `kf-row-title`, `kf-row-detail`, `kf-row-end` (the same look on your own markup, keeping your `aria-*` and `data-*`).

The conversation's own pieces, for anything that writes, sits beside a chat or opens over one:

| You need | Use | Notes |
| --- | --- | --- |
| A place to write | `ComposerShell` (`components/kinbot/composer/`), `useComposerLife`, `ComposerSend`; `composer.css` | One frame for a chat, a side chat, a room and Home's box (`docs/design/motion/composer.html`; Home's @ list opens downward, into the page): the bot that rises behind it, the status tab, the light, the place a file lands. Send is always in its place and is the only main button; what is rare goes in "+". What rises keeps to transforms, so the conversation never moves. A discussion's reply is the same edge, small (`kin-disc-reply`). Its classes are `kin-cmp-…`: `kin-peek…` is the collapsed sidebar's hover card. |
| A fact at the top of a conversation | `kin-fact` (`conversation.css`) | The model, the helpers, how full it is. A button there: `kin-head-btn`. |
| A block of the Details panel | `details-section`, `details-section-head`, `details-empty` (`details.css`) | The panel sets the bot's colour; cards and rows inside are the finish's. |
| Bots to pick | `dlg-bots` + `dlg-bot` (tiles with faces), `dlg-row` (one of a list) (`dialogs.css`) | `style={botTokens(...)}` on each: the picked one wears its own colour, and its face is happy. |
| A dialog's fields | `dlg-fields`, `dlg-field`, `dlg-label`, `dlg-hint` | What is chosen in a dialog wears the main button's colour by itself. |
| A whole page with one thing to say (empty, failed) | `kin-chat-state` | It sits in the middle of the conversation. |

## Rules

**Colour.** Never a hex in a component or in a screen's CSS. The steps are `--surface-raised` (a card) < `--surface-control` (a field, a row in a card) < `--surface-tile` (a tile, a chip), and `--surface-inset` below the card. Edges are `--edge`, `--edge-hover` and `--hairline` (a divider). `--shine`, `--sheen`, `--lift`, `--lift-hover` and `--float` (over the page) are the light and the shadows. A step is mixed from the surface **it sits on**: Midnight lost its tiles because they were mixed from the page and came out no lighter than the card. A row's quiet line is `--fg-muted` (4.5:1), not `--text-subtle`.

**One main button per view.** `primary` is THE action and wears `--action`: the main bot's colour, or the theme's if the accent is neutral; a bot's own surface wears that bot's. `soft` (an outline) is every other action. `tonal` (filled) is one that stands with no card around it, such as "Add account" in a section's heading. `ghost` is quiet. `danger` is red, solid only in a dialog's foot. Never a colour of your own for a button. (`bg-pill` and `bg-pill-soft`, on older buttons, are now the main one and the filled one: turn them into a `Pill`.)

**Sizes.** Cards: radius 22, 16 px inside, 12 apart. Rows 66. Controls 38 (buttons 36), radius 10 to 11. Sections 32 apart. Page title 28/34 in the display face, section title 16/600, row title 14/500, quiet line 12.5.

**Loading.** `Loading` is the gate: nothing for 150 ms, then shapes for 300 ms at least, then a cross-fade. Give it shapes **the size of what comes** (`BoneRows`, `BoneCards`, `BoneMeter`, `BoneChart`, `BoneList`, `BoneText`, `BoneFace`, `Bone`), and nothing moves.
- `loading` means there is nothing to show yet. Refreshing keeps what is on screen, with a quiet sign.
- How many rows or cards? `useRemembered("page.thing", known ? n : undefined, guess)`: as many as last time.
- Something that comes late inside a card that is already there (a meter, a name): hold its place with a `Bone` of its height.
- A block that arrives late or leaves: `Slot open={…}`: its room opens instead of shoving.
- A part that loads inside a `Loading`: use another `Loading`; it goes on from the shapes of the first with no gap.
- Measure it: `new PerformanceObserver(…).observe({ type: "layout-shift", buffered: true })` should list nothing of yours.
- A busy button: `Pill loading`, with the verb in progress. Nothing spins.

**Motion.** Only `transform` and `opacity`. A page's blocks enter once: `kf-enter` on their parent (Settings has it already). A list whose items come, go or change place: `useListMotion()` on the list, `data-key` on its items, `position: relative`. Everything that can be pressed has hover, press and focus; the pieces bring theirs. Put a new keyframe inside `prefers-reduced-motion: no-preference`.

**Narrow.** The rows read the window's width. What scrolls in a narrow place (a side panel, a page beside two columns, an editor) wears `kf-narrow`, and the pieces in it read its width too. Never make a group of rows, or anything as tall as what it holds, a size container: Chrome leaves it at no height when a loading shape in it is replaced by the real thing.

**Layers.** The pieces sit in Tailwind's `components` layer, so a utility on the element wins, and so does any old rule that is in no layer. If a piece doesn't look right in your screen, an old unlayered rule is over it: delete that rule, don't fight it.

**Before you say it's done.** Beside the board, at full size: Midnight, Kinbot graphite, light, Grove or Iris; 1440, 1024 and 390 wide; pt-BR and English; normal, loading, empty, error, many, long names.
