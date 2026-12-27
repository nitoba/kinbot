// (beta) A room's project folder on the screen: how its path reads, what is looked for, the files a reply names, and the passes
// from one bot to another.
import assert from "node:assert/strict";
import { test } from "node:test";
import { folderName, folderPlace, isPath, matches, namedFiles } from "../src/lib/kinbot/roomFolder.ts";
import { handoffs } from "../src/lib/kinbot/roomDiscussions.ts";

test("a folder reads from the person's own folder down", () => {
  assert.equal(folderPlace("/home/ana/Documentos/sites/padaria"), "Documentos › sites › padaria");
  assert.equal(folderPlace("/var/home/ana/video"), "video");
  assert.equal(folderPlace("/Users/ana/video/"), "video");
  assert.equal(folderPlace("C:\\Users\\ana\\Documents\\video"), "Documents › video");
  assert.equal(folderPlace("/srv/video"), "srv › video");
  assert.equal(folderPlace("/home/ana"), "home › ana");
  assert.equal(folderName("/home/ana/video/"), "video");
});

test("what is typed is a path or words to look for, whatever the accents", () => {
  assert.ok(["/home/ana", "~/video", "C:\\video"].every(isPath));
  assert.ok(!["video", "site da padaria"].some(isPath));
  assert.ok(matches("vídeo ana", "Video da Ana"));
  assert.ok(!matches("vídeo bruno", "Video da Ana"));
});

test("a reply's files are found in code, in links and bare, once each", () => {
  assert.deepEqual(
    namedFiles(
      "Está em `videos/meu roteiro.md`, no [vídeo](cenas/final%20v2.mp4) e em cenas/capa.png. Veja cenas/capa.png de novo, e **notas.txt**.",
    ),
    ["videos/meu roteiro.md", "cenas/final v2.mp4", "cenas/capa.png", "notas.txt"],
  );
  assert.deepEqual(
    namedFiles("Veja https://exemplo.com e `npm test`, na versão 2.0.\n```\ncenas/capa.png\n```\nFeito."),
    [],
  );
  assert.deepEqual(namedFiles("[aqui](https://exemplo.com/a.png)"), []);
  assert.equal(namedFiles(Array.from({ length: 40 }, (_, at) => `f${at}.md`).join(" ")).length, 12);
});

const member = (name: string) => ({ slug: name.toLowerCase(), name });
type Member = ReturnType<typeof member>;
const [ana, anaMaria, caio] = [member("Ana"), member("Ana Maria"), member("Caio")];
const line = (who: Member, runId: string, text: string) => ({
  runId,
  member: who,
  text,
  at: `2026-12-27T10:0${runId}:00.000Z`,
});
const turn = (...runs: [Member, string, boolean][]) => ({
  id: "t",
  runs: runs.map(([{ slug }, runId, viaBot]) => ({ slug, runId, viaBot })),
});

test("a pass is from the bot whose words named the next one, and only where a bot brought it in", () => {
  const pass = (turns: ReturnType<typeof turn>[], lines: ReturnType<typeof line>[]) =>
    handoffs([ana, anaMaria, caio], turns, lines).map(({ from, to, at }) => [from.name, to.name, at.slice(15, 16)]);
  const said = [line(caio, "1", "@Ana Maria, veja isto."), line(anaMaria, "2", "Feito. @Ana, é com você.")];
  assert.deepEqual(pass([turn([caio, "1", false], [anaMaria, "2", true], [ana, "3", true])], said), [
    ["Caio", "Ana Maria", "1"],
    ["Ana Maria", "Ana", "2"],
  ]);
  assert.deepEqual(pass([turn([caio, "1", false], [anaMaria, "2", false])], said), [], "the person asked both");
  assert.deepEqual(
    pass([turn([caio, "1", false], [ana, "3", true])], said),
    [],
    "nobody known named it: nothing is said",
  );
});
