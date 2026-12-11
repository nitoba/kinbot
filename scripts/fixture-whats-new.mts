// The whats-new scenario (issue #200): an app that has just been updated over several versions, so the dialog, the sidebar's
// badge and every state of the boards "25 · What's new" can be seen. The gateway reads its What's new files from
// <root>/whats-new (KINBOT_WHATS_NEW_DIR) instead of the repository's, and GitHub's release list is a fake one. Invented
// content. The files are read on demand, so rewriting one (`writeWhatsNewVariant`) changes the next answer with no restart.
//
//   seen 0.1.28 (the settings' `whatsNewSeen`)   current 0.2.1 (the package's version)
//   0.2.1  important: five highlights with "Try it", and "12 more fixes"
//   0.2.0  no file: GitHub's release body is read (the fallback)
//   0.1.30 only fixes, with a short list
//   0.1.29 only in English, with a picture (it loads from github.com, so offline it shows the failed state)
import { mkdir, rm, writeFile } from "node:fs/promises";
import path from "node:path";

export const whatsNewDir = (root: string) => path.join(root, "whats-new");

/** The versions around the running one: the seen one, two older ones with files and the one before it with a release body only. */
export function whatsNewVersions(current: string) {
  const [major, minor, patch] = current.split(/[.-]/).map(Number);
  const older = Math.max(0, minor - 1);
  return {
    current,
    seen: `${major}.${older}.28`,
    fixes: `${major}.${older}.30`,
    english: `${major}.${older}.29`,
    previous: patch > 0 ? `${major}.${minor}.${patch - 1}` : `${major}.${older}.31`,
  };
}

const IMAGE = "https://github.com/nitoba/kinbot/releases/download/v0.2.1/whats-new-listen.png";

const items = {
  portuguese: {
    icon: "languages",
    title: { en: "Kinbot in Portuguese", "pt-BR": "Kinbot em português" },
    text: {
      en: "The whole app can be in Portuguese. Pick the language in Settings > General.",
      "pt-BR": "O app inteiro pode ficar em português. Escolha o idioma em Configurações > Geral.",
    },
    try: { go: "settings/general", label: { en: "Try it", "pt-BR": "Experimentar" } },
  },
  folder: {
    icon: "folder-lock",
    title: { en: "Each bot in its own folder", "pt-BR": "Cada bot na sua pasta" },
    text: {
      en: "With isolation on, a bot only writes to its own folder and can't see the others'.",
      "pt-BR": "Com o isolamento ligado, um bot só escreve na própria pasta e não enxerga a dos outros.",
    },
    try: { go: "settings/permissions", label: { en: "See in Permissions", "pt-BR": "Ver em Permissões" } },
  },
  keys: {
    icon: "key-round",
    title: { en: "New keys with one tap", "pt-BR": "Chaves novas com um toque" },
    text: {
      en: "Turning isolation on makes Kinbot change the vault's key and the bots' tokens.",
      "pt-BR": "Ao ligar o isolamento, o Kinbot troca a chave do cofre e os tokens dos bots.",
    },
  },
  listen: {
    icon: "audio-lines",
    title: { en: "Hear the replies", "pt-BR": "Ouça as respostas" },
    text: {
      en: "Tap Listen under a reply. Dictation understands Portuguese with English terms in between.",
      "pt-BR": "Toque em Ouvir embaixo de uma resposta. O ditado entende português com termos em inglês no meio.",
    },
    try: { go: "home", label: { en: "Try it", "pt-BR": "Experimentar" } },
  },
  requests: {
    icon: "bot",
    title: { en: "New bots only with your approval", "pt-BR": "Novos bots só com a sua aprovação" },
    text: {
      en: "When a bot wants to make another, the request lands in Needs you and you decide.",
      "pt-BR": "Quando um bot quiser criar outro, o pedido chega em Precisa de você e você decide.",
    },
  },
};

