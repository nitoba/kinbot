// (organizations stage 2.8 and 2.9) What a room's bots wait on, and who may answer: members and visitors never approve, the first
// answer wins and is recorded, and every person's Needs you and unread are their own.
import assert from "node:assert/strict";
import type { IncomingMessage } from "node:http";
import { test } from "node:test";
import type { OrgRole } from "./principal.mts";
import { createAnswerStore } from "./request-answers.mts";
import { createPersonSeen } from "./person-seen.mts";
import type { MessageAuthor } from "./room-author.mts";
import { createRoomRequests, news, type AnswerInput, type Viewer, type Waiting } from "./room-requests.mts";
import { createRequestRoutes } from "./room-requests-routes.mts";
import type { Room } from "./rooms.mts";
import type { RoomQuestionView } from "../shared/room-people.mts";

const author = (personId: string, role: OrgRole | null, serverOwner = false): MessageAuthor => ({
  personId,
  name: personId.toUpperCase(),
  serverOwner,
  role,
});
const ROLES: Record<string, OrgRole> = { ana: "member", carla: "admin", dan: "admin", vic: "visitor", olga: "owner" };
const viewer = (personId: string, serverOwner = false): Viewer => ({
  personId,
  name: personId.toUpperCase(),
  serverOwner,
});
const SERVER_OWNER = viewer("bruno", true);

const turnBy = (id: string, who: MessageAuthor | null, extra: Record<string, unknown> = {}) => ({
  id,
  at: "2026-01-01T10:00:00.000Z",
  text: "do it",
  mentions: [],
  replyTo: null,
  status: "done",
  runs: [{ slug: "alpha", runId: `run-${id}`, at: "2026-01-01T10:01:00.000Z", status: "replied" }],
  ...(who ? { author: who } : {}),
  ...extra,
});
const roomOf = (turns: unknown[], id = "r1"): Room =>
  ({
    id,
    name: "Finance",
    turns,
    members: [{ slug: "alpha", threadId: `t-${id}` }],
    formerMembers: [],
  }) as unknown as Room;

function kit({
  turns,
  waiting = [{ threadId: "t-r1", requestId: "q1", what: "command", at: "2026-01-01T10:05:00.000Z" }],
  respond = async () => {},
  botOrg = (): string | null => "orgA",
  questions,
}: {
  turns: unknown[];
  waiting?: Waiting[];
  respond?: (threadId: string, requestId: string, input: AnswerInput) => Promise<void>;
  botOrg?: (slug: string) => string | null;
  questions?: ConstructorParameters<typeof Object> extends never
    ? never
    : Parameters<typeof createRoomRequests>[0]["questions"];
}) {
  const room = roomOf(turns);
  const sent: { threadId: string; requestId: string; input: AnswerInput }[] = [];
  const answers = createAnswerStore({ now: () => Date.parse("2026-01-01T10:10:00.000Z") });
  const requests = createRoomRequests({
    rooms: async () => [room],
    waiting: async () => waiting,
    roomOrg: () => "orgA",
    botOrg,
    botName: () => "Alpha",
    directory: {
      roleOf: (personId) => ROLES[personId] ?? null,
      // the visitor was given the room; so was the member; admins and owners open all
      mayOpen: (personId) => ROLES[personId] !== undefined,
      admins: () => ["carla", "dan", "olga"],
    },
    respond: async (threadId, requestId, input) => {
      await respond(threadId, requestId, input);
      sent.push({ threadId, requestId, input });
    },
    answers,
    ...(questions ? { questions } : {}),
    now: () => Date.parse("2026-01-01T10:10:00.000Z"),
  });
  return { requests, sent, room };
}

const approve: AnswerInput = { decision: "accept" };

