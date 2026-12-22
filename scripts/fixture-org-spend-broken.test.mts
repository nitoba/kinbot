// (organizations stage 3, final review P3-2) A damaged team limits file never lets a person through: on the real gateway, a restart
// with `org-spend.json` unreadable refuses every person's turn (`not-checked`) while the server owner still talks; the damaged
// bytes are kept aside, a second restart keeps the refusal (it was written down), and an admin saving the organization's limits
// lets its people talk again. The organization usage a person (an admin) reads never carries the owner's plan price (P3-1).
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { ANA, browser } from "../server/account-testkit.mts";
import { createFixture } from "./fixture.mts";

const cli = fileURLToPath(new URL("../server/cli.mts", import.meta.url));
const CARLA = { name: "Carla", email: "carla@example.com", password: "carla has a password" };
const ADA = { name: "Ada", email: "ada@example.com", password: "ada has a password" };

test(
  "a damaged limits file: people are refused (not-checked) across restarts, the owner talks, an admin's save lets them back",
  { timeout: 180_000 },
  async () => {
    process.env.FIXTURE_ACCOUNT = "setup";
    const fixture = await createFixture({ scenario: "rooms" });
    delete process.env.FIXTURE_ACCOUNT;
    try {
      const appDir = path.join(fixture.root, "bots", ".botapp");
      const file = path.join(appDir, "org-spend.json");
      const env = {
        PATH: process.env.PATH!,
        HOME: path.join(fixture.root, "home"),
        USERPROFILE: path.join(fixture.root, "home"), // os.homedir() on Windows
        BOTS_ROOT: path.join(fixture.root, "bots"),
        PORT: new URL(fixture.url).port,
        TMPDIR: process.env.TMPDIR ?? "/var/tmp",
      };
      const link = spawnSync(process.execPath, [cli, "setup-link"], { env, encoding: "utf8" });
      assert.equal(link.status, 0, link.stderr);
      let owner = browser(fixture.url);
      const token = new URL(link.stdout.trim().split("\n")[0]!).hash.split("=")[1];
      assert.equal((await owner.post("/api/account", { ...ANA, token })).status, 201);
      const org = (await owner.get("/api/organizations")).body.organizations[0].id as string;
      const created = await owner.post("/api/rooms", { name: "casa", members: ["alpha", "beta"] });
      assert.equal(created.status, 201, JSON.stringify(created.body));
      const casa = created.body.room.id as string;
      const signIn = async (who: { email: string; password: string }) => {
        const page = browser(fixture.url);
        const answer = await page.post("/api/account/sign-in", { email: who.email, password: who.password });
        assert.equal(answer.status, 200, JSON.stringify(answer.body));
        return page;
      };
      /** After a start the gateway reads its rooms again: a post waits until the room opens for the person. */
      const roomOpens = async (page: ReturnType<typeof browser>) => {
        for (let waited = 0; waited < 30_000; waited += 100) {
          if ((await page.get(`/api/rooms/${casa}`)).status === 200) return;
          await new Promise((resolve) => setTimeout(resolve, 100));
        }
        assert.fail("the room never opened after the restart");
      };
      const join = async (role: string, rooms: string[], who: typeof CARLA) => {
        const invite = await owner.post(`/api/organizations/${org}/invites`, {
          role,
          rooms,
          validityMs: 3_600_000,
          uses: 1,
        });
        assert.equal(invite.status, 201, JSON.stringify(invite.body));
        const secret = (invite.body.link as string).split("#invite=")[1]!;
        const accepted = await browser(fixture.url).post("/api/invites/accept", {
          secret,
          ...who,
          password2: who.password,
        });
        assert.equal(accepted.status, 201);
        return signIn(who);
      };
      let carla = await join("member", [casa], CARLA);
      let ada = await join("admin", [], ADA);
      const post = (page: ReturnType<typeof browser>, text: string) =>
        page.post(`/api/rooms/${casa}/messages`, { text, mentions: [] });

      // A limit far away, written at once (no turn ran, so no later write of the file is pending).
      const limit = `/api/organizations/${org}/usage/limits`;
      assert.equal((await ada.put(limit, { scope: "org", limitUsd: 1000 })).status, 200);
      assert.match(await readFile(file, "utf8"), /"org":1000/);

      // The file is damaged, then Kinbot starts again.
      await writeFile(file, "{ not json");
      await fixture.restart();
      carla = await signIn(CARLA);
      ada = await signIn(ADA);
      owner = await signIn(ANA);
      await roomOpens(carla);
      await roomOpens(owner);
      const refused = await post(carla, "after the damage");
      assert.equal(refused.status, 429, `a damaged limits file let a person through: ${JSON.stringify(refused.body)}`);
      assert.equal(refused.body.code, "spend-limit");
      assert.equal(refused.body.reason, "not-checked");
      assert.equal((await post(owner, "the server owner talks")).status, 202, "the server owner is never stopped here");
      const kept = (await readdir(appDir)).filter((name) => name.startsWith("org-spend.json.broken-"));
      assert.equal(kept.length, 1, "the damaged file is kept aside");
      assert.equal(await readFile(path.join(appDir, kept[0]!), "utf8"), "{ not json");
      assert.equal((await ada.get(`/api/organizations/${org}/usage`)).body.limitsUnknown, true, "the admin is told");

      // A second restart doesn't forget it: still refused, and nothing new is set aside.
      await fixture.restart();
      carla = await signIn(CARLA);
      ada = await signIn(ADA);
      await roomOpens(carla);
      assert.equal((await post(carla, "after a second restart")).body.reason, "not-checked");
      assert.equal((await readdir(appDir)).filter((name) => name.startsWith("org-spend.json.broken-")).length, 1);

      // The admin saves the organization's limits (one set and removed): its people talk again, and stay so after a restart.
      assert.equal((await ada.put(limit, { scope: "org", limitUsd: 50 })).status, 200);
      const cleared = await ada.put(limit, { scope: "org", limitUsd: null });
      assert.equal(cleared.status, 200);
      assert.equal(cleared.body.limitsUnknown, false);
      assert.equal((await post(carla, "limits saved again")).status, 202);
      await fixture.restart();
      carla = await signIn(CARLA);
      await roomOpens(carla);
      assert.equal((await post(carla, "after the last restart")).status, 202);

      // P3-1: the owner's plan has a price; an admin (a person) reads the organization's usage without it, in money.
      owner = await signIn(ANA);
      const plan = await owner.put("/api/plan-usage", {
        unit: "percent",
        plans: { claudeAgent: { amount: 550, currency: "BRL" } },
      });
      assert.equal(plan.status, 200, JSON.stringify(plan.body));
      ada = await signIn(ADA);
      const adminView = await ada.get(`/api/organizations/${org}/usage`);
      assert.equal(adminView.status, 200);
      assert.equal(adminView.body.display?.planUsd ?? null, null, "an admin sees the owner's plan price");
      assert.notEqual(
        adminView.body.display?.unit,
        "percent",
        "a person counts in money, not in % of the owner's plan",
      );
      assert.ok(
        (await owner.get(`/api/organizations/${org}/usage`)).body.display?.planUsd > 0,
        "the owner sees their plan",
      );
    } finally {
      await fixture.close();
    }
  },
);
