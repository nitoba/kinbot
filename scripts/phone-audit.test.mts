// The phone's check (phone-audit.mts): its rules find what the owner found on theirs, and the main screens have none of it at
// 360 px. A real browser over the built app; Node on Linux and macOS only (one run says it, and each opens a Chrome).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { after, before, test } from "node:test";
import path from "node:path";
import { findChrome, openChrome, type Chrome } from "./audit-chrome.mts";
import { measurePhone } from "./audit-phone-page.mts";
import { SCENARIOS, allowed, auditPhone, describe, openScenario, type Mode } from "./phone-audit.mts";

const here = path.join(import.meta.dirname, "..");
const { version } = JSON.parse(readFileSync(path.join(here, "package.json"), "utf8"));
const skip =
  "bun" in process.versions || process.platform === "win32"
    ? "runs once, under Node"
    : (await findChrome()) || process.env.CI
      ? false
      : "no Chrome here: set CHROME, or install one";
let chrome: Chrome;
before(async () => {
  if (!skip) chrome = await openChrome();
});
after(() => chrome?.close());

const CARD = "border:1px solid #888;border-radius:16px;background:#eee;";
/** One fault each, drawn as small as it can be, and the same thing done right. */
const FAULTS: { kind: string; wrong: string; right: string }[] = [
  {
    kind: "taken",
    wrong: `<style>.halo{position:relative}.halo::after{content:"";position:absolute;inset:-14px}</style><button style="display:block;height:44px;width:120px">Ouvir</button><button class="halo" style="display:block;height:16px;width:120px;padding:0;border:0">9:00</button>`,
    right: `<button style="display:block;height:44px;width:120px">Ouvir</button><button style="display:block;height:16px;width:120px;padding:0;border:0">9:00</button>`,
  },
  {
    kind: "stretched",
    wrong: `<button role="switch" style="width:36px;height:44px;margin:20px">Rotina</button>`,
    right: `<button role="switch" style="width:46px;height:26px;margin:20px">Rotina</button>`,
  },
  {
    kind: "broken-word",
    wrong: `<p style="width:40px;overflow-wrap:anywhere">Kinbot grafite</p>`,
    right: `<p style="width:90px;overflow-wrap:anywhere">Kinbot grafite</p>`,
  },
  {
    kind: "covered",
    wrong: `<div style="height:200px;overflow-y:auto;display:flex;flex-direction:column;justify-content:end"><button style="flex:none;height:44px;width:200px">Remover</button></div><div class="chat-composer" style="position:relative"><p style="position:absolute;top:-14px;margin:0;width:300px;height:40px;background:#ddd">Trabalhando</p></div>`,
    right: `<div style="height:200px;overflow-y:auto;display:flex;flex-direction:column;justify-content:end"><button style="flex:none;height:44px;width:200px">Remover</button></div><div class="chat-composer" style="position:relative"><p style="position:absolute;top:4px;margin:0;width:300px;height:40px;background:#ddd">Trabalhando</p></div>`,
  },
  {
    kind: "broken-address",
    wrong: `<p style="width:170px;overflow-wrap:anywhere">para contato@clinicasorriso.test</p>`,
    right: `<p style="width:170px;overflow-wrap:anywhere">para contato<wbr>@clinicasorriso<wbr>.test</p>`,
  },
  {
    kind: "edge",
    wrong: `<div style="${CARD}height:60px">Organização</div>`,
    right: `<div style="${CARD}height:60px;margin:0 16px">Organização</div>`,
  },
  {
    kind: "hole",
    wrong: `<nav style="display:grid;grid-template-columns:repeat(3,1fr)">${`<div style="${CARD}height:80px"></div>`.repeat(5)}</nav>`,
    right: `<nav style="display:grid;grid-template-columns:repeat(3,1fr)">${`<div style="${CARD}height:80px"></div>`.repeat(6)}</nav>`,
  },
  {
    kind: "narrow",
    wrong: `<div style="display:flex"><p style="width:90px;flex:none">O servidor com que este aplicativo conversa todo dia</p><button style="height:44px">Trocar</button></div>`,
    right: `<div><p>O servidor com que este aplicativo conversa todo dia</p><button style="height:44px;width:80px">Trocar</button></div>`,
  },
  {
    kind: "hard-cut",
    wrong: `<h1>Conta</h1><div id="pane" style="height:300px;overflow-y:auto"><div style="height:900px">Texto</div></div>`,
    right: `<h1 style="margin:0;border-bottom:1px solid">Conta</h1><div id="pane" style="height:300px;overflow-y:auto;border-bottom:1px solid"><div style="height:900px">Texto</div></div>`,
  },
  {
    kind: "foot-floats",
    wrong: `<div role="dialog" style="height:500px"><p>Senha</p><div class="dialog-footer"><button style="height:44px">Pronto</button></div></div>`,
    right: `<div role="dialog" style="height:500px;display:flex;flex-direction:column"><p>Senha</p><div class="dialog-footer" style="margin-top:auto"><button style="height:44px">Pronto</button></div></div>`,
  },
  {
    kind: "off-centre",
    wrong: `<button data-pill style="${CARD}display:flex;width:300px;height:44px">Criar</button>`,
    right: `<button data-pill style="${CARD}width:300px;height:44px">Criar</button>`,
  },
  {
    kind: "uneven",
    wrong: `<div style="display:flex"><button style="${CARD}height:44px;width:90px">Cancelar</button><button style="${CARD}height:52px;width:90px">Salvar</button></div>`,
    right: `<div style="display:flex"><button style="${CARD}height:44px;width:90px">Cancelar</button><button style="${CARD}height:44px;width:90px">Salvar</button></div>`,
  },
  {
    kind: "dot-first",
    wrong: `<p style="width:50px">Claude · Antigravity</p>`,
    right: `<p style="width:50px">Claude · Antigravity</p>`,
  },
  {
    kind: "spill",
    wrong: `<div style="${CARD}width:200px;display:flex">${`<button style="flex:none;width:60px;height:44px">Cor</button>`.repeat(5)}</div>`,
    right: `<div style="${CARD}width:200px;display:flex;flex-wrap:wrap">${`<button style="flex:none;width:60px;height:44px">Cor</button>`.repeat(5)}</div>`,
  },
  {
    kind: "short",
    wrong: `<p style="width:80px;overflow:hidden;white-space:nowrap;text-overflow:ellipsis">Fechamento mensal da empresa</p>`,
    right: `<p style="width:80px">Fechamento</p>`,
  },
  {
    kind: "touch",
    wrong: `<div style="padding:60px"><button style="width:28px;height:28px">x</button></div>`,
    right: `<div style="padding:60px"><button style="width:44px;height:44px">x</button></div>`,
  },
  {
    kind: "over",
    wrong: `<p style="margin:0">Atlas Assistente</p><p style="margin:-16px 0 0">Ontem de manhã</p>`,
    right: `<p style="margin:0">Atlas Assistente</p><p style="margin:0">Ontem de manhã</p>`,
  },
  {
    kind: "off-screen",
    wrong: `<button style="margin-left:320px;width:90px;height:44px">Ver</button>`,
    right: `<button style="margin-left:200px;width:90px;height:44px">Ver</button>`,
  },
];

