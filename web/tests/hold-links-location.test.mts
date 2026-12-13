// Second wave: which approvals ask a finger to hold (#301), which links of a reply get a card and which numbers are phones
// (#302), and the location card in the transcript (#303): its answer is the card's receipt, never a bubble, and nothing of the
// position is kept but the message itself.
import assert from "node:assert/strict";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import {
  coordinates,
  coordinatesIn,
  locationAnswerMessageId,
  readLocationAnswerId,
  shareable,
} from "../../shared/location-answer.mts";
import { buildOnce, entryChunk } from "./support.mts";

const src = fileURLToPath(new URL("../src/", import.meta.url));
const bundle = await buildOnce({
  configFile: false,
  logLevel: "silent",
  plugins: [
    {
      name: "hold-links-location-test",
      resolveId: (id) => (id.endsWith("virtual:hll") ? "\0hll" : undefined),
      load: (id) =>
        id === "\0hll"
          ? `export { buildEntries } from ${JSON.stringify(`${src}lib/transcript.ts`)};
export { needsHold } from ${JSON.stringify(`${src}lib/kinbot/holdToApprove.ts`)};
export { previewLinks } from ${JSON.stringify(`${src}lib/kinbot/linkPreviews.ts`)};
export { telLink, remarkPhoneLinks } from ${JSON.stringify(`${src}lib/remarkPhoneLinks.ts`)};
export { defaultUrlTransform } from ${JSON.stringify(`${src}lib/safeUrl.ts`)};`
          : undefined,
    },
  ],
  ssr: { noExternal: true },
  build: { ssr: "virtual:hll", write: false },
});
const { buildEntries, needsHold, previewLinks, telLink, remarkPhoneLinks, defaultUrlTransform } = await import(
  `data:text/javascript;base64,${Buffer.from(entryChunk(bundle).code).toString("base64")}`
);

test("#301 a finger holds to approve money and what can't be undone; everything else is a tap", () => {
  for (const [kind, text] of [
    ["command", "rm -rf ~/projects/old"],
    ["command", "sudo rm -f /var/log/app.log"],
    ["command", "cd repo && git push --force origin main"],
    ["command", "git push -f"],
    ["command", "git reset --hard HEAD~3"],
    ["command", "git clean -fdx"],
    ["command", "git branch -D feature"],
    ["command", "psql -c 'DROP TABLE users'"],
    ["command", "sqlite3 db 'delete from orders'"],
    ["command", "dd if=/dev/zero of=/dev/sda"],
    ["command", "mkfs.ext4 /dev/sdb1"],
    ["command", "find . -name '*.tmp' -delete"],
    ["command", "docker system prune -af"],
    ["command", "kubectl delete ns prod"],
    ["command", "terraform destroy"],
    ["command", "gh repo delete nitoba/old --yes"],
    ["command", "curl -X POST https://api.example.com/charge -d amount=R$ 184,20"],
    ["mcp-elicitation", "Pay the Light bill: R$ 184,20, due Friday"],
    ["mcp-elicitation", "Pagar boleto da Light"],
    ["mcp-elicitation", "Fazer um Pix de 50 para Ana"],
    ["permission", "Buy 2 tickets"],
    ["permission", "Transferir para a conta poupança"],
    ["mcp-elicitation", "Delete 32 emails from the inbox"],
    ["mcp-elicitation", "Send an email to the landlord"],
    ["mcp-elicitation", "Cancelar minha assinatura da Netflix"],
    ["mcp-elicitation", "Excluir a planilha de gastos"],
    [undefined, "US$ 12.00 for the upgrade"],
  ] as const)
    assert.equal(needsHold(kind, text), true, `${kind}: ${text}`);
  for (const [kind, text] of [
    ["command", "ls -la"],
    ["command", "rm notes.txt"],
    ["command", "git push origin feat/x"],
    ["command", "npm test"],
    ["command", "git status && git diff"],
    ["command", "echo 'pay attention'"], // a word in a command isn't a payment
    ["file-change", "Delete everything in src/ (R$ 10)"], // file edits can be undone
    ["file-read", "rm -rf /"],
    ["mcp-elicitation", "Read the calendar for tomorrow"],
    ["permission", "Create a draft reply"],
    ["mcp-elicitation", ""],
    [undefined, undefined],
  ] as const)
    assert.equal(needsHold(kind, text), false, `${kind}: ${text}`);
});

test("#302 the links of a reply that get a card: never code or images, each once, three at most, in order", () => {
  const reply = [
    "Separei três:",
    "- [Pousada do Sandi](https://www.booking.com/hotel/br/sandi.html)",
    "- <https://casaturquesa.com.br/>",
    "- https://pousadaartecolonial.com.br/quartos).",
    "- [de novo](https://www.booking.com/hotel/br/sandi.html)",
    "- https://quarta.example.com/",
    "![foto](https://img.example.com/x.png)",
    "`curl https://api.example.com/secret`",
    "```sh\nwget https://downloads.example.com/a.tgz\n```",
  ].join("\n");
  assert.deepEqual(previewLinks(reply), [
    "https://www.booking.com/hotel/br/sandi.html",
    "https://casaturquesa.com.br/",
    "https://pousadaartecolonial.com.br/quartos",
  ]);
  assert.deepEqual(previewLinks("Veja (https://example.com/a_(b)) e ftp://x.example.com/ e javascript:alert(1)"), [
    "https://example.com/a_(b)",
  ]);
  assert.deepEqual(
    previewLinks("[entrar](https://executor.local/connect)", (url: string) => url.includes("executor")),
    [],
  );
});

