// The phone's check (phone-audit.mts): its rules find what the owner found on theirs, and the main screens have none of it at
// 360 px. A real browser over the built app; Node on Linux and macOS only (one run says it, and each opens a Chrome).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { after, before, test } from "node:test";
import path from "node:path";
import { findChrome, openChrome, type Chrome } from "./audit-chrome.mts";
import { measurePhone } from "./audit-phone-page.mts";
import { allowed, auditPhone, describe, openScenario } from "./phone-audit.mts";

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

async function fit(scenario: string, pages: string[], only?: string[]) {
  const told: string[] = [];
  const { fixture, ...door } = await openScenario(here, scenario);
  try {
    const { found, states } = await auditPhone({
      chrome,
      fixture,
      ...door,
      scenario,
      version,
      modes: [{ width: 360, text: "normal" }],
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