test("each rule finds its fault, and lets the same thing done right be", { skip }, async () => {
  await chrome.page("Emulation.setDeviceMetricsOverride", {
    width: 360,
    height: 700,
    deviceScaleFactor: 1,
    mobile: true,
  });
  const kinds = async (body: string) => {
    const page = `<!doctype html><meta name="viewport" content="width=device-width"><style>body{margin:0;font:15px/20px sans-serif}button{font:inherit}</style>${body}`;
    await chrome.run(
      `(() => { document.open(); document.write(${JSON.stringify(page)}); document.close(); const pane = document.getElementById("pane"); if (pane) pane.scrollTop = 80; })()`,
    );
    return ((await chrome.run(`(${measurePhone})(true)`)) as { kind: string }[]).map((one) => one.kind);
  };
  for (const { kind, wrong, right } of FAULTS) {
    const [found, clean] = [await kinds(wrong), await kinds(right)];
    assert.ok(found.includes(kind), `${kind}: ${found}`);
    assert.ok(!clean.includes(kind), `${kind} on the right one: ${clean}`);
  }
});

for (const [what, scenario, pages, only] of [
  ["the main screens fit", "people", () => MAIN, undefined],
  ["every page fits", "people", () => EVERY, undefined],
  ["what a bot remembers fits", "memory", () => ["memory"], undefined],
  // Its words only: a conversation is still loading its pictures while it is measured.
  ["a question with more after it fits", "interactions", () => ["thread:thread-gamma"], ["broken-word", "narrow"]],
] as const)
  test(`${what} a 360 px phone`, { skip, timeout: 110_000 }, () => fit(scenario, pages(), only && [...only]));

