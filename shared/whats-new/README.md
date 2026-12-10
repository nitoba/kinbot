# What's new, one file per version

`<version>.json` (for example `0.2.2.json`) is what the app's "What's new" dialog shows after an update, and what the GitHub
release's body is written from (`node scripts/release-notes.mts <previous tag> <tag> --whats-new shared/whats-new/<version>.json`).
The gateway serves these files on demand (`GET /api/whats-new`), so they are not in the web bundle. The app shows the last 10
versions; older ones point to GitHub. A version with no file falls back to its GitHub release's body. Other files in this folder
(this one) are ignored.

The format and its reader are `shared/whats-new.mts`; anything the reader doesn't accept is dropped, never shown. So that a slip
is noticed before the release, the gate (`server/whats-new.test.mts`, in `rest`) fails on a file that would lose anything, or that
has a text without its `pt-BR`.

```json
{
  "important": true,
  "date": "2026-12-09",
  "items": [
    {
      "icon": "languages",
      "title": { "en": "Kinbot in Portuguese", "pt-BR": "Kinbot em português" },
      "text": { "en": "Pick the language in Settings > General.", "pt-BR": "Escolha o idioma em Configurações > Geral." },
      "try": { "go": "settings/general", "label": { "en": "Try it", "pt-BR": "Experimentar" } },
      "image": { "url": "https://github.com/nitoba/kinbot/releases/download/v0.2.2/shot.png", "alt": { "en": "The language picker" } }
    }
  ],
  "fixes": [{ "en": "A long link's preview no longer runs past the phone's screen." }],
  "moreFixes": 12
}
```

- `important`: `true` opens the dialog by itself, once, on the first start after the update. `false` (or a version with only
  `fixes`) only lights the dot on the badge in the sidebar.
- `items`: up to 7 highlights. `title` up to 80 characters, `text` up to 280, as plain text (no HTML, no Markdown). `pt-BR` may
  be missing: the dialog then shows the English with a note.
- `icon`: one of `sparkles`, `languages`, `folder-lock`, `key-round`, `audio-lines`, `bot`, `shield-check`, `zap`, `bell`,
  `wand-sparkles`, `gift`, `mic`, `palette`, `smartphone`, `wrench`, `heart-pulse`, `globe`, `book-open`, `lightbulb`, `image`.
- `try.go`: `home`, `work`, `needs`, `chats`, `map`, `routines` or `settings/<section>`. Anything else drops the link.
- `image.url`: an asset of one of Kinbot's releases (`https://github.com/nitoba/kinbot/releases/download/…`). It is shown 16:9.
  The person's device asks GitHub for it.
- `fixes`: up to 6 short lines, for a version that is only fixes. `moreFixes`: "And N more fixes and improvements".
