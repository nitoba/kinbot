// Seeds the `people` fixture (organizations stage 2, section 45 of the design): an install with its owner's account, an organization
// ("Empresa") with three rooms, and one person of each role who came by an invite: Ana (Member of two rooms), Júlia (Visitor of one)
// and Maria (Admin). One more invite is left unused, so its page can be opened. Everything goes through the gateway's own routes, the
// way the app and the people would do it; nothing is written to the stores. The rooms are made first, while the install is
// still open (no account), the way the other scenarios make theirs.
import { browser } from "../server/account-testkit.mts";

type Json = Record<string, any>;
export type SeedFixture = {
  url: string;
  request(route: string, method?: string, body?: unknown): Promise<{ status: number; body: any }>;
};

export const PEOPLE = {
  owner: { name: "Bruno", email: "bruno@empresa.test", password: "bruno-fixture-pass", color: "green" },
  member: { name: "Ana Beatriz", email: "ana@empresa.test", password: "ana-fixture-pass" },
  visitor: { name: "Júlia Ramos", email: "julia@empresa.test", password: "julia-fixture-pass" },
  admin: { name: "Maria Fernanda", email: "maria@empresa.test", password: "maria-fixture-pass" },
} as const;

const DAY = 24 * 3600_000;

export async function seedPeople(fixture: SeedFixture, log: (line: string) => void = () => {}) {
  const ok = (label: string, answer: { status: number; body: any }) => {
    if (answer.status >= 300)
      throw new Error(`Seeding ${label} failed (${answer.status}): ${JSON.stringify(answer.body)}`);
    return answer.body as Json;
  };
  // Rooms, while the install is open.
  const room = async (name: string, members: string[], description = "") =>
    (ok(`the room ${name}`, await fixture.request("/api/rooms", "POST", { name, description, members })).room as Json)
      .id as string;
  const financeiro = await room("Financeiro", ["alpha", "beta"], "Contas a pagar, notas e relatórios");
  const fechamento = await room("Fechamento mensal", ["alpha", "gamma"]);
  const relatorios = await room("Relatórios", ["beta", "gamma"]);

  // The owner's account, which signs this browser in.
  const owner = browser(fixture.url);
  ok("the owner's account", await owner.post("/api/account", PEOPLE.owner));
  const org = (ok("the organizations", await owner.get("/api/organizations")).organizations as Json[])[0]!.id as string;
  ok("the organization's name", await owner.patch(`/api/organizations/${org}`, { name: "Empresa", color: "teal" }));

  const invite = async (role: string, rooms: string[], uses = 1) =>
    ok(
      `the ${role} invite`,
      await owner.post(`/api/organizations/${org}/invites`, { role, rooms, validityMs: 7 * DAY, uses }),
    ).link as string;
  const join = async (link: string, who: { name: string; email: string; password: string }) => {
    const secret = link.split("#invite=")[1]!;
    const page = browser(fixture.url);
    ok(`${who.name} joining`, await page.post("/api/invites/accept", { secret, ...who, password2: who.password }));
    return page;
  };
  const ana = await join(await invite("member", [financeiro, fechamento]), PEOPLE.member);
  await join(await invite("visitor", [relatorios]), PEOPLE.visitor);
  await join(await invite("admin", []), PEOPLE.admin);

  // Something said in the rooms, by the owner and by a member.
  const say = async (page: ReturnType<typeof browser>, id: string, text: string) =>
    ok("a message", await page.post(`/api/rooms/${id}/messages`, { text, mentions: [] }));
  await say(owner, financeiro, "@Alpha paga hoje o boleto da AWS, e @Beta emite a nota da Acme.");
  await say(ana, financeiro, "Quando fechar, me avisem aqui.");
  await say(owner, relatorios, "Relatório de novembro pronto para leitura.");

  // One link nobody used: the page of an invite, for the one looking.
  const open = await invite("member", [financeiro, fechamento], 3);
  const seeded = { org, rooms: { financeiro, fechamento, relatorios }, inviteLink: open, ownerPage: owner };
  log(
    [
      "Scenario: people. The install's owner, Bruno, has the organization Empresa with three rooms (Financeiro, Fechamento mensal, Relatórios).",
      `  Owner   ${PEOPLE.owner.email} / ${PEOPLE.owner.password}   (the server's owner: the whole app)`,
      `  Member  ${PEOPLE.member.email} / ${PEOPLE.member.password}   (Ana: Financeiro and Fechamento mensal)`,
      `  Visitor ${PEOPLE.visitor.email} / ${PEOPLE.visitor.password}   (Júlia: reads Relatórios)`,
      `  Admin   ${PEOPLE.admin.email} / ${PEOPLE.admin.password}   (Maria: every room; Settings › People)`,
      `  An invite nobody used (Member, two rooms, three uses): ${open}`,
      "  Sign in at the Local URL; to try the invite page open its link in a browser that is signed out (a private window).",
    ].join("\n"),
  );
  return seeded;
}