test(
  "a room with a project folder fits a phone: its topics, one of them, its settings and the choice of a folder",
  {
    skip,
    timeout: 110_000,
  },
  () =>
    fit("rooms:folder", SCENARIOS["rooms:folder"]!, undefined, {
      modes: [
        { width: 360, text: "normal" },
        { width: 320, text: "largest" },
      ],
    }),
);

// A rule for the keyboard's focus that reaches further than its outline: "See all" was 90 px wide and 14 with the focus.
test("the keyboard's focus changes the size of nothing, on a computer", { skip, timeout: 110_000 }, async () => {
  const { fixture } = await openScenario(here, "home");
  try {
    await chrome.page("Emulation.setTouchEmulationEnabled", { enabled: false });
    await chrome.page("Emulation.setDeviceMetricsOverride", {
      width: 1440,
      height: 900,
      deviceScaleFactor: 1,
      mobile: false,
    });
    await chrome.page("Emulation.setEmulatedMedia", {
      features: [{ name: "prefers-reduced-motion", value: "reduce" }],
    });
    for (const page of ["home", "needs", "chats", "routines", "work", "settings&section=bots"]) {
      await chrome.page("Page.navigate", { url: `${fixture.url}/?page=${page}` });
      const ready = `document.querySelectorAll("main button").length > 1 && !document.querySelector(".app-loading, .kin-boot")`;
      for (const until = Date.now() + 20_000; Date.now() < until;) {
        await new Promise((done) => setTimeout(done, 200));
        if (await chrome.run(ready).catch(() => false)) break;
      }
      await new Promise((done) => setTimeout(done, 900));
      for (const type of ["keyDown", "keyUp"])
        // the focus that follows shows, as a keyboard's
        await chrome.page("Input.dispatchKeyEvent", { type, key: "Tab", code: "Tab", windowsVirtualKeyCode: 9 });
      const { seen, moved } = await chrome.run(`(() => {
        const all = [...document.querySelectorAll("main button, main a[href]")].filter((el) => el.checkVisibility());
        const moved = [];
        for (const el of all) {
          document.activeElement?.blur();
          const before = el.getBoundingClientRect();
          el.focus({ preventScroll: true });
          const after = el.getBoundingClientRect();
          if (Math.abs(before.width - after.width) > 1 || Math.abs(before.height - after.height) > 1)
            moved.push(el.textContent.slice(0, 40) + " " + Math.round(before.width) + " > " + Math.round(after.width));
        }
        return { seen: all.length, moved };
      })()`);
      assert.ok(seen > 0, `${page}: nothing to focus`);
      assert.deepEqual(moved, [], page);
    }
  } finally {
    await fixture.close();
  }
});

test("a question's title keeps its place beside the chat list in a small window of a computer", { skip }, async () => {
  const { fixture } = await openScenario(here, "interactions");
  try {
    await chrome.page("Emulation.setTouchEmulationEnabled", { enabled: false });
    await chrome.page("Emulation.setDeviceMetricsOverride", {
      width: 780,
      height: 800,
      deviceScaleFactor: 1,
      mobile: false,
    });
    await chrome.page("Page.navigate", { url: `${fixture.url}/?bot=gamma&thread=thread-gamma` });
    const title = "document.querySelector('.kin-qd-headtext')?.getBoundingClientRect().width ?? 0";
    const there = "Boolean(document.querySelector('.kin-qd-head .kin-qd-more'))";
    for (const until = Date.now() + 30_000; !(await chrome.run(there).catch(() => false)) && Date.now() < until;)
      await new Promise((resolve) => setTimeout(resolve, 100));
    assert.ok(await chrome.run(there), "the card with one more after it");
    assert.ok(Number(await chrome.run(title)) > 120, `the title has ${await chrome.run(title)} px`);
  } finally {
    await fixture.close();
  }
});

