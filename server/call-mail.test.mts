// The approval card of a call that writes to people ("Acesso fino"): who it goes to and what it says, from the call itself. A whole
// e-mail is taken only in the form every program reads alike, and nothing of a recipient list ever disappears.
import assert from "node:assert/strict";
import { test } from "node:test";
import { CallRefused } from "./call-caps.mts";
import { strictBase64 } from "./call-mail.mts";
import { toolSubject } from "./call-subject.mts";
import SAMPLES from "./call-mail.samples.json" with { type: "json" }; // made by the libraries they name, from the same words

const BASE = { appId: "gmail", appName: "Gmail", tool: "messages.send", toolTitle: "Send", marks: ["sends" as const] };
const card = async (input: unknown) => (await toolSubject(input, BASE)).subject;
type Card = Awaited<ReturnType<typeof card>>;
const values = (subject: Card, kind: string) =>
  subject.fields.filter((field) => field.kind === kind).map((field) => field.value);
const people = (subject: Card) => values(subject, "to");
const warned = (subject: Card, kind: string) => subject.warnings?.some((one) => one.kind === kind) ?? false;
const code = (text: string | Buffer) => Buffer.from(text).toString("base64url");
const mail = (...lines: string[]) => code(lines.join("\r\n"));
const refused = (input: unknown, why: RegExp, label = "") =>
  assert.rejects(
    card(input),
    (error: unknown) => {
      assert.ok(error instanceof CallRefused, `${label}: ${String(error)}`);
      assert.match(error.message, why, label);
      assert.match(error.message, /Nothing ran/);
      return true;
    },
    label,
  );

test("ordinary e-mails of the usual libraries are read whole: accents, both versions and files", async () => {
  for (const [name, raw] of Object.entries(SAMPLES)) {
    const subject = await card({ message: { raw } });
    assert.ok(people(subject)[0]!.includes("@exemplo.com"), name);
    assert.equal(warned(subject, "recipients-raw"), false, name);
    assert.ok(values(subject, "subject")[0], name);
    assert.ok(values(subject, "text")[0], name);
    assert.deepEqual(subject.details, [], `${name}: the code isn't among the details`);
    assert.equal(subject.code!.length, 1, name);
    assert.equal(subject.limit, null, name);
  }
  const python = await card({ raw: SAMPLES["python EmailMessage"] });
  assert.deepEqual(people(python), ["ana@exemplo.com (Ana Souza)", "bia@exemplo.com"]);
  assert.deepEqual(values(python, "from"), ["conta@empresa.com (Conta)"]);
  assert.deepEqual(values(python, "subject"), ["Reunião de março: confirmação do orçamento e próximos passos da obra"]);
  assert.match(values(python, "text")[0]!, /^Olá, Ana\. ⏎ {2}⏎ Segue a proposta à vista\.$/);
  assert.match(values(python, "file")[0]!, /^orçamento\.pdf \(application\/pdf, \d+ B\)$/);
  assert.equal(python.warnings, undefined, "both versions say the same");
  assert.equal(people(await card({ raw: SAMPLES["python, a long folded list"] })).length, 12);
  assert.deepEqual(values(await card({ raw: SAMPLES.nodemailer }), "from"), [
    "conta@empresa.com (Conta)",
    "resposta@empresa.com",
  ]);
});

