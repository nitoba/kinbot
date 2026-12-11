// A script of the owner's, as one runs today: it uploads a PDF to T3, writes to a room with its access key, and follows the
// answer through the room and the events. Through the real gateway and the fake T3.
import assert from "node:assert/strict";
import { test } from "node:test";
import { T3Client } from "../server/t3rpc.mts";
import { createFixture } from "./fixture.mts";

const PDF = Buffer.from("%PDF-1.4\n%%EOF\n");

test(
  "a script's whole round: upload, message, the room's answer, the events, and the limits",
  { timeout: 60_000 },
  async () => {
    const fixture = await createFixture({ scenario: "rooms" });
    const t3 = `http://127.0.0.1:${fixture.t3Port}`;
    const rpc = new T3Client({ baseUrl: t3, token: "fixture-only" });
    const stream = new AbortController();
    try {
      const room = (await fixture.request("/api/rooms", "POST", { name: "casa", members: ["alpha", "beta"] })).body
        .room;
      const { body } = await fixture.request("/api/account/keys", "POST", { name: "discord", room: room.id });
      const script = async (route: string, sent?: unknown) => {
        const res = await fetch(fixture.url + route, {
          method: sent === undefined ? "GET" : "POST",
          headers: { authorization: `Bearer ${body.key}`, "content-type": "application/json" },
          body: sent === undefined ? undefined : JSON.stringify(sent),
        });
        return { status: res.status, headers: res.headers, body: (await res.json()) as any };
      };
      const messages = `/api/rooms/${room.id}/messages`;

      let heard = "";
      const events = await fetch(`${fixture.url}/api/events`, {
        headers: { authorization: `Bearer ${body.key}` },
        signal: stream.signal,
      });
      void (async () => {
        for await (const chunk of events.body!) heard += Buffer.from(chunk).toString();
      })().catch(() => {});

      await rpc.connect();
      const upload = async (name: string) => {
        const file = { type: "file", name, mimeType: "application/pdf", sizeBytes: PDF.length };
        const made = (await rpc.call("attachments.createUploadUrl", file)) as any;
        assert.equal((await fetch(t3 + made.relativeUrl, { method: "POST", body: PDF })).status, 200);
        return { ...file, id: made.attachmentId as string };
      };
      const pdf = await upload("relatorio.pdf");
      assert.match(pdf.id, /^pending-[0-9a-f-]{36}-pdf$/, "what T3 calls a new upload");

      const text = "[ref 42] Ana: segue o relatório\nsegunda linha";
      const sent = await script(messages, { text, mentions: ["beta"], attachments: [pdf] });
      assert.equal(sent.status, 202, JSON.stringify(sent.body));

      let read: any;
      for (let i = 0; i < 100 && read?.turns[0]?.status !== "done"; i++) {
        await new Promise((resolve) => setTimeout(resolve, 100));
        read = (await script(`/api/rooms/${room.id}`)).body.room;
      }
      const turn = read.turns.find((each: any) => each.text.startsWith("[ref 42]"));
      assert.equal(turn.text, text, "the text exactly as it was sent");
      assert.equal(turn.id, sent.body.turn.id);
      assert.ok(Date.parse(turn.at));
      assert.deepEqual(
        [turn.status, turn.runs.map((run: any) => [run.slug, run.status])],
        ["done", [["beta", "replied"]]],
      );
      assert.equal(read.name, "casa");
      assert.deepEqual(
        read.members.map((member: any) => [member.slug, member.status]),
        [
          ["alpha", "ready"],
          ["beta", "ready"],
        ],
      );
      assert.deepEqual(
        turn.attachments.map((file: any) => [file.name, file.id.startsWith("pending-")]),
        [["relatorio.pdf", false]],
        "the bot's conversation has its own copy",
      );
      for (let i = 0; i < 40 && !heard.includes("event: rooms"); i++)
        await new Promise((resolve) => setTimeout(resolve, 50));
      assert.deepEqual([...new Set(heard.match(/^event: .+$/gm))], ["event: hello", "event: rooms"]);

      const threadId = room.members[1].threadId;
      const got = (await rpc.call("orchestration.getThreadProjection", { threadId })) as any;
      const item = got.turnItems.find((each: any) => each.type === "user_message");
      assert.match(
        item.text,
        /program "discord"[^\n]*\nprogram> \[ref 42\] Ana: segue o relatório\nprogram> segunda linha\n/,
      );
      assert.match(item.text, /The user's program "discord" attached: relatorio\.pdf/);
      assert.equal(item.attachments.length, 1);

      // The copy has an id a key may not send: it could as well be another conversation's.
      const copied = await script(messages, { text: "x", attachments: [{ ...pdf, id: turn.attachments[0].id }] });
      assert.equal(copied.status, 403, JSON.stringify(copied.body));
      const owner = await fixture.request(messages, "POST", { text: "mine", mentions: ["beta"] });
      assert.equal(owner.status, 202);
      const statuses = [];
      let refused: any;
      for (let i = 0; i < 12; i++) {
        const each = await script(messages, { text: `n${i}`, mentions: ["beta"] });
        statuses.push(each.status);
        if (each.status === 429) refused = each;
      }
      assert.ok(statuses.filter((status) => status === 202).length >= 5, String(statuses));
      assert.equal(statuses.at(-1), 429);
      assert.match(refused.body.code, /^key-(rate|queue)$/);
      assert.ok(Number(refused.headers.get("retry-after")) >= 1);
      assert.equal(
        (await fixture.request(messages, "POST", { text: "still mine" })).status,
        202,
        "the owner has no limit",
      );
    } finally {
      stream.abort();
      rpc.close();
      await fixture.close();
    }
  },
);