const LARGEST = [320, 360].map((width): Mode => ({ width, text: "largest" }));
// What the pictures of the owner's phone showed: the largest text on a narrow one.
for (const [what, scenario, pages, only, more] of [
  [
    "a receipt's addresses, titles and buttons are whole",
    "app-receipt",
    ["thread:rcp-dentist", "thread:rcp-wont"],
    ["broken-address", "broken-word", "wrap", "narrow", "one-word", "spill"],
    { modes: [{ width: 393, text: "normal" }, ...LARGEST] },
  ],
  [
    "the bar over the composer covers no button of what waits in line",
    "conversation",
    ["thread:thread-conv-vps"],
    ["covered", "broken-word"],
    { modes: LARGEST },
  ],
  [
    "the name of a helper's chat answers for itself, not for the way back",
    "questions",
    ["thread:thread-alpha-child"],
    ["covered", "taken"],
    { modes: [{ width: 393, text: "normal" }] },
  ],
  [
    "a routine's title has room beside Run",
    "routines",
    ["routines > ^Check backups"],
    ["broken-word"],
    { modes: LARGEST },
  ],
  [
    "the week's days and cards keep to themselves",
    "routines",
    ["week"],
    ["spill", "over", "broken-word"],
    { modes: LARGEST, locale: "en" },
  ],
  [
    "a paused chat's buttons stay in their card",
    "conversation",
    ["thread:thread-conv-beta-week"],
    ["spill", "wrap"],
    { modes: LARGEST, locale: "en", before: keepOne },
  ],
  [
    "a long address in Account and in People isn't cut in the middle",
    "people",
    ["settings:account", "settings:people"],
    ["broken-address"],
    { modes: [{ width: 320, text: "normal" }, ...LARGEST] },
  ],
] as const)
  test(what, { skip, timeout: 110_000 }, () => fit(scenario, [...pages], [...only], more as More));

test("the name of each day of the week stays off its edges", { skip, timeout: 110_000 }, async () => {
  const { fixture } = await openScenario(here, "routines");
  try {
    const tight: string[] = [];
    for (const language of ["en", "pt-BR"]) {
      await fixture.request("/api/settings", "PUT", { whatsNewSeen: version, language });
      await fixture.request("/api/telemetry", "PUT", { enabled: false });
      const wear = (width: number) =>
        chrome.page("Emulation.setDeviceMetricsOverride", { width, height: 769, deviceScaleFactor: 1, mobile: true });
      await wear(393);
      await chrome.page("Page.navigate", { url: `${fixture.url}/?page=routines&week=1` });
      const today = language === "en" ? "today" : "hoje";
      const there = `document.querySelector(".wk-day-phone[aria-current]")?.innerText.toLowerCase().includes("${today}")`;
      for (const until = Date.now() + 30_000; !(await chrome.run(there).catch(() => false)) && Date.now() < until;)
        await new Promise((resolve) => setTimeout(resolve, 200));
      for (const zoom of [1, 1.25])
        for (const width of [320, 360, 393]) {
          await wear(width);
          await chrome.run(`document.documentElement.style.setProperty("--kin-zoom", "${zoom}")`);
          await new Promise((resolve) => setTimeout(resolve, 150));
          const days = (await chrome.run(
            `[...document.querySelectorAll(".wk-day-phone")].map((day) => { const words = document.createRange(); words.selectNodeContents(day.firstElementChild); const said = Math.max(...[...words.getClientRects()].map((one) => one.width)); return [day.firstElementChild.innerText, (day.getBoundingClientRect().width - said) / 2]; })`,
          )) as [string, number][];
          assert.equal(days.length, 7);
          for (const [word, room] of days)
            if (room < 1) tight.push(`${width} px, text ${zoom}: ${word} (${room.toFixed(1)} px)`);
        }
    }
    assert.deepEqual(tight, []);
  } finally {
    await fixture.close();
  }
});