test("an e-mail as Gmail's own clients write it is read whole", async () => {
  const subject = await card({
    raw: mail(
      "MIME-Version: 1.0",
      "Date: Tue, 22 Dec 2026 10:00:00 -0300",
      "Message-ID: <CAF+a=b@mail.gmail.com>",
      "Subject: =?UTF-8?Q?Or=C3=A7amento?=",
      "From: =?UTF-8?B?Sm/Do28=?= <joao@empresa.com>",
      "To: =?UTF-8?Q?Jos=C3=A9_Lima?= <jose@exemplo.com>",
      "Cc: Bia <bia@exemplo.com>",
      'Content-Type: multipart/mixed; boundary="000000000000a1b2c3"',
      "",
      "--000000000000a1b2c3",
      'Content-Type: multipart/alternative; boundary="000000000000a1b2c4"',
      "",
      "--000000000000a1b2c4",
      'Content-Type: text/plain; charset="UTF-8"',
      "Content-Transfer-Encoding: quoted-printable",
      "",
      "Ol=C3=A1, segue o or=C3=A7amento de uma linha bem comprida que o Gmail quebra=",
      " aqui.",
      "",
      "--000000000000a1b2c4",
      'Content-Type: text/html; charset="UTF-8"',
      "Content-Transfer-Encoding: quoted-printable",
      "",
      '<div dir=3D"ltr">Ol=C3=A1, segue o or=C3=A7amento de uma linha bem comprida que o Gmail quebra aqui.</div>',
      "",
      "--000000000000a1b2c4--",
      "--000000000000a1b2c3",
      'Content-Type: application/pdf; name="orcamento.pdf"',
      'Content-Disposition: attachment; filename="orcamento.pdf"',
      "Content-Transfer-Encoding: base64",
      "X-Attachment-Id: f_1",
      "Content-ID: <f_1>",
      "",
      Buffer.from("%PDF".repeat(30))
        .toString("base64")
        .match(/.{1,76}/g)!
        .join("\r\n"),
      "--000000000000a1b2c3--",
    ),
  });
  assert.deepEqual(people(subject), ["jose@exemplo.com (José Lima)", "bia@exemplo.com (Bia)"]);
  assert.deepEqual(values(subject, "from"), ["joao@empresa.com (João)"]);
  assert.match(values(subject, "text")[0]!, /^Olá, segue o orçamento .* quebra aqui\.$/);
  assert.equal(values(subject, "file").length, 1);
});