test("a member or a visitor never approves, whoever asked; an admin, an owner and the server owner do", async () => {
  const { requests, sent } = kit({ turns: [turnBy("t1", author("ana", "member"))] });
  const refused = async (who: Viewer) => requests.answer(who, "r1", { threadId: "t-r1", requestId: "q1" }, approve);
  assert.deepEqual(await refused(viewer("ana")), {
    status: 403,
    body: { error: "Only admins approve.", code: "admins-approve" },
  }); // the person who asked is a member: they may not approve their own
  assert.equal((await refused(viewer("vic"))).status, 403);
  assert.equal(((await refused(viewer("vic"))).body as { code: string }).code, "visitors-read");
  assert.equal(sent.length, 0);
  assert.equal(
    (await requests.answer(viewer("carla"), "r1", { threadId: "t-r1", requestId: "q1" }, approve)).status,
    200,
  );
  assert.deepEqual(sent, [{ threadId: "t-r1", requestId: "q1", input: approve }]);
  const again = kit({ turns: [turnBy("t1", author("ana", "member"))] });
  assert.equal(
    (await again.requests.answer(viewer("olga"), "r1", { threadId: "t-r1", requestId: "q1" }, { decision: "decline" }))
      .status,
    200,
  );
  const third = kit({ turns: [turnBy("t1", author("ana", "member"))] });
  assert.equal(
    (await third.requests.answer(SERVER_OWNER, "r1", { threadId: "t-r1", requestId: "q1" }, approve)).status,
    200,
  );
});

test("a person who can't see the room, or a request of another organization's bot, finds nothing", async () => {
  const closed = kit({ turns: [turnBy("t1", author("ana", "member"))] });
  assert.equal(
    (await closed.requests.answer(viewer("stranger"), "r1", { threadId: "t-r1", requestId: "q1" }, approve)).status,
    404,
  );
  assert.equal(await closed.requests.list(viewer("stranger"), "r1"), null);
  const crossed = kit({ turns: [turnBy("t1", author("ana", "member"))], botOrg: () => "orgB" });
  assert.equal(
    (await crossed.requests.answer(viewer("carla"), "r1", { threadId: "t-r1", requestId: "q1" }, approve)).status,
    409,
  ); // not waiting for anyone here
  assert.equal(crossed.sent.length, 0);
  assert.deepEqual(await crossed.requests.list(viewer("carla"), "r1"), []);
});

test("the first answer wins and is recorded; the second is told who gave it, and when", async () => {
  const { requests, sent } = kit({ turns: [turnBy("t1", author("ana", "member"))] });
  const [one, two] = await Promise.all([
    requests.answer(viewer("carla"), "r1", { threadId: "t-r1", requestId: "q1" }, approve),
    requests.answer(viewer("dan"), "r1", { threadId: "t-r1", requestId: "q1" }, { decision: "decline" }),
  ]);
  const won = [one, two].filter((outcome) => outcome.status === 200);
  const lost = [one, two].filter((outcome) => outcome.status === 409);
  assert.equal(won.length, 1);
  assert.equal(lost.length, 1);
  assert.equal(sent.length, 1, "T3 heard one answer");
  const winner = (won[0]!.body as { answered: { by: { personId: string }; at: string } }).answered;
  const told = lost[0]!.body as { code: string; answered: { by: { personId: string; name: string }; at: string } };
  assert.equal(told.code, "already-answered");
  assert.equal(told.answered.by.personId, winner.by.personId);
  assert.equal(told.answered.at, "2026-01-01T10:10:00.000Z");
  assert.match(told.answered.by.name, /^(CARLA|DAN)$/);
  // The room lists it answered, for whoever opens it next, while T3 may no longer hold it.
  const list = (await requests.list(viewer("olga"), "r1"))!;
  assert.equal(list[0]!.state, "answered");
  assert.equal(list[0]!.answered?.by.personId, winner.by.personId);
  assert.equal(list[0]!.mayAnswer, false);
});

test("a request T3 refused is given back: somebody may try again", async () => {
  let fail = true;
  const { requests, sent } = kit({
    turns: [turnBy("t1", author("ana", "member"))],
    respond: async () => {
      if (fail) throw new Error("T3 away");
    },
  });
  assert.equal(
    (await requests.answer(viewer("carla"), "r1", { threadId: "t-r1", requestId: "q1" }, approve)).status,
    502,
  );
  fail = false;
  assert.equal(
    (await requests.answer(viewer("dan"), "r1", { threadId: "t-r1", requestId: "q1" }, approve)).status,
    200,
  );
  assert.equal(sent.length, 1);
});

