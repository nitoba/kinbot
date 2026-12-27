// What makes a room easy to read: the names a message calls, marked as it is written and as it is read; whose messages are on which side.
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { after, afterEach, test } from "node:test";
import { moduleEnv } from "./harness.mts";

const env = await moduleEnv(
  "room-reading",
  (path) => `export { MentionMarks } from ${path("components/kinbot/composer/MentionMarks.tsx")};
export { BotLink } from ${path("components/BotMention.tsx")};
export { applyLook, lookOf } from ${path("lib/kinbot/themeLook.ts")};
export { MemberFaces } from ${path("components/kinbot/SidebarRooms.tsx")};
export { RichMarkdown } from ${path("components/RichMarkdown.tsx")};
export { personNames, personIn } from ${path("lib/kinbot/youMention.ts")};`,
);
const { h, mod } = env;
const { MentionMarks } = mod as any;
after(() => env.close());
afterEach(() => env.unmount());

const WHO = [{ name: "Ana", color: "red" }, { name: "Ana Clara", color: "blue" }, { name: "everyone" }];
const show = async (text: string, who: readonly object[] = WHO) => {
  await env.unmount();
  await env.mount(h("div", {}, h("textarea", { defaultValue: text }), h(MentionMarks, { text, who })));
  return document.querySelector<HTMLElement>(".kin-marks");
};
const turn = (author: object | null) => [{ runs: [{ runId: "r1" }], author }];
const members = (count: number) =>
  Array.from({ length: count }, (_, at) => ({ slug: `b${at}`, name: `b${at}`, shape: "blob", color: "teal" }));
const marks = (box: HTMLElement | null) => [...(box?.querySelectorAll("mark") ?? [])].map((mark) => mark.textContent);

test("only names that can be called are marked, the longest one first", async () => {
  assert.deepEqual(marks(await show("@Ana Clara, veja com a @ana e @everyone. A @Bia não está.")), [
    "@Ana Clara",
    "@ana",
    "@everyone",
  ]);
  assert.equal(!!(await show("sem ninguém, só ana@exemplo.com")), false);
  assert.equal(!!(await show("@Ana", [])), false);
  assert.equal(!!(await show("`@Ana` é código")), false);
});

test("the copy has every word of the box, so each mark falls on its name", async () => {
  const text = "  @Ana\n\nduas  linhas, e uma vazia\n";
  const box = await show(text);
  assert.equal(box?.textContent, `${text}​`);
  assert.equal(box?.getAttribute("aria-hidden"), "true");
});

test("it scrolls with the box", async () => {
  const box = (await show("@Ana\n".repeat(40)))!;
  const field = document.querySelector("textarea")!;
  field.scrollTop = 120;
  field.dispatchEvent(new Event("scroll"));
  assert.equal(box.scrollTop, 120);
  assert.ok(box.hasAttribute("data-faded"));
});

test("no box for words has a height a person can't drag", () => {
  const src = new URL("../src/", import.meta.url);
  for (const file of readdirSync(src, { recursive: true, encoding: "utf8" })) {
    if (!file.endsWith(".tsx")) continue;
    for (const [field] of readFileSync(new URL(file, src), "utf8").matchAll(/<textarea[\s\S]*?\/>/g))
      assert.doesNotMatch(field, /!h-|h-\S+!/, `${file}: an !important height cancels the corner that resizes it`);
  }
});

test("a bot that calls the person shows their name, whoever wrote the message", async () => {
  const { personNames, personIn, BotLink } = mod as any;
  const shown = (turns: object[], owner = "Marina Alves") => personIn(personNames(turns, "r1", owner)[0].slug);
  assert.equal(shown(turn(null)), "Marina");
  assert.equal(shown(turn({ name: "Marina Alves", serverOwner: true })), "Marina");
  assert.equal(
    shown(turn({ name: "Ana Beatriz", serverOwner: false })),
    "Ana",
    "the one the reply answers, not the owner",
  );
  assert.equal(shown([], ""), "You", "nobody told Kinbot a name");
  assert.equal(personIn("ana"), null, "a bot is a bot");
  const names = personNames([], null, "Marina Alves").map((one: { name: string }) => one.name);
  assert.deepEqual(names, ["user", "you", "Marina Alves", "Marina"]);
  await env.unmount();
  await env.mount(h(BotLink, { href: `bot:${encodeURIComponent("@João")}` }, "@user"));
  assert.equal(document.querySelector(".kin-called-you")?.textContent, "@João");
});

test("whose messages sit on which side: a switch on <html>, none for yours on the right", () => {
  const { applyLook, lookOf } = mod as any;
  const root = document.documentElement;
  const wear = (messageSides?: string) => {
    applyLook(lookOf({ theme: "dark", messageSides }, [], false));
    return root.dataset.sides;
  };
  assert.deepEqual([wear("left"), wear("right"), wear("split"), wear()], ["left", "right", undefined, undefined]);
});

test("the narrow sidebar has room for three faces, or two and how many more", async () => {
  const { MemberFaces } = mod as any;
  const drawn = async (count: number, narrow: boolean) => {
    await env.unmount();
    await env.mount(h(MemberFaces, { members: members(count), narrow }));
    return [
      document.querySelectorAll(".kin-member-face").length,
      document.querySelector(".kin-member-more")?.textContent ?? "",
    ];
  };
  assert.deepEqual(await drawn(3, true), [3, ""]);
  assert.deepEqual(await drawn(8, true), [2, "+6"]);
  assert.deepEqual(await drawn(8, false), [3, "+5"]);
});

test("an address a bot wrote by hand neither breaks the room nor passes for a person", async () => {
  const { RichMarkdown, BotLink, personNames } = mod as any;
  const bots = personNames([], null, "Marina Alves");
  const said =
    "[one](bot:%zz) [two](bot:%FF) [three](bot:@Boss) [four](bot:%40Boss) [five][x] @user\n\n[x]: bot:%40Boss";
  await env.unmount();
  await env.mount(h(RichMarkdown, { bots, components: { a: BotLink } }, said));
  const main = document.querySelector("main")!;
  assert.match(main.textContent ?? "", /one two three four five/);
  assert.deepEqual(
    [...main.querySelectorAll(".kin-called-you")].map((mark) => mark.textContent),
    ["@Marina"],
  );
});