test(
  "what a room says of its paused bots is read whole on the narrowest phone",
  { skip, timeout: 110_000 },
  async () => {
    const { fixture } = await openScenario(here, "rooms");
    try {
      await fixture.request("/api/settings", "PUT", { whatsNewSeen: version, language: "pt-BR" });
      await fixture.request("/api/telemetry", "PUT", { enabled: false });
      const { body } = await fixture.request("/api/bots");
      const slugs = (body.bots ?? body).slice(0, 3).map((bot: { slug: string }) => bot.slug) as string[];
      const { room } = (await fixture.request("/api/rooms", "POST", { name: "casa", members: slugs })).body;
      const cut: string[] = [];
      for (const [paused, responder] of [
        [1, "lead"],
        [1, "everyone"],
        [2, "everyone"],
      ] as const) {
        await fixture.request(`/api/bots/${slugs[paused - 1]}/pause`, "POST", { until: null, running: "stop" });
        const set = { settings: { defaultResponder: responder, lead: slugs[0] } };
        assert.equal((await fixture.request(`/api/rooms/${room.id}`, "PATCH", set)).status, 200);
        for (const zoom of [1, 1.25]) {
          await chrome.page("Emulation.setDeviceMetricsOverride", {
            width: 320,
            height: 769,
            deviceScaleFactor: 1,
            mobile: true,
          });
          await chrome.page("Page.navigate", { url: `${fixture.url}/?room=${room.id}` });
          const words = `document.querySelector(".kin-cmp-hint")?.textContent ?? ""`;
          for (const until = Date.now() + 15_000; Date.now() < until;) {
            await chrome
              .run(
                `(() => { document.documentElement.style.setProperty("--kin-zoom", "${zoom}"); const f = document.querySelector(".chat-composer textarea"); f.blur(); f.focus(); })()`,
              )
              .catch(() => {});
            await new Promise((resolve) => setTimeout(resolve, 300));
            if (/em pausa/u.test(String(await chrome.run(words).catch(() => "")))) break;
          }
          const said = await chrome.run(
            `(() => { const el = document.querySelector(".kin-cmp-hint"); return { text: el?.textContent, cut: !el || el.scrollHeight > el.clientHeight + 2 || el.scrollWidth > el.clientWidth + 1 }; })()`,
          );
          if (said.cut || !/em pausa/u.test(said.text)) cut.push(`${responder}, text ${zoom}: ${said.text}`);
        }
      }
      assert.deepEqual(cut, []);
    } finally {
      await fixture.close();
    }
  },
);

/** Pauses a bot, and writes to it as a person does: the message is kept. */
async function keepOne(fixture: Awaited<ReturnType<typeof openScenario>>["fixture"]) {
  await fixture.request("/api/settings", "PUT", { language: "en", whatsNewSeen: version });
  await fixture.request("/api/telemetry", "PUT", { enabled: false });
  await fixture.request("/api/bots/beta/pause", "POST", { until: null, running: "finish" });
  await chrome.page("Emulation.setDeviceMetricsOverride", {
    width: 393,
    height: 769,
    deviceScaleFactor: 1,
    mobile: true,
  });
  await chrome.page("Page.navigate", { url: `${fixture.url}/?bot=beta&thread=thread-conv-beta-week` });
  const kept = async () => (await fixture.request("/api/bot-pauses")).body.bots[0]?.kept.length === 1;
  for (const until = Date.now() + 30_000; !(await kept()) && Date.now() < until;) {
    await chrome
      .run(
        `(() => { const field = document.querySelector(".chat-composer textarea"); Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value").set.call(field, "Check the car"); field.dispatchEvent(new Event("input", { bubbles: true })); })()`,
      )
      .catch(() => {});
    await new Promise((done) => setTimeout(done, 300));
    await chrome.run(`document.querySelector('.chat-composer button[aria-label="Send"]')?.click()`).catch(() => {});
    await new Promise((done) => setTimeout(done, 1500));
  }
  assert.ok(await kept(), "the message is kept");
}

