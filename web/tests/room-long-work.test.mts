// A room's long work in the app, and a turn that was cut: which cards show and where, what they say in Portuguese, and what is asked of
// the gateway.
import assert from "node:assert/strict";
import { after, afterEach, test } from "node:test";
import { moduleEnv } from "./harness.mts";

const env = await moduleEnv("room-long-work", (path) =>
  [
    `export { RoomWorkCard, RoomCutCard } from ${path("components/kinbot/RoomLongWork.tsx")};`,
    `export * from ${path("lib/kinbot/roomWork.ts")};`,
    `export { RoomFolderSection } from ${path("components/kinbot/RoomFolder.tsx")};`,
    `export { RoomDialog } from ${path("components/RoomDialog.tsx")};`,
    `export { useApp } from ${path("store.ts")};`,
    `export { setLocale } from ${path("lib/i18n.ts")};`,
  ].join("\n"),
);
const { h, mod, click } = env;
const m = mod as any;
m.setLocale("pt-BR");
const real = globalThis.fetch;
let asked: string[] = [];
let output: object = { text: "frame 1\nframe 2", cut: false };
globalThis.fetch = (async (url: string, init?: RequestInit) => {
  asked.push(`${init?.method ?? "GET"} ${url}`);
  return new Response(JSON.stringify(output), { status: 200, headers: { "content-type": "application/json" } });
}) as typeof fetch;
after(async () => {
  globalThis.fetch = real;
  await env.close();
});
afterEach(async () => {
  await env.unmount();
  asked = [];
});
const text = () => (document.querySelector("main")?.textContent ?? "").replaceAll(" ", " ");
const press = async (words: string) => {
  const button = [...document.querySelectorAll<HTMLElement>("button")].find((one) => one.textContent === words);
  assert.ok(button, words);
  await click(button);
  await env.act(() => new Promise<void>((resolve) => setTimeout(resolve, 30)));
};
const START = "2026-12-27T17:07:00.000Z";
const work = { id: "b1", item: "i1", threadId: "t1", slug: "animador", what: 'Render "cena 4"', startedAt: START };
const card = (more: object = {}, notices = true) =>
  env.mount(h(m.RoomWorkCard, { roomId: "r1", work: { ...work, ...more }, name: "Animador", notices }));

test("what runs is in the bot's words, with its last lines and a stop that is asked twice", async () => {
  await card();
  assert.match(
    text(),
    /“Render "cena 4"”Animador · começou às .*Pode fechar o app.*Animador volta quando terminar, e você recebe/u,
  );
  assert.match(document.querySelector("[role=timer]")!.textContent!, /^\d+(:\d\d)+$/u);
  await press("Ver andamento");
  assert.equal(document.querySelector("pre")!.textContent, "frame 1\nframe 2");
  await press("Esconder");
  await press("Parar");
  assert.match(text(), /Parar este trabalho\? Só ele para\. Animador continua/u);
  await press("Parar");
  assert.deepEqual(asked, ["GET /api/rooms/r1/work/b1"], "a double press stops nothing");
  await env.act(() => new Promise<void>((resolve) => setTimeout(resolve, 400)));
  await press("Parar");
  assert.equal(asked.at(-1), "POST /api/rooms/r1/work/b1/stop");
  assert.match(text(), /Parando…/u);
});

test("a room that sends no notices promises none", async () => {
  await card({}, false);
  assert.doesNotMatch(text(), /aviso/u);
});

test("how it ended, and nothing it doesn't know", async () => {
  const endedAt = "2026-12-27T17:45:00.000Z";
  for (const [end, says] of [
    ["done", /O trabalho terminou em 38 min/u],
    ["failed", /O trabalho falhou depois de 38 min/u],
    ["stopped", /O trabalho parou depois de 38 min/u],
    ["ended", /O trabalho terminou em 38 min.*soube como foi enquanto respondia outra coisa/u],
    ["lost", /Não se sabe como este trabalho terminou.*Peça a Animador/u],
  ] as const) {
    await card({ end, endedAt });
    assert.match(text(), says);
    await env.unmount();
  }
  output = { text: null, cut: false };
  await card({ end: "failed", endedAt });
  await press("Ver as últimas linhas");
  assert.match(text(), /Não dá para ler as linhas dele daqui/u);
});

const turn = (id: string, more: object = {}) => ({ id, at: START, text: id, status: "done", runs: [], ...more });
const cut = (why: string, limit?: number) => ({ cut: { why, at: START, ...(limit ? { limit } : {}) } });