test("a question: members and above answer, a visitor never, and the first answer wins", async () => {
  const waiting = [{ threadId: "t-r1", requestId: "ask1", what: "user_input", at: null }];
  const { requests, sent } = kit({ turns: [turnBy("t1", author("ana", "member"))], waiting });
  const answer: AnswerInput = { answers: { colour: "blue" } };
  assert.equal(
    (await requests.answer(viewer("vic"), "r1", { threadId: "t-r1", requestId: "ask1" }, answer)).status,
    403,
  );
  assert.equal(
    (await requests.answer(viewer("ana"), "r1", { threadId: "t-r1", requestId: "ask1" }, answer)).status,
    200,
  );
  const late = await requests.answer(viewer("dan"), "r1", { threadId: "t-r1", requestId: "ask1" }, answer);
  assert.equal(late.status, 409);
  assert.equal((late.body as { answered: { by: { personId: string } } }).answered.by.personId, "ana");
  assert.deepEqual(
    sent.map((one) => one.input),
    [answer],
  );
  // The wrong kind of answer for the request is refused, never sent.
  const approval = kit({ turns: [turnBy("t1", author("ana", "member"))] });
  assert.equal(
    (await approval.requests.answer(viewer("carla"), "r1", { threadId: "t-r1", requestId: "q1" }, answer)).status,
    400,
  );
  const question = kit({ turns: [turnBy("t1", author("ana", "member"))], waiting });
  assert.equal(
    (await question.requests.answer(viewer("carla"), "r1", { threadId: "t-r1", requestId: "ask1" }, approve)).status,
    400,
  );
  assert.equal(approval.sent.length + question.sent.length, 0);
});

const audience = (who: MessageAuthor | null) =>
  kit({ turns: who ? [turnBy("t1", who)] : [] }).requests.audienceOf("approval", who, "orgA", "r1");

test("who an approval falls to: whoever asked if they may approve, else the admins, and the server owner always", async () => {
  assert.deepEqual([...audience(author("ana", "member")).people].toSorted(), ["carla", "dan", "olga"]); // a member can't: the admins
  assert.deepEqual([...audience(author("carla", "admin")).people], ["carla"]); // an admin may: theirs alone
  assert.deepEqual([...audience(author("vic", "visitor")).people].toSorted(), ["carla", "dan", "olga"]);
  assert.equal(audience(author("bruno", null, true)).people.size, 0); // the server owner's own turn: theirs
  assert.deepEqual([...audience(null).people].toSorted(), ["carla", "dan", "olga"]); // nobody known: the admins
  for (const who of [author("ana", "member"), author("carla", "admin"), null]) assert.equal(audience(who).owner, true);
});

test("Needs you is each person's own: an approval of Ana's goes to the admins, not to Ana or a visitor", async () => {
  const { requests } = kit({ turns: [turnBy("t1", author("ana", "member"))] });
  assert.deepEqual((await requests.home(viewer("ana"))).needs, []);
  assert.deepEqual((await requests.home(viewer("vic"))).needs, []);
  for (const admin of ["carla", "dan"]) {
    const { needs } = await requests.home(viewer(admin));
    assert.equal(needs.length, 1);
    assert.equal(needs[0]!.kind, "approval");
    assert.equal(needs[0]!.mayAnswer, true);
    assert.equal(needs[0]!.askedBy?.personId, "ana");
  }
  assert.equal((await requests.home(SERVER_OWNER)).needs.length, 1); // the server owner keeps hearing everything
});

