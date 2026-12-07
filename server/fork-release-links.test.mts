// The docs a new user (or an agent) reads send them to the repo `install.sh` downloads from: every GitHub release, raw or
// API link in README.md, docs/install.md and the kinbot skill names install.sh's REPO, and every relative link there exists.
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const DOCS = ["README.md", "docs/install.md", "skills/kinbot/SKILL.md"];
const read = (file: string) => readFileSync(path.join(root, file), "utf8");

function installRepo() {
  const repo = /^REPO="([^"]+)"$/m.exec(read("install.sh"))?.[1];
  assert.ok(repo, "install.sh sets REPO");
  return repo;
}

/** `owner/name` of every link to a release, a raw file or the API: github.com/<o>/<n>/releases, raw.githubusercontent.com/<o>/<n>/, api.github.com/repos/<o>/<n>. */
function releaseRepos(text: string) {
  const links = [
    ...text.matchAll(/https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/releases\b/g),
    ...text.matchAll(/https:\/\/raw\.githubusercontent\.com\/([\w.-]+\/[\w.-]+)\//g),
    ...text.matchAll(/https:\/\/api\.github\.com\/repos\/([\w.-]+\/[\w.-]+)/g),
  ];
  return links.map((match) => ({ link: match[0], repo: match[1] }));
}

test("every release, raw and API link in the user docs points at install.sh's REPO", () => {
  const repo = installRepo();
  for (const file of DOCS) {
    const links = releaseRepos(read(file));
    assert.ok(links.length > 0, `${file} links to the releases or the install command`);
    for (const { link, repo: named } of links) assert.equal(named, repo, `${file}: ${link}`);
  }
});

test("the user docs give the install command that downloads install.sh from REPO's main branch", () => {
  const command = `curl -fsSL https://raw.githubusercontent.com/${installRepo()}/main/install.sh | sh`;
  for (const file of DOCS) assert.ok(read(file).includes(command), `${file} has: ${command}`);
});

test("the link check catches a link to another repo", () => {
  const links = releaseRepos("[releases](https://github.com/swk-tools/threebot/releases/latest)");
  assert.deepEqual(
    links.map((link) => link.repo),
    ["swk-tools/threebot"],
  );
});

// The banner and the setup screenshots the owner is making for R7 (docs/design/ROUND-APP.md). Delete this list once
// they are committed, so a missing one fails like any other link.
const PENDING_ASSETS = new Set(
  [
    "kinbot-banner.png",
    ...["t3", "providers", "first-bot", "install-app", "notifications", "ready", "phone"].map(
      (name) => `install/${name}.png`,
    ),
  ].map((name) => path.join(root, "docs", "assets", name)),
);

test("every relative link in the user docs exists in the repo", () => {
  for (const file of [...DOCS, "skills/kinbot/references/cli.md", "skills/kinbot/references/troubleshooting.md"]) {
    const text = read(file);
    const targets = [
      ...[...text.matchAll(/\]\(([^)\s]+)\)/g)].map((match) => match[1]),
      ...[...text.matchAll(/(?:src|href)="([^"]+)"/g)].map((match) => match[1]),
    ];
    for (const target of targets) {
      if (/^[a-z]+:/i.test(target) || target.startsWith("#")) continue;
      const local = path.join(root, path.dirname(file), target.split("#")[0]);
      assert.ok(existsSync(local) || PENDING_ASSETS.has(local), `${file}: ${target}`);
    }
  }
});