const fixes = [
  {
    en: "A long link's preview no longer runs past the phone's screen.",
    "pt-BR": "A prévia de um link longo não passa mais da tela do celular.",
  },
  {
    en: "Home's cards no longer cover the page on wide screens.",
    "pt-BR": "Os cartões da Início não cobrem mais a página em telas largas.",
  },
  {
    en: "The busy-port test refuses any program that isn't Kinbot.",
    "pt-BR": "O teste de porta ocupada recusa qualquer programa que não seja o Kinbot.",
  },
];

/** The files of the scenario: file name to content. */
export function whatsNewFiles(current: string, now = new Date()): Record<string, unknown> {
  const v = whatsNewVersions(current);
  const daysAgo = (days: number) => new Date(now.getTime() - days * 86400_000).toISOString().slice(0, 10);
  return {
    [`${v.current}.json`]: {
      important: true,
      date: daysAgo(0),
      items: Object.values(items),
      moreFixes: 12,
    },
    [`${v.fixes}.json`]: { important: false, date: daysAgo(3), items: [], fixes },
    [`${v.english}.json`]: {
      important: false,
      date: daysAgo(5),
      items: [
        {
          icon: "audio-lines",
          title: { en: "Hear the replies" },
          text: { en: "Tap Listen under a reply." },
          image: { url: IMAGE, alt: { en: "The Listen button under a reply" } },
        },
      ],
    },
  };
}

/**
 * What the current version's file can be, to see each state of the boards. `null` removes the file: with no release body
 * for the running version either, the dialog says "This version has no notes".
 */
export function whatsNewVariants(now = new Date()): Record<string, unknown | null> {
  const date = now.toISOString().slice(0, 10);
  return {
    important: { important: true, date, items: Object.values(items), moreFixes: 12 },
    "fixes-only": { important: false, date, items: [], fixes },
    "english-only": {
      important: true,
      date,
      items: [
        {
          icon: "bot",
          title: { en: "Helper bots need your OK" },
          text: { en: "When a bot wants to make another, the request lands in Needs you." },
        },
      ],
    },
    image: {
      important: true,
      date,
      items: [{ ...items.listen, image: { url: IMAGE, alt: { en: "The Listen button under a reply" } } }],
    },
    "no-notes": null,
  };
}

export async function seedWhatsNew(root: string, current: string) {
  const dir = whatsNewDir(root);
  await mkdir(dir, { recursive: true });
  for (const [name, content] of Object.entries(whatsNewFiles(current)))
    await writeFile(path.join(dir, name), JSON.stringify(content, null, 2) + "\n");
}

/** Rewrite the current version's file as one of `whatsNewVariants()`. The next request sees it. */
export async function writeWhatsNewVariant(root: string, current: string, name: string) {
  const variants = whatsNewVariants();
  if (!(name in variants)) throw new Error(`Variant must be one of ${Object.keys(variants).join(", ")}`);
  const file = path.join(whatsNewDir(root), `${current}.json`);
  const content = variants[name];
  if (content === null) await rm(file, { force: true });
  else await writeFile(file, JSON.stringify(content, null, 2) + "\n");
}

const asset = (version: string, name: string) => ({
  name,
  browser_download_url: `http://127.0.0.1:9/v${version}/${name}`,
});

/** GitHub's list for the scenario: the previous version's generated notes (no file for it), and nothing for the running one. */
export function whatsNewReleases(current: string) {
  const v = whatsNewVersions(current);
  const repo = "https://github.com/nitoba/kinbot";
  const body = `## What's Changed
* Landing: show the GitHub star count by @RokaSwK in ${repo}/pull/35
* Add durable Bot memory by @cristianbdev in ${repo}/pull/39
* Make memory a Markdown file that the Bot and you both edit by @RokaSwK in ${repo}/pull/46

**Full Changelog**: ${repo}/compare/v${v.seen}...v${v.previous}`;
  return [
    {
      tag_name: `v${v.previous}`,
      draft: false,
      prerelease: false,
      body,
      html_url: `${repo}/releases/tag/v${v.previous}`,
      published_at: new Date(Date.now() - 4 * 86400_000).toISOString(),
      assets: [asset(v.previous, `kinbot-${v.previous}.tar.gz`), asset(v.previous, "SHA256SUMS")],
    },
  ];
}