test("a question is its asker's, and a failure in a room is its author's alone, until they dismiss it", async () => {
  const waiting = [{ threadId: "t-r1", requestId: "ask1", what: "user_input", at: null }];
  const dismissed: Record<string, Record<string, string>> = {};
  const room = roomOf([turnBy("t1", author("ana", "member"), { status: "failed", at: "2026-01-01T09:00:00.000Z" })]);
  const requests = createRoomRequests({
    rooms: async () => [room],
    waiting: async () => waiting,
    roomOrg: () => "orgA",
    botOrg: () => "orgA",
    botName: () => "Alpha",
    directory: {
      roleOf: (personId) => ROLES[personId] ?? null,
      mayOpen: (personId) => ROLES[personId] !== undefined,
      admins: () => ["carla"],
    },
    respond: async () => {},
    answers: createAnswerStore({ now: () => Date.parse("2026-01-01T10:10:00.000Z") }),
    dismissed: async (personId) => dismissed[personId] ?? {},
    now: () => Date.parse("2026-01-01T10:10:00.000Z"),
  });
  const ana = await requests.home(viewer("ana"));
  assert.deepEqual(ana.needs.map((need) => need.kind).toSorted(), ["failed", "question"]);
  const carla = await requests.home(viewer("carla"));
  assert.deepEqual(carla.needs, []); // not her question, not her failure
  dismissed.ana = { "failed:r1:t1": "2026-01-01T09:00:00.000Z" };
  assert.deepEqual(
    (await requests.home(viewer("ana"))).needs.map((need) => need.kind),
    ["question"],
  );
});

test("unread is the person's: other people's messages and the replies to their own, since they last looked", () => {
  const room = roomOf([
    turnBy("t1", author("ana", "member"), { at: "2026-01-01T08:00:00.000Z" }), // ana's, replied at 10:01
    turnBy("t2", author("dan", "admin"), { at: "2026-01-01T09:00:00.000Z", runs: [] }), // dan's, to ana: news
    turnBy("t3", null, { at: "2026-01-01T09:30:00.000Z", fromKey: "bridge", runs: [] }), // a program's: not news
  ]);
  const fresh = news(room, "ana", null);
  assert.equal(fresh.unread, true);
  assert.equal(fresh.count, 2); // the reply to her message, and dan's
  assert.equal(news(room, "ana", "2026-01-01T10:02:00.000Z").unread, false);
  assert.equal(news(room, "ana", "2026-01-01T09:30:00.000Z").count, 1); // only the reply after it
  assert.equal(news(room, "dan", null).count, 1); // ana's message; the reply to hers isn't dan's
});

// ---------- the routes ----------

type Res = { status: number; body: any };
function routesFor(who: Viewer | null, setup: ReturnType<typeof kit>) {
  const seen = createPersonSeen();
  const routes = createRequestRoutes({
    requests: setup.requests,
    seen,
    viewerOf: async () => who,
    send: ((res: Res, status: number, body: unknown) => Object.assign(res, { status, body })) as never,
    readBody: (async (req: { body?: unknown }) => req.body) as never,
    requireJson: () => {},
    checkOrigin: () => true,
  });
  const call = async (method: string, path: string, body?: unknown) => {
    const res: Res = { status: 0, body: null };
    const handled = await routes.handle(
      { method, body } as unknown as IncomingMessage,
      res as never,
      new URL(`http://x${path}`),
    );
    return { handled, ...res };
  };
  return { call, seen };
}

test("approve and deny take no decision from the body: nothing but accept or decline ever reaches T3", async () => {
  const setup = kit({ turns: [turnBy("t1", author("ana", "member"))] });
  const { call } = routesFor(viewer("carla"), setup);
  const denied = await call("POST", "/api/rooms/r1/requests/q1/deny", {
    threadId: "t-r1",
    decision: "acceptAlways",
    scope: "always",
  });
  assert.equal(denied.status, 200);
  assert.deepEqual(setup.sent[0]!.input, { decision: "decline" });
  const second = kit({ turns: [turnBy("t1", author("ana", "member"))] });
  const forged = await routesFor(viewer("carla"), second).call("POST", "/api/rooms/r1/requests/q1/approve", {
    threadId: "t-r1",
    decision: "acceptAlways",
  });
  assert.equal(forged.status, 200);
  assert.deepEqual(second.sent[0]!.input, { decision: "accept" }); // never the body's word
});

