# Contributing

```sh
bun run setup
bun run check
```

`bun run dev` serves the web app on port 5180 and proxies to a gateway on `127.0.0.1:3780`. `scripts/fixture.mts` runs the real gateway against a scripted T3, so most work needs no real agents.

To see the app with disposable data, run `node scripts/fixture.mts --scenario <name>` and open the printed URL (prefer a named one, `bun run fixture:named --scenario <name>`, which serves `https://<branch>.kinbot.localhost` with portless instead of a port number: see FORK.md, "Named URLs with portless"), or `node scripts/local-pwa-dev.mts --scenario <name>` for hot reload. `interactions` covers questions, approvals and secret cards, including one that asks for several values (`fields`); `latest-t3` covers what newer T3 Code versions add (a child's approval in its parent chat, Force stop, one-time and policy-blocked routines, a Bot whose project was archived in T3 Code, a secret card with a sign-in link). `avatars` has many object avatars and answers the avatar editor's background drawings with a scripted definition. `release-notes` offers a fake next release with notes in T3 Code's format, gives the running version GitHub's generated notes and shows the "Updated to" notice, for Settings → Updates and the update button's popover (the button needs an installed copy run as a service, so it doesn't show in a fixture). `activity` puts fourteen Bots in different activities at once, with Alpha walking through a scripted turn and Theta waking for short runs, for checking the avatars. When T3 Code changes a contract Kinbot reads, add it to a scenario in `scripts/fixture-scenarios.mts` and a check in `scripts/fixture.test.mts`.

Keep changes small and include a test. Bots are threads, not roles: new features should build on T3 Code's primitives rather than duplicate them.

## Translations

Kinbot speaks English and Brazilian Portuguese (issue #68). The words of a screen live in `shared/i18n/en/<area>.mts` (English, the source and the fallback) and `shared/i18n/pt-BR/<area>.mts` (typed by the English file, so a key without its Portuguese doesn't type-check). In a page, write `t("needs.title")`; in the gateway, `tr("push.finished")`. Messages are ICU-style: `{name}`, `{count, plural, one {# step} other {# steps}}`. Money, dates and numbers go through `fmt` (`web/src/lib/i18n.ts`).

To translate a screen: run `node web/tests/i18n-scan.mts <file>` to list the English strings left in it, move them to the catalogs, then add the file to `web/tests/i18n-migrated.mts`. From then on, a string written in that file without a key fails `web/tests/i18n.test.mts`. A part not translated yet sits between `i18n-todo:start` and `i18n-todo:end` comments; text that isn't for the reader (a developer error) takes an `i18n-ok` comment. The terms are in `docs/design/GLOSSARY-pt-BR.md`.

## What to work on

[ROADMAP.md](ROADMAP.md) shows what's planned, what's open for help and what's not planned. Issues labelled `help wanted` or `good first issue` are open for anyone. For a bigger change, open a **Proposal** issue first and you'll get a yes or no before you build it. Questions and ideas go in [Discussions](https://github.com/swk-tools/threebot/discussions).

PRs that are ready for review (not drafts) are reviewed, tested and merged daily. Each day's merges ship together in one release, which credits every contributor.