test("#302 a phone number is a link a finger can call; prices, dates and ids stay text", () => {
  assert.equal(telLink("(21) 99999-1234"), "tel:21999991234");
  assert.equal(telLink("+55 21 99999-1234"), "tel:+5521999991234");
  assert.equal(telLink("+1 415 555 0100"), "tel:+14155550100");
  assert.equal(telLink("1234"), null);
  const tree: any = {
    type: "root",
    children: [
      {
        type: "paragraph",
        children: [
          {
            type: "text",
            value:
              "Ligue (21) 2222-3333 ou +55 21 99999-1234. Pedido 2026-12-13, R$ 1.234,56, id 4815162342, versão 1.2.3.",
          },
          { type: "inlineCode", value: "+55 21 98888-7777" },
          { type: "link", url: "https://x.example.com", children: [{ type: "text", value: "(11) 3333-4444" }] },
        ],
      },
    ],
  };
  remarkPhoneLinks()(tree);
  const links = tree.children[0].children.filter((node: any) => node.type === "link").map((node: any) => node.url);
  assert.deepEqual(links, ["tel:2122223333", "tel:+5521999991234", "https://x.example.com"]);
  assert.equal(defaultUrlTransform("tel:+5521999991234"), "tel:+5521999991234");
  assert.equal(defaultUrlTransform("javascript:alert(1)"), "");
});

test("#303 approximate leaves about 1 km and no accuracy; precise 5 places; a value off the Earth leaves nothing", () => {
  const here = { latitude: -22.951234, longitude: -43.184567, accuracy: 23 };
  assert.deepEqual(shareable(here, "approximate"), { latitude: -22.95, longitude: -43.18 });
  assert.deepEqual(shareable(here, "precise"), { latitude: -22.95123, longitude: -43.18457, accuracy: 30 });
  assert.equal(shareable({ latitude: 91, longitude: 0 }, "precise"), null);
  assert.equal(shareable({ latitude: Number.NaN, longitude: 0 }, "approximate"), null);
  assert.equal(coordinates({ latitude: -22.95, longitude: -43.18 }, 2), "-22.95, -43.18");
  assert.deepEqual(coordinatesIn("Minha localização aproximada (cerca de 1 km): -22.95, -43.18."), {
    latitude: -22.95,
    longitude: -43.18,
  });
  assert.equal(coordinatesIn("Prefiro não mandar minha localização."), null);
  const id = locationAnswerMessageId("item-7", "approximate", 2);
  assert.equal(id, "location-answer:item-7:approximate~2");
  assert.deepEqual(readLocationAnswerId(id), { cardId: "item-7", choice: "approximate" });
  assert.equal(readLocationAnswerId("location-answer:item-7:everything"), null);
  assert.equal(readLocationAnswerId("ui-answer:item-7"), null);
});

const bot: any = { slug: "atlas", name: "Atlas", color: "green", mainThreadId: "thread", workspaceRoot: "/bots/atlas" };
const ctx = { bot, botsByThread: new Map(), tasks: [], requests: {} };
let ordinal = 0;
const base = (type: string, extra: Record<string, unknown> = {}) => ({
  id: `item-${++ordinal}`,
  threadId: "thread",
  runId: "run-1",
  ordinal,
  status: "completed",
  title: null,
  type,
  startedAt: `2026-12-13T10:0${ordinal}:00.000Z`,
  completedAt: null,
  updatedAt: `2026-12-13T10:0${ordinal}:00.000Z`,
  ...extra,
});
const ask = (extra: Record<string, unknown> = {}) =>
  base("dynamic_tool", { toolName: "mcp__bot__location_ask", input: {}, output: '{"shown":true}', ...extra });
const person = (text: string, messageId: string) =>
  base("user_message", { messageId, text, createdBy: "user", creationSource: "web", attachments: [] });
const build = (items: unknown[]) => buildEntries(items, ctx).filter((entry: any) => entry.kind !== "date");

test("#303 location_ask is Kinbot's card; the answer is its receipt, not a bubble; a refused ask draws nothing", () => {
  ordinal = 0;
  const card = ask();
  const [waiting] = build([card]);
  assert.equal(waiting.kind, "location-ask");
  assert.equal(waiting.answer, null);
  const words = "My approximate location (about 1 km), for this request only (don't save it): -22.95, -43.18.";
  const answered = build([card, person(words, locationAnswerMessageId(card.id, "approximate"))]);
  assert.deepEqual(
    answered.map((entry: any) => entry.kind),
    ["location-ask"],
    "the message is drawn as the card's receipt",
  );
  assert.equal(answered[0].answer.choice, "approximate");
  assert.equal(answered[0].answer.text, words);
  ordinal = 0;
  const refused = ask({
    status: "failed",
    output: "You just asked. The card is still in the chat: wait for their answer",
  });
  assert.deepEqual(build([refused]), []);
  ordinal = 0;
  const other = ask({ toolName: "mcp__someone__location_ask" });
  assert.equal(
    build([other]).some((entry: any) => entry.kind === "location-ask"),
    false,
    "only Kinbot's own tool server draws it",
  );
});

test("#303 a card the person moved past is closed; an answer to a card that isn't there stays a bubble", () => {
  ordinal = 0;
  const card = ask();
  const [closed] = build([card, person("deixa pra lá, é no centro", "m-1")]);
  assert.equal(closed.kind, "location-ask");
  assert.equal(closed.moved, true);
  ordinal = 0;
  const stray = build([person("I'd rather not share my location.", "location-answer:nowhere:no")]);
  assert.deepEqual(
    stray.map((entry: any) => entry.kind),
    ["user"],
  );
});