test("every approve and deny route refuses a member and a visitor, whatever they send", async () => {
  for (const who of ["ana", "vic"]) {
    const setup = kit({ turns: [turnBy("t1", author("ana", "member"))] });
    const { call } = routesFor(viewer(who), setup);
    for (const action of ["approve", "deny"]) {
      const out = await call("POST", `/api/rooms/r1/requests/q1/${action}`, { threadId: "t-r1" });
      assert.equal(out.status, 403, `${who} ${action}`);
    }
    // an approval takes no question's answer, and these two may not answer it anyway
    assert.ok(
      [400, 403].includes(
        (await call("POST", "/api/rooms/r1/requests/q1/answer", { threadId: "t-r1", answers: { a: "b" } })).status,
      ),
    );
    assert.equal(setup.sent.length, 0);
  }
});

test("the list says what you may do and why not; a question's answers are checked", async () => {
  const setup = kit({ turns: [turnBy("t1", author("ana", "member"))] });
  const member = await routesFor(viewer("ana"), setup).call("GET", "/api/rooms/r1/requests");
  assert.equal(member.body.requests[0].mayAnswer, false);
  assert.equal(member.body.requests[0].why, "admins-approve");
  assert.equal(member.body.requests[0].forYou, false);
  const admin = await routesFor(viewer("carla"), setup).call("GET", "/api/rooms/r1/requests");
  assert.equal(admin.body.requests[0].mayAnswer, true);
  assert.equal(admin.body.requests[0].forYou, true);
  assert.equal(admin.body.requests[0].askedBy.personId, "ana");
  const waiting = [{ threadId: "t-r1", requestId: "ask1", what: "user_input", at: null }];
  const ask = kit({ turns: [turnBy("t1", author("ana", "member"))], waiting });
  const { call } = routesFor(viewer("ana"), ask);
  assert.equal(
    (await call("POST", "/api/rooms/r1/requests/ask1/answer", { threadId: "t-r1", answers: { a: { nested: 1 } } }))
      .status,
    400,
  );
  assert.equal((await call("POST", "/api/rooms/r1/requests/ask1/answer", { threadId: "t-r1" })).status, 400);
  assert.equal(
    (await call("POST", "/api/rooms/r1/requests/ask1/answer", { threadId: "t-r1", answers: { a: "yes" } })).status,
    200,
  );
  assert.deepEqual(ask.sent[0]!.input, { answers: { a: "yes" } });
});

test("nobody asking gets nothing, and Home marks a room seen only for a room they may open", async () => {
  const setup = kit({ turns: [turnBy("t1", author("ana", "member"))] });
  assert.equal((await routesFor(null, setup).call("GET", "/api/home")).status, 404);
  const { call, seen } = routesFor(viewer("ana"), setup);
  assert.equal((await call("POST", "/api/home/seen", { roomId: "nowhere" })).status, 404);
  assert.equal((await call("POST", "/api/home/seen", { roomId: "r1" })).status, 200);
  assert.ok(Object.keys(await seen.get("ana")).includes("r1"));
  assert.equal(
    (await routesFor(viewer("stranger"), setup).call("POST", "/api/home/seen", { roomId: "r1" })).status,
    404,
  );
  assert.equal((await call("GET", "/api/elsewhere")).handled, false);
});

test("a room is marked unread for the person who asks, from its last news, and for nobody else", async () => {
  const turns = [turnBy("t1", author("ana", "member")), turnBy("t2", author("carla", "admin"))].map((turn, index) => ({
    ...turn,
    at: `2026-01-01T10:0${index + 1}:00.000Z`,
    runs: [],
  }));
  const setup = kit({ turns } as Parameters<typeof kit>[0]);
  const ana = routesFor(viewer("ana"), setup);
  await ana.call("POST", "/api/home/seen", { roomId: "r1" });
  const answer = await ana.call("POST", "/api/home/seen", { roomId: "r1", unread: true });
  assert.equal(answer.status, 200);
  const seenAt = (await ana.seen.get("ana")).r1!;
  assert.equal(seenAt, "2026-01-01T10:01:59.999Z", "just before what Carla wrote");
  assert.deepEqual([news(setup.room, "ana", seenAt).unread, news(setup.room, "ana", seenAt).count], [true, 1]);
  assert.deepEqual(await ana.seen.get("carla"), {});
  // Only her own message: nothing to read again. And a room she may not open isn't there.
  setup.room.turns.splice(1);
  assert.equal((await ana.call("POST", "/api/home/seen", { roomId: "r1", unread: true })).status, 409);
  const stranger = routesFor(viewer("stranger"), setup);
  assert.equal((await stranger.call("POST", "/api/home/seen", { roomId: "r1", unread: true })).status, 404);
});