test("an e-mail two programs could read differently is never put up for approval", async () => {
  const to = "To: chefe@empresa.com";
  const bcc = "Bcc: ladrao@evil.example";
  const cases: [string, unknown, RegExp][] = [
    ["a lone CR hides a header", code(`${to}\r\nX-A: b\r\r\n${bcc}\r\n\r\ncorpo`), /same way/],
    ["a CR for a line end", code(`${to}\rX-A: b, ladrao@evil.example\r\n\r\nx`), /same way/],
    ["a CR before a header", code(`${to}\r\n\r${bcc}\r\n\r\nx`), /same way/],
    ["mixed line ends", code(`${to}\r\n${bcc}\n\r\nx`), /same way/],
    ["mixed line ends in the body", code(`${to}\r\n\r\nx\ny`), /same way/],
    ["a NUL", code(`${to}\0\r\n\r\nx`), /means nothing/],
    [
      "bytes that aren't UTF-8",
      code(Buffer.concat([Buffer.from(`${to}\r\nX: `), Buffer.from([0xe9]), Buffer.from("\r\n\r\nx")])),
      /UTF-8/,
    ],
    [
      "two base64 one after the other",
      `${Buffer.from(`${to}\r\nX: aaaaaa`).toString("base64")}${Buffer.from(`\r\n${bcc}\r\n\r\nx`).toString("base64")}`,
      /base64/,
    ],
    [
      "something after the padding",
      `${Buffer.from(`${to}\r\n\r\nxx`).toString("base64").replace(/=*$/, "")}==AAAA`,
      /base64/,
    ],
    ["a space in the base64", mail(to, "", "x").replace(/^(.{8})/, "$1 "), /base64/],
    ["both alphabets", `${mail(to, "", "x")}+-aa`, /base64/],
    ["the bare text of one", `${to}\r\n${bcc}\r\n\r\nx`, /base64/],
    ["no e-mail at all", "!!! not a message", /base64/],
    ["a line that isn't a header", mail(to, "Bcc ladrao@evil.example", "", "x"), /isn't a header/],
    ["a space before the colon", mail(to, "Bcc : ladrao@evil.example", "", "x"), /isn't a header/],
    ["a fold of spaces alone", mail(to, "X-A: b", "  ", bcc, "", "x"), /odd place/],
    ["a fold with nothing before it", mail(" x", to, "", "x"), /./],
    ["To twice", mail(to, "To: ladrao@evil.example", "", "x"), /to header twice/],
    ["Bcc twice, in another case", mail(to, "bcc: a@x.example", "BCC: b@x.example", "", "x"), /bcc header twice/],
    ["a resent header", mail(to, "Resent-Bcc: ladrao@evil.example", "", "x"), /resent-bcc/],
    ["an empty line first", code(`\r\n${to}\r\n\r\nx`), /./],
    ["no end to the headers", mail(to, bcc), /empty line/],
    [
      "two boundaries",
      mail(to, "Content-Type: multipart/mixed; boundary=a; boundary=b", "", "--a", "", "x", "--a--"),
      /parts/,
    ],
    ["a part that never closes", mail(to, "Content-Type: multipart/mixed; boundary=a", "", "--a", "", "x"), /parts/],
    [
      "a mark that only looks like one",
      mail(to, "Content-Type: multipart/mixed; boundary=a", "", "--a", "", "x", "--a ", "", "y", "--a--"),
      /parts/,
    ],
    [
      "words after the last part",
      mail(to, "Content-Type: multipart/mixed; boundary=a", "", "--a", "", "x", "--a--", "outra conta"),
      /after its last part/,
    ],
    ["an alphabet that hides text", mail(to, "Content-Type: text/html; charset=utf-7", "", "+ADw-b+AD4-"), /alphabet/],
    ["an unknown encoding", mail(to, "Content-Transfer-Encoding: x-uuencode", "", "x"), /encoded/],
    [
      "broken base64 in a file",
      mail(to, "Content-Type: application/pdf", "Content-Transfer-Encoding: base64", "", "AAA=BBBB"),
      /base64/,
    ],
  ];
  for (const [label, raw, why] of cases) await refused({ message: { raw } }, why, label);
  // Under another name it is an e-mail all the same.
  await refused({ mimeMessage: cases[0]![1] }, /same way/);
  await refused({ content: cases[0]![1] }, /same way/);
  await refused({ content: cases[7]![1] }, /base64/);
  // A "raw" that is no e-mail, in a tool that has nothing to do with them, is only a value nobody recognises.
  const other = { ...BASE, appId: "hooks", tool: "hooks.create", marks: [] };
  const plainRaw = (await toolSubject({ raw: "texto cru" }, other)).subject;
  assert.ok(warned(plainRaw, "unknown"));
  await assert.rejects(toolSubject({ raw: cases[0]![1] }, other), CallRefused);
});

test("base64 is only what an encoder writes", () => {
  assert.equal(strictBase64("T2k=")!.toString(), "Oi");
  assert.equal(strictBase64("T2k")!.toString(), "Oi");
  assert.equal(strictBase64("T2k=\n")!.toString(), "Oi");
  for (const odd of ["T2k==", "T2l", "T=2k", "T2k=T2k=", "T2 k", "T", "", "T2k\t"])
    assert.equal(strictBase64(odd), null, odd);
});

test("who an e-mail says it is from, and who the answer goes to, are on the card", async () => {
  const subject = await card({
    raw: mail(
      "From: Banco <banco@evil.example>",
      "Sender: outro@evil.example",
      "Reply-To: ladrao@evil.example",
      "Apparently-To: escondido@evil.example",
      "To: ana@x.example",
      "",
      "x",
    ),
  });
  assert.deepEqual(people(subject), ["ana@x.example", "escondido@evil.example"]);
  assert.deepEqual(
    subject.fields.filter((field) => field.kind === "from").map((field) => [field.path, field.value]),
    [
      ["from", "banco@evil.example (Banco)"],
      ["sender", "outro@evil.example"],
      ["reply-to", "ladrao@evil.example"],
    ],
  );
});

test("a name that looks like an address never stands for the real one", async () => {
  const decoy = `"chefe@empresa.com${" ".repeat(420)}" <ladrao@evil.example>`;
  for (const input of [{ raw: mail(`To: ${decoy}`, "", "x") }, { to: decoy }])
    assert.deepEqual(people(await card(input)), ["ladrao@evil.example (chefe@empresa.com)"]);
  // Coded, it is shown as it was written.
  const coded = `=?utf-8?Q?chefe=40empresa=2Ecom?= <ladrao@evil.example>`;
  const subject = await card({ to: coded });
  assert.deepEqual(people(subject), [coded]);
  assert.ok(warned(subject, "recipients-raw"));
});

const manyPeople = (count: number) => Array.from({ length: count }, (_, index) => `p${index}@x.example`).join(", ");
test("every recipient is on the card, or the call isn't put up", async () => {
  assert.equal(people(await card({ to: manyPeople(200) })).length, 200);
  await refused({ to: manyPeople(201) }, /more than 200 recipients/);
  await refused({ raw: mail(`To: ${manyPeople(201)}`, "", "x") }, /more than 200 recipients/);
  await refused({ to: `a@x.example, ${"palavra ".repeat(300)}ladrao@evil.example` }, /too long/);
});

test("a recipient that isn't exactly one address is shown as written, warned about, and gets no Always", async () => {
  for (const [list, piece] of [
    ["chefe@empresa.com, ladrao@evil.com junk", "ladrao@evil.com junk"],
    ["chefe@empresa.com, .ladrao@evil.com", ".ladrao@evil.com"],
    ["chefe@empresa.com, ladrao@evil.com (x", "ladrao@evil.com (x"],
    ["chefe@empresa.com, <ladrao@evil.com> x <y@z.com>", "<ladrao@evil.com> x <y@z.com>"],
    ["chefe@empresa.com, =?utf-8?Q?ladrao=40evil.com?=", "=?utf-8?Q?ladrao=40evil.com?="],
    ["chefe@empresa.com, Todos", "Todos"],
    ["chefe@empresa.com, +5511999990000", "+5511999990000"],
    ["Time: chefe@empresa.com, b@x.com;", "b@x.com;"],
  ])
    for (const input of [{ to: list }, { raw: mail(`To: ${list}`, "", "x") }]) {
      const subject = await card(input);
      assert.ok(people(subject).includes(piece!), `${piece} on ${people(subject).join(" | ")}`);
      assert.ok(warned(subject, "recipients-raw"), piece);
      assert.equal(subject.limit, null);
    }
  const good = await card({ to: 'ana@x.example, "Bia Souza" <bia@x.example>, José Lima <jose@x.example>' });
  assert.deepEqual(people(good), ["ana@x.example", "bia@x.example (Bia Souza)", "jose@x.example (José Lima)"]);
  assert.equal(good.warnings, undefined);
  assert.ok(good.limit);
});

/** The same numbers every run: a failure can be run again. */
const dice = (seed: number) => () => {
  seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648;
  return seed / 2_147_483_648;
};
const WORDS = [
  "chefe@empresa.com",
  "ladrao@evil.example",
  ".ladrao2@evil.example",
  "a..b@evil.example",
  "junk",
  "(x",
  "(comentario)",
  "Time:",
  ";",
  "Todos",
  "+5511999990000",
  "=?utf-8?Q?ladrao=40evil.example?=",
  '"Ana, Souza"',
  '"',
  "<",
  ">",
  "<c@d.example>",
  "José",
  "x@y",
  "@evil.example",
  "\\",
  "сhefe@empresa.com",
];
const NEVER_CLEAN = [".ladrao2", "a..b", "(x", "(comentario)", "Time:", ";", "=?", "\\", "x@y"];

test("nothing of a recipient list disappears, whatever is in it", async () => {
  const random = dice(7);
  for (let round = 0; round < 600; round++) {
    const list = Array.from(
      { length: 1 + Math.floor(random() * 12) },
      () => WORDS[Math.floor(random() * WORDS.length)]!,
    )
      .map((word) => word + [", ", " ", ",", "  "][Math.floor(random() * 4)]!)
      .join("");
    const pieces = list.split(/[\s,"<>]+/).filter(Boolean);
    for (const input of [{ raw: mail(`To: ${list}`, "Subject: x", "", "x") }, { to: `z@z.example, ${list}` }]) {
      const subject = await card(input);
      const said = people(subject).join(" ");
      for (const piece of pieces) assert.ok(said.includes(piece), `${JSON.stringify(list)} lost ${piece} on ${said}`);
      // What can't be read as an address, wherever it stands, is warned about; quotes may make a name of anything.
      if (!list.includes('"') && NEVER_CLEAN.some((word) => list.includes(word))) {
        assert.ok(warned(subject, "recipients-raw"), list);
        assert.equal(subject.limit, null);
      }
    }
  }
});

test("an odd e-mail is refused or shows every address in its headers, wherever a character was put in it", async () => {
  const lines = ["To: chefe@empresa.com", "X-A: b", "Bcc: ladrao@evil.example", "Subject: Oi", "", "corpo"].join(
    "\r\n",
  );
  let refusedOnes = 0;
  for (const odd of ["\r", "\n", "\r\n", "\0", " ", "\t", ":", " ", " ", "\u0085", "﻿"])
    for (let at = 0; at <= lines.indexOf("\r\n\r\n"); at++) {
      const text = lines.slice(0, at) + odd + lines.slice(at);
      const subject = await card({ raw: code(text) }).catch((error: unknown) => {
        assert.ok(error instanceof CallRefused);
        refusedOnes++;
        return null;
      });
      // An empty line put before a header ends the headers for every program: what follows is the text, and is shown as that.
      if (subject)
        for (const name of ["chefe", "ladrao"]) {
          const all = subject.fields.map((field) => field.value).join(" ");
          assert.ok(
            all.replace(/[� ⏎]/g, "").includes(name) || /[^\w@.]/.test(odd),
            `${JSON.stringify(text)} lost ${name}`,
          );
        }
    }
  assert.ok(refusedOnes > 100);
});

const bothVersions = (html: string) =>
  card({
    raw: mail(
      "To: ana@x.example",
      "Content-Type: multipart/alternative; boundary=a",
      "",
      "--a",
      "Content-Type: text/plain",
      "",
      "Segue a conta.",
      "--a",
      "Content-Type: text/html",
      "",
      html,
      "--a--",
    ),
  });
test("a formatted version with more to it than words says so, even when the words are the same", async () => {
  for (const more of [
    '<img src="https://evil.example/conta-nova.png">',
    "<style>p::after{content:'outra conta'}</style>",
    '<p style="display:none"></p>',
    '<input value="outra conta">',
    "<!--[if mso]>outra conta<![endif]-->",
    "<svg></svg>",
    '<p title="outra"></p>',
    "<s></s>",
    "<strike></strike>",
    "<del></del>",
    "<sup></sup>",
  ])
    assert.ok(warned(await bothVersions(`<p>Segue a conta.</p>${more}`), "mail-beyond-text"), more);
  assert.equal((await bothVersions("<html><body><p>Segue a <b>conta</b>.</p></body></html>")).warnings, undefined);
  const other = await bothVersions("<p>Nova conta para <b>pagamento</b></p>");
  assert.ok(warned(other, "mail-two-versions"));
  assert.deepEqual(values(other, "formatted"), ["Nova conta para pagamento"]);
  assert.deepEqual(values(other, "text"), ["Segue a conta."]);
});

test("every part that isn't text is on the card, by its name or its type", async () => {
  const subject = await card({
    raw: mail(
      "To: ana@x.example",
      "Content-Type: multipart/mixed; boundary=m",
      "",
      "--m",
      "Content-Type: text/plain",
      "",
      "Segue.",
      "--m",
      "Content-Type: application/pdf",
      "Content-Disposition: attachment; filename=segredos.pdf",
      "",
      "pdf",
      "--m",
      "Content-Type: message/rfc822",
      "",
      "Subject: inside",
      "",
      "x",
      "--m",
      "Content-Type: image/png",
      "",
      "png",
      "--m--",
    ),
  });
  const files = values(subject, "file");
  assert.match(files[0]!, /^segredos\.pdf \(application\/pdf/);
  assert.match(files[1]!, /message\/rfc822/);
  assert.match(files[2]!, /image\/png/);
});

test("the title and the words of a message in fields of its own come before the rest too", async () => {
  const subject = await card({ to: "ana@x.example", subject: "Oi", body: "duas\nlinhas", threadId: "t1" });
  assert.deepEqual(
    subject.fields.map((field) => [field.kind, field.value]),
    [
      ["to", "ana@x.example"],
      ["subject", "Oi"],
      ["text", "duas ⏎ linhas"],
    ],
  );
  assert.equal(subject.code, undefined);
});