test("a turn can go on until somebody writes after it", () => {
  const ids = (turns: object[]) => m.cutTurns(turns).map((one: { id: string }) => one.id);
  assert.deepEqual(ids([turn("a", cut("rounds", 3)), turn("b")]), []);
  assert.deepEqual(ids([turn("a", cut("rounds", 3)), turn("b", { woke: {} })]), ["a"]);
  assert.deepEqual(ids([turn("a", cut("restart")), turn("b", cut("restart"))]), ["a", "b"]);
  assert.deepEqual(ids([turn("a", { ...cut("time", 60), status: "running" })]), []);
  const both = [
    turn("a", {
      runs: [
        {
          slug: "x",
          work: [
            { ...work, end: "done", endedAt: START },
            { ...work, id: "b2" },
          ],
        },
      ],
    }),
  ];
  const rows = m.workRows(both);
  assert.deepEqual([rows.over.length, rows.going.map((one: { id: string }) => one.id)], [1, ["b2"]]);
});

test("where the team stopped, who is left, and going on from there", async () => {
  const show = (more: object, onLimit?: () => void) =>
    env.mount(
      h(m.RoomCutCard, { roomId: "r1", turn: turn("t9", more), nameOf: (slug: string) => slug.toUpperCase(), onLimit }),
    );
  await show({ ...cut("time", 120), next: ["diretor", "som"] }, () => {});
  assert.match(text(), /A equipe parou no limite de 2 horas.*Falta responder: DIRETOR e SOM/u);
  assert.match(text(), /Mudar o limite/u);
  await press("Continuar daqui");
  assert.deepEqual(asked, ["POST /api/rooms/r1/turns/t9/resume"]);
  await env.unmount();
  await show({ ...cut("restart"), next: [] }, () => {});
  assert.match(text(), /O Kinbot reiniciou às .*O que já foi dito e feito continua aqui/u);
  assert.doesNotMatch(text(), /Mudar o limite/u);
  await env.unmount();
  await show({ ...cut("member", 10), next: ["som"] });
  assert.match(text(), /SOM passou de 10 min/u);
  await env.unmount();
  await show({ ...cut("returns", 10), next: ["som"] }, () => {});
  assert.match(text(), /voltaram sozinhos 10 vezes seguidas.*Falta responder: SOM.*Continuar daqui/u);
  assert.doesNotMatch(text(), /Mudar o limite/u, "it isn't one of the room's settings");
});

test("why a bot didn't go on by itself, each in its own words", () => {
  const says = (reason: string) => m.heldLine({ slug: "som", reasons: [reason] }, (slug: string) => slug.toUpperCase());
  const all = ["room-folder", "stricter-level", "key-in-folder", "paused"].map(says);
  assert.equal(new Set(all).size, 4);
  for (const line of all) assert.match(line, /SOM/u);
  assert.equal(says("codex"), null);
});

test("taking the folder off asks first when a command runs in the room or in a topic, and stops the answers only", async () => {
  const running = [{ id: "b1", slug: "som", what: "Render", startedAt: START }];
  const summary = { id: "r1", name: "Vídeos", members: [], running: false, work: running };
  m.useApp.setState({
    rooms: {
      r1: {
        ...summary,
        discussions: [
          { id: "d1", running: false, work: running },
          { id: "d2", running: true },
        ],
      },
    },
  });
  const folder = { path: "/home/ana/video", usable: true, members: [] };
  const nothing = () => {};
  await env.mount(
    h(m.RoomFolderSection, { room: { id: "r1", folder }, onChoose: nothing, onTaken: nothing, onRoom: nothing }),
  );
  await press("Tirar da sala");
  assert.match(text(), /3 conversas estão trabalhando nela, com 2 trabalhos longos rodando\. Elas param/u);
  assert.deepEqual(asked, []);
  output = { room: { id: "r1", name: "Vídeos", members: [], settings: {}, turns: [] } };
  await press("Parar e tirar");
  assert.deepEqual(asked.slice(0, 2), ["POST /api/rooms/d2/stop", "DELETE /api/rooms/r1/folder"]);
});

test("the settings say how far each limit really goes", async () => {
  m.useApp.setState({ bots: {}, rooms: {} });
  await env.mount(h(m.RoomDialog, { onClose: () => {} }));
  const said = document.body.textContent!.replaceAll(" ", " ");
  for (const words of ["Até 3 horas", "Até 12 horas", "Até 50"]) assert.ok(said.includes(words), words);
});

test("the time, short and in words", () => {
  assert.deepEqual([0, 760_000, 3_760_000].map(m.clock), ["0:00", "12:40", "1:02:40"]);
  assert.deepEqual(
    [30_000, 38 * 60_000, 65 * 60_000].map((ms) => m.lasted(ms).replaceAll(" ", " ")),
    ["30 s", "38 min", "1 h 5 min"],
  );
});