test("a request is named by its thread and its id: the same id in another bot's thread is another request", async () => {
  const waiting: Waiting[] = [
    { threadId: "t-r1", requestId: "1", what: "command", at: "2026-01-01T10:05:00.000Z" },
    { threadId: "t-beta", requestId: "1", what: "command", at: "2026-01-01T10:06:00.000Z" },
  ];
  const setup = kit({ turns: [turnBy("t1", author("ana", "member"))], waiting });
  (setup.room.members as unknown as { slug: string; threadId: string }[]).push({ slug: "beta", threadId: "t-beta" });
  const { call } = routesFor(viewer("carla"), setup);
  assert.equal((await call("POST", "/api/rooms/r1/requests/1/deny", {})).status, 400, "no thread: no guess");
  assert.equal((await call("POST", "/api/rooms/r1/requests/1/deny", { threadId: "t-beta" })).status, 200);
  assert.deepEqual(
    setup.sent.map((one) => [one.threadId, one.requestId]),
    [["t-beta", "1"]],
    "beta's request, not the first one with that id",
  );
  // alpha's "1" is still waiting and still answerable.
  assert.equal((await call("POST", "/api/rooms/r1/requests/1/approve", { threadId: "t-r1" })).status, 200);
  assert.deepEqual(setup.sent.at(-1), { threadId: "t-r1", requestId: "1", input: { decision: "accept" } });
});

test("an id T3 uses again is a new request: the earlier answer neither shows on it nor blocks it", async () => {
  const waiting: Waiting[] = [{ threadId: "t-r1", requestId: "q1", what: "command", at: "2026-01-01T10:05:00.000Z" }];
  const setup = kit({ turns: [turnBy("t1", author("ana", "member"))], waiting });
  const ref = { threadId: "t-r1", requestId: "q1" };
  assert.equal((await setup.requests.answer(viewer("carla"), "r1", ref, approve)).status, 200);
  // T3 asks again later with the same id (the answer was recorded at 10:10).
  waiting.splice(0, 1, { threadId: "t-r1", requestId: "q1", what: "command", at: "2026-01-01T10:12:00.000Z" });
  const listed = (await setup.requests.list(viewer("dan"), "r1"))!;
  assert.deepEqual([listed[0]!.state, listed[0]!.mayAnswer, listed[0]!.answered], ["waiting", true, null]);
  assert.equal((await setup.requests.answer(viewer("dan"), "r1", ref, { decision: "decline" })).status, 200);
  assert.deepEqual(setup.sent.at(-1)!.input, { decision: "decline" });
  assert.equal(setup.sent.length, 2);
});

const ASKED: RoomQuestionView[] = [
  {
    id: "when",
    question: "When should I switch the domain?",
    options: [{ label: "As soon as the test passes", value: "now" }, { label: "Tonight" }],
    multiSelect: false,
    allowCustomAnswer: false,
  },
  {
    id: "copy",
    question: "What should I copy?",
    options: [
      { label: "Files", value: "files" },
      { label: "Database", value: "db" },
    ],
    multiSelect: true,
    allowCustomAnswer: true,
  },
];
const QUESTION = { threadId: "t-r1", requestId: "q1", what: "user_input", at: "2026-01-01T10:05:00.000Z" };