test("the month's faces are never over a day's numbers, with a day open beside it", { skip }, async () => {
  const { fixture } = await openScenario(here, "routines");
  try {
    await fixture.request("/api/settings", "PUT", { whatsNewSeen: version, language: "en" });
    await chrome.page("Emulation.setTouchEmulationEnabled", { enabled: false });
    await chrome.page("Emulation.setDeviceMetricsOverride", {
      width: 1440,
      height: 900,
      deviceScaleFactor: 1,
      mobile: false,
    });
    await chrome.page("Page.navigate", { url: `${fixture.url}/?page=routines&week=1` });
    const press = `[...document.querySelectorAll("button")].find((one) => one.textContent.trim() === "Month")?.click()`;
    const wrapped = `[...document.querySelectorAll(".mo-day")].some((day) => new Set([...day.querySelectorAll(".mo-faces > *")].map((one) => Math.round(one.getBoundingClientRect().top))).size > 1)`;
    for (const until = Date.now() + 30_000; !(await chrome.run(wrapped).catch(() => false)) && Date.now() < until;) {
      await chrome.run(press).catch(() => {});
      await new Promise((resolve) => setTimeout(resolve, 300));
    }
    assert.ok(await chrome.run(wrapped), "a day has more faces than fit its line");
    const over = await chrome.run(
      `[...document.querySelectorAll(".mo-day")].filter((day) => { const last = [...day.querySelectorAll(".mo-faces > *")].at(-1); return last && last.getBoundingClientRect().bottom > day.querySelector(".mo-said").getBoundingClientRect().top; }).map((day) => day.textContent)`,
    );
    assert.deepEqual(over, []);
  } finally {
    await fixture.close();
  }
});

/* oxlint-disable unicorn/consistent-function-scoping -- it is sent to the page whole */
/** What is wrong in the month as it is on screen: a day's words past its edge or on another's, a control on another, a day too narrow. */
function monthFaults(open: boolean): string[] {
  const out: string[] = [];
  const zoom = Number(getComputedStyle(document.documentElement).zoom) || 1;
  const box = (el: Element) => el.getBoundingClientRect();
  const linesOf = (el: Element) => {
    const range = document.createRange();
    range.selectNodeContents(el);
    return [...range.getClientRects()].filter((one) => one.width > 1);
  };
  const days = [...document.querySelectorAll(".mo-day")];
  const grid = box(document.querySelector(".mo-grid")!);
  for (const day of days) {
    const edge = box(day);
    if (edge.width < 32 * zoom) out.push(`a day ${Math.round(edge.width)} px wide`);
    for (const line of [...linesOf(day), ...[...day.querySelectorAll(".mo-faces > *, .mo-dots > *")].map(box)])
      if (line.width > 0 && (line.right > edge.right + 1 || line.left < edge.left - 1 || line.bottom > edge.bottom + 1))
        out.push(`${day.textContent} past its day`);
    const said = day.querySelector(".mo-said")!;
    const face = said && [...day.querySelectorAll(".mo-faces > *")].at(-1);
    if (face && box(said).height && box(face).bottom > box(said).top + 1)
      out.push(`${day.textContent}: faces on words`);
  }
  if (grid.right > innerWidth + 1) out.push("the calendar is past the window");
  const filters = [...document.querySelectorAll(".mo-main .wk-filter, .kin-pagebar button")].filter(
    (one) => box(one).width && one.checkVisibility({ opacityProperty: true, visibilityProperty: true }),
  );
  for (const [at, a] of filters.entries())
    for (const b of filters.slice(at + 1)) {
      const [x, y] = [box(a), box(b)];
      const over =
        Math.min(x.right, y.right) - Math.max(x.left, y.left) > 1 &&
        Math.min(x.bottom, y.bottom) - Math.max(x.top, y.top) > 1;
      if (over && !a.contains(b) && !b.contains(a)) out.push(`"${a.textContent}" on "${b.textContent}"`);
    }
  const panel = document.querySelector(".mo-body > .wk-panel");
  if (!!panel !== open) out.push(open ? "no day beside it" : "a day beside it");
  if (panel && box(panel).right > innerWidth + 1) out.push("the day is past the window");
  if (document.documentElement.scrollWidth > document.documentElement.clientWidth + 1)
    out.push("the page slides sideways");
  return [...new Set(out)];
}
/* oxlint-enable unicorn/consistent-function-scoping */
const size = (width: number) =>
  chrome.page("Emulation.setDeviceMetricsOverride", { width, height: 900, deviceScaleFactor: 1, mobile: false });
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
for (const locale of ["pt-BR", "en"])
  test(
    `the month keeps to its days from 1440 to 780 px, with a day open and closed: ${locale}`,
    { skip, timeout: 110_000 },
    async () => {
      const { fixture } = await openScenario(here, "routines");
      try {
        await fixture.request("/api/settings", "PUT", { whatsNewSeen: version, language: locale });
        await fixture.request("/api/telemetry", "PUT", { enabled: false });
        await chrome.page("Emulation.setTouchEmulationEnabled", { enabled: false });
        await chrome.page("Emulation.setEmulatedMedia", {
          features: [{ name: "prefers-reduced-motion", value: "reduce" }],
        });
        await size(1440);
        await chrome.page("Page.navigate", { url: `${fixture.url}/?page=routines&week=1` });
        const there = `!!document.querySelector(".mo-day[aria-current] .wk-dot")`;
        const press = `[...document.querySelectorAll("button")].find((one) => /^(Month|Mês)$/.test(one.textContent.trim()))?.click()`;
        for (const until = Date.now() + 30_000; !(await chrome.run(there).catch(() => false)) && Date.now() < until;) {
          await chrome.run(press).catch(() => {});
          await pause(300);
        }
        const wrong: string[] = [];
        for (const open of [true, false]) {
          if (!open) await chrome.run(`document.querySelector(".mo-body > .wk-panel .wk-close").click()`);
          for (const zoom of [1, 1.25])
            for (const width of [1440, 1366, 1280, 1200, 1024, 900, 820, 780]) {
              await size(width);
              await chrome.run(
                `document.documentElement.style.setProperty("--kin-zoom", "${zoom}"), dispatchEvent(new Event("resize"))`,
              );
              await pause(150);
              for (const one of (await chrome.run(`(${monthFaults})(${open})`)) as string[])
                wrong.push(`${width} px, text ${zoom}, ${open ? "open" : "closed"}: ${one}`);
            }
        }
        // The last is the narrowest: the day is under the calendar there, and choosing one shows it.
        await chrome.run(`document.querySelector(".mo-day[aria-current]").click()`);
        await pause(300);
        const seen = `(() => { const panel = document.querySelector(".mo-body > .wk-panel").getBoundingClientRect(); return panel.top < innerHeight - 100 && panel.top > document.querySelector(".mo-grid").getBoundingClientRect().bottom; })()`;
        if (!(await chrome.run(seen))) wrong.push("the chosen day is out of sight");
        assert.deepEqual(wrong, []);
      } finally {
        await fixture.close();
      }
    },
  );