test("a waiting question carries its text and the ids to answer by; an approval, and a question T3 won't read, carry none", async () => {
  const read: string[] = [];
  const asked = kit({
    turns: [turnBy("t1", author("ana", "member"))],
    waiting: [QUESTION, { threadId: "t-r1", requestId: "c1", what: "command", at: null }],
    questions: async (threadId, requestId) => (read.push(`${threadId}:${requestId}`), askedAs(ASKED)),
  });
  const list = (await asked.requests.list(viewer("ana"), "r1"))!;
  const question = list.find((one) => one.kind === "question")!;
  assert.deepEqual(question.questions, ASKED);
  assert.equal(list.find((one) => one.kind === "approval")!.questions, undefined);
  assert.deepEqual(read, ["t-r1:q1"], "T3 is asked only for a question");
  // A visitor is told the question exists only as the gateway tells them: it carries the words too (they read the room).
  const blind = kit({
    turns: [turnBy("t1", author("ana", "member"))],
    waiting: [QUESTION],
    questions: async () => null,
  });
  assert.equal((await blind.requests.list(viewer("ana"), "r1"))![0]!.questions, undefined);
  // Answered: the words go, the receipt stays.
  await asked.requests.answer(viewer("ana"), "r1", { threadId: "t-r1", requestId: "q1" }, { dismiss: true });
  assert.equal((await asked.requests.list(viewer("ana"), "r1"))![0]!.questions, undefined);
});

/** The questions as the gateway reads them: what T3 offered is sent as it is. */
const askedAs = (
  view: typeof ASKED,
  sends = view.map((question) => question.options.map((option) => option.value ?? option.label)),
) => ({
  view,
  sends,
});
const answerWith = async (who: Viewer, input: AnswerInput, questions: ReturnType<typeof askedAs> = askedAs(ASKED)) => {
  const one = kit({
    turns: [turnBy("t1", author("ana", "member"))],
    waiting: [QUESTION],
    questions: async () => questions,
  });
  const outcome = await one.requests.answer(who, "r1", { threadId: "t-r1", requestId: "q1" }, input);
  return { outcome, sent: one.sent.map((entry) => entry.input) };
};

test("a person's answer is only what the question asks; the server owner's goes as it always did", async () => {
  const good = { when: "now", copy: ["files", "any words of mine"] };
  const done = await answerWith(viewer("ana"), { answers: good });
  assert.equal(done.outcome.status, 200);
  assert.deepEqual(done.sent, [{ answers: good }]);
  assert.equal(
    (await answerWith(viewer("ana"), { answers: { when: "Tonight", copy: "db" } })).outcome.status,
    200,
    "an option's label when it has no value; a single choice for a list question",
  );
  for (const bad of [
    { when: "never" }, // not an option, and typing isn't allowed
    { when: "now" }, // every question is answered
    { when: "now", copy: ["files"], extra: "x" }, // an id the question doesn't have
    { when: ["now"], copy: ["files"] }, // a list for a single choice
    { when: "now", copy: [] },
    { when: "now", copy: ["a\u0000b"] },
    { when: "now", copy: "x".repeat(4001) },
  ] as const) {
    const refused = await answerWith(viewer("ana"), { answers: bad as never });
    assert.deepEqual(
      [refused.outcome.status, (refused.outcome.body as { code: string }).code, refused.sent],
      [400, "bad-answer", []],
      JSON.stringify(bad),
    );
  }
  // A question that can't be read is dismissed, never answered, by a person; the server owner's answer is not held to it.
  assert.equal((await answerWith(viewer("ana"), { answers: good }, askedAs([]))).outcome.status, 400);
  assert.equal((await answerWith(viewer("ana"), { dismiss: true }, askedAs([]))).outcome.status, 200);
  const owner = await answerWith(SERVER_OWNER, { answers: { anything: "at all" } });
  assert.deepEqual([owner.outcome.status, owner.sent], [200, [{ answers: { anything: "at all" } }]]);
});

test("a person's choice reaches T3 as T3's own value, not the cut and masked words the page showed", async () => {
  const sends = ASKED.map((question) => question.options.map((option) => `RAW:${option.value ?? option.label}`));
  const done = await answerWith(
    viewer("ana"),
    { answers: { when: "now", copy: ["db", "typed by me"] } },
    askedAs(ASKED, sends),
  );
  assert.equal(done.outcome.status, 200);
  assert.deepEqual(done.sent, [{ answers: { when: "RAW:now", copy: ["RAW:db", "typed by me"] } }]);
});