type More = {
  modes?: Mode[];
  locale?: string;
  before?: (fixture: Awaited<ReturnType<typeof openScenario>>["fixture"]) => Promise<void>;
};
async function fit(
  scenario: string,
  pages: string[],
  only?: string[],
  { modes = [{ width: 360, text: "normal" }], locale, before: first }: More = {},
) {
  const told: string[] = [];
  const { fixture, ...door } = await openScenario(here, scenario);
  try {
    await first?.(fixture);
    const { found, states } = await auditPhone({
      chrome,
      fixture,
      ...door,
      scenario,
      version,
      modes,
      ...(locale ? { locale } : {}),
      pages,
      only,
      say: (line) => told.push(line),
    });
    assert.ok(states >= pages.length, told.join("\n")); // "rooms" is one screen for each
    const left = found.filter((one) => !allowed(one));
    assert.equal(left.length, 0, `\n${left.map(describe).join("\n")}`);
  } finally {
    await fixture.close();
  }
}
const EVERY =
  "home needs chats work routines week map dashboard health bot memory rooms settings:people settings:roles settings:team-usage settings:log settings:general settings:notifications settings:voice settings:permissions settings:models settings:usage settings:connectors settings:machines settings:channels".split(
    " ",
  );
const MAIN = [
  "list",
  "list > ^(Criar|Novo) > bot",
  "settings:account > ^Editar$",
  "settings:organization",
  "settings:updates",
  "settings:bots",
  "settings:vault > Prefeitura",
];
