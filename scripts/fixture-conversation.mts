// fork: the `conversation` fixture, "01 · Conversation" and "02 · Phone" of the visual audit. Alpha has the chats the
// frames show: "Production server" (a finished run with its step timeline, a subagent working and an approval waiting),
// "Compare VPS providers" (working now, with a message waiting in line), an unread chat, an empty one, an archived one,
// and two that fail to open on purpose: "Slow chat" answers after 12 s (the skeleton) and "Broken chat" never does
// (Couldn't load this chat, with Retry). Offline is the browser's own: DevTools › Network › Offline, or stop the fixture.
// Answering the approval resolves it, like the needs-you scenario.
import type { FixtureInteractions, FixtureItem, FixtureModel, FixtureRequest, FixtureRun, FixtureThread } from './fixture-scenarios.mts';

export const SLOW_CHAT = 'thread-conv-slow';
export const BROKEN_CHAT = 'thread-conv-broken';
/** How long "Slow chat" takes to answer. Long enough to see the skeleton and its "Still loading" line. */
export const SLOW_MS = 12_000;

/** A user message T3 holds outside the turn items: one queued behind a run. */
export type FixtureMessage = { id: string; threadId: string; role: 'user'; text: string; attachments: unknown[]; createdBy: string; creationSource: string; runId: string };

export function seedConversation({ threads, items, runs, model }: {
  threads: FixtureThread[]; items: Map<string, FixtureItem[]>; runs: Map<string, FixtureRun[]>; model: FixtureModel;
}) {
  const ago = (seconds: number) => new Date(Date.now() - seconds * 1000).toISOString();
  const alpha = threads.find((thread) => thread.id === 'thread-alpha')!;
  const modelWithEffort = { ...model, options: [{ id: 'effort', value: 'medium' }] } as FixtureModel;
  const chat = (id: string, title: string, seconds: number, extra: Partial<FixtureThread> = {}) => {
    const thread: FixtureThread = {
      ...alpha, id, title, tags: ['kinbot:chat'], pendingRuntimeRequest: null, pinnedAt: null, archivedAt: null, status: 'idle', activeRunId: null,
      latestRunId: null, modelSelection: modelWithEffort, latestVisibleMessage: null, lastVisitedAt: ago(seconds - 60), createdAt: ago(seconds + 600),
      updatedAt: ago(seconds), latestUserMessageAt: ago(seconds + 30), latestRunCompletedAt: ago(seconds),
      lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: id }, ...extra,
    };
    threads.push(thread);
    items.set(id, []);
    runs.set(id, []);
    return thread;
  };
  const add = (threadId: string, ordinal: number, type: string, extra: Partial<FixtureItem> & { [key: string]: unknown }) => {
    const at = (extra.startedAt as string | undefined) ?? ago(60);
    items.get(threadId)!.push({
      id: `${threadId}-${ordinal}`, threadId, ordinal, type, runId: null, status: 'completed', title: null, startedAt: at, completedAt: at,
      updatedAt: at, parentItemId: null, ...extra,
    } as FixtureItem);
  };
  const run = (threadId: string, id: string, ordinal: number, status: string, startedSecondsAgo: number, endedSecondsAgo: number | null, extra: object = {}) => {
    const entry = { id, threadId, ordinal, status, requestedAt: ago(startedSecondsAgo), startedAt: ago(startedSecondsAgo),
      completedAt: endedSecondsAgo === null ? null : ago(endedSecondsAgo), modelSelection: modelWithEffort, ...extra } as FixtureRun;
    runs.get(threadId)!.push(entry);
    return entry;
  };
  const step = (threadId: string, ordinal: number, runId: string, type: string, startedSecondsAgo: number, tookSeconds: number | null, extra: object) =>
    add(threadId, ordinal, type, { runId, startedAt: ago(startedSecondsAgo), completedAt: tookSeconds === null ? null : ago(startedSecondsAgo - tookSeconds),
      status: tookSeconds === null ? 'running' : 'completed', ...extra });

  // Production server: a run that worked for 1 min 3 s, its answer, a subagent still measuring, and an approval waiting.
  const prod = chat('thread-conv-prod', 'Production server', 20);
  add(prod.id, 1, 'user_message', { runId: 'conv-prod-1', messageId: 'conv-prod-m1', createdBy: 'user', creationSource: 'web', attachments: [], startedAt: ago(200),
    text: "Yesterday's deploy made the server slow. Can you find what changed and whether we can roll it back without downtime?" });
  step(prod.id, 2, 'conv-prod-1', 'command_execution', 190, 4, { title: "Compared yesterday's 3 commits", input: 'git log -3' });
  step(prod.id, 3, 'conv-prod-1', 'command_execution', 180, 18, { title: 'Read the nginx logs', input: 'tail /var/log/nginx/error.log' });
  step(prod.id, 4, 'conv-prod-1', 'subagent', 150, 41, { title: 'Measured p95 per route', childThreadId: 'thread-conv-probe', subagentId: 'conv-probe', progress: '6 of ~10 routes', status: 'running', completedAt: null });
  add(prod.id, 5, 'assistant_message', { runId: 'conv-prod-1', messageId: 'conv-prod-a1', startedAt: ago(137),
    text: 'Found it. Commit a3f9c21 dropped the Postgres pool from 20 to 5 connections. With morning traffic, requests wait in line and p95 went from 180 ms to 2.4 s.' });
  run(prod.id, 'conv-prod-1', 1, 'completed', 200, 137, { userMessageId: 'conv-prod-m1' });
  run(prod.id, 'conv-prod-2', 2, 'waiting', 40, null);
  const probe = chat('thread-conv-probe', 'atlas/p95-probe', 140, { status: 'running', activeRunId: 'conv-probe-1', tags: [],
    lineage: { parentThreadId: prod.id, relationshipToParent: 'subagent', rootThreadId: prod.id } });
  run(probe.id, 'conv-probe-1', 1, 'running', 140, null);
  const request: FixtureRequest = { id: 'conv-request', kind: 'command', status: 'pending', responseCapability: { type: 'live' }, createdAt: ago(40), resolvedAt: null };
  add(prod.id, 6, 'approval_request', { runId: 'conv-prod-2', status: 'waiting', startedAt: ago(40), completedAt: null, requestId: request.id, requestKind: 'command',
    title: 'Run a command on prod', expiresAt: ago(-28 * 60) /* fork: the board's "expires in 28 min" */, reason: 'Reverts only the pool line. The app reloads without a restart.', prompt: 'git revert a3f9c21 --no-edit && deploy --hot prod',
    options: [{ decision: 'accept', label: 'Allow once' }, { decision: 'decline', label: 'Deny' }] });
  Object.assign(prod, { status: 'waiting', activeRunId: 'conv-prod-2', latestRunId: 'conv-prod-2', latestRunStartedAt: ago(40), latestRunCompletedAt: null, updatedAt: ago(20),
    pendingRuntimeRequest: { id: request.id, kind: 'command', blocking: true }, latestVisibleMessage: { id: 'conv-prod-a1', role: 'assistant', text: 'Found it.', updatedAt: ago(137) } });

  // Compare VPS providers: working for 38 s, with a message waiting in line behind the run.
  const vps = chat('thread-conv-vps', 'Compare VPS providers', 5, { status: 'running', activeRunId: 'conv-vps-1', latestRunId: 'conv-vps-1' });
  add(vps.id, 1, 'user_message', { runId: 'conv-vps-1', messageId: 'conv-vps-m1', createdBy: 'user', creationSource: 'web', attachments: [], startedAt: ago(45), text: 'Compare Hetzner, OVH and DigitalOcean for a small Postgres box.' });
  step(vps.id, 2, 'conv-vps-1', 'web_search', 36, 6, { query: 'hetzner cx32 price' });
  step(vps.id, 3, 'conv-vps-1', 'web_search', 28, 9, { query: 'ovh vps comparison' });
  step(vps.id, 4, 'conv-vps-1', 'web_search', 15, null, { query: 'digitalocean droplet postgres' });
  run(vps.id, 'conv-vps-1', 1, 'running', 38, null, { userMessageId: 'conv-vps-m1' });
  // A message sent while the run works waits as T3 keeps it: a message and a queued run, with no turn item yet.
  const messages = new Map<string, FixtureMessage[]>([[vps.id, [{ id: 'conv-vps-m2', threadId: vps.id, role: 'user', text: 'Also check if the backup job ran.',
    attachments: [], createdBy: 'user', creationSource: 'web', runId: 'conv-vps-2' }]]]);
  run(vps.id, 'conv-vps-2', 2, 'queued', 8, null, { userMessageId: 'conv-vps-m2', queuePosition: 1 });
  Object.assign(vps, { latestRunStartedAt: ago(38), latestRunCompletedAt: null });

  // The rest of the list: an unread chat, this week's and older chats, an archived one, an empty one and the two that fail.
  const monitor = chat('thread-conv-monitor', 'Choose a monitor', 600, { lastVisitedAt: ago(7200), latestVisibleMessage: { id: 'conv-monitor-m', role: 'assistant', text: 'Picked 3 monitors under $400.', updatedAt: ago(600) } });
  add(monitor.id, 1, 'user_message', { runId: 'conv-monitor-1', messageId: 'conv-monitor-m0', createdBy: 'user', creationSource: 'web', attachments: [], startedAt: ago(700), text: 'Pick me a monitor under $400.' });
  add(monitor.id, 2, 'assistant_message', { runId: 'conv-monitor-1', messageId: 'conv-monitor-m', startedAt: ago(600), text: 'Picked 3 monitors under $400.' });
  run(monitor.id, 'conv-monitor-1', 1, 'completed', 700, 600, { userMessageId: 'conv-monitor-m0' });
  for (const [id, title, days, text] of [['kitchen', 'Kitchen renovation', 3, 'Split into 4 phases, $18.4k total'], ['trip', 'Trip to Floripa', 4, '4-day plan saved'], ['gifts', 'Gift ideas for Ana', 5, '5 ideas, 2 ship before Friday']] as const)
    chat(`thread-conv-${id}`, title, days * 86400, { latestVisibleMessage: { id: `conv-${id}-m`, role: 'assistant', text, updatedAt: ago(days * 86400) } });
  const old = chat('thread-conv-old', 'Plan 4 days in Florianópolis', 40 * 86400, { archivedAt: ago(38 * 86400), latestVisibleMessage: { id: 'conv-old-m', role: 'assistant', text: 'Here is the plan, saved to your Library.', updatedAt: ago(40 * 86400) } });
  add(old.id, 1, 'user_message', { runId: 'conv-old-1', messageId: 'conv-old-m0', createdBy: 'user', creationSource: 'web', attachments: [], startedAt: ago(40 * 86400 + 60), text: 'Plan 4 days in Florianópolis for Ana and me, mid-March. Beaches, good food, one rainy-day plan.' });
  add(old.id, 2, 'assistant_message', { runId: 'conv-old-1', messageId: 'conv-old-m', startedAt: ago(40 * 86400), text: 'Here is the plan, saved to your Library as floripa-march.md.' });
  run(old.id, 'conv-old-1', 1, 'completed', 40 * 86400 + 60, 40 * 86400, { userMessageId: 'conv-old-m0' });
  chat('thread-conv-empty', 'New chat', 30);
  chat(SLOW_CHAT, 'Slow chat', 3600, { latestVisibleMessage: { id: 'conv-slow-m', role: 'assistant', text: 'This one takes a while to open.', updatedAt: ago(3600) } });
  chat(BROKEN_CHAT, 'Broken chat', 7200, { latestVisibleMessage: { id: 'conv-broken-m', role: 'assistant', text: 'T3 never answers for this one.', updatedAt: ago(7200) } });

  // "Many chats" (the phone sheet's frame OBl5e): a second chat that waits on you, so "Needs you" is a group of two, and enough
  // chats after it for the group headers to carry counts.
  const ci = chat('thread-conv-ci', 'Fix flaky CI', 900, { lastVisitedAt: ago(1200) });
  const ciRequest: FixtureRequest = { id: 'conv-ci-request', kind: 'command', status: 'pending', responseCapability: { type: 'live' }, createdAt: ago(300), resolvedAt: null };
  add(ci.id, 1, 'user_message', { runId: 'conv-ci-1', messageId: 'conv-ci-m1', createdBy: 'user', creationSource: 'web', attachments: [], startedAt: ago(400), text: 'The CI keeps failing on the same test. Can you pin the Node version?' });
  add(ci.id, 2, 'approval_request', { runId: 'conv-ci-1', status: 'waiting', startedAt: ago(300), completedAt: null, requestId: ciRequest.id, requestKind: 'command',
    title: 'Pin Node in the workflow', expiresAt: ago(-20 * 60), reason: 'Sets node-version to 22.18 in the CI workflow.', prompt: 'sed -i s/node-version:.*/node-version:\\ 22.18/ .github/workflows/ci.yml',
    options: [{ decision: 'accept', label: 'Allow once' }, { decision: 'decline', label: 'Deny' }] });
  run(ci.id, 'conv-ci-1', 1, 'waiting', 400, null);
  Object.assign(ci, { status: 'waiting', activeRunId: 'conv-ci-1', latestRunId: 'conv-ci-1', latestRunStartedAt: ago(400), latestRunCompletedAt: null, pendingRuntimeRequest: { id: ciRequest.id, kind: 'command', blocking: true },
    latestVisibleMessage: { id: 'conv-ci-m2', role: 'assistant', text: 'Wants to pin Node.', updatedAt: ago(300) } });
  for (const [id, title, hours, text] of [['pnpm', 'Migrate to pnpm', 30, 'Done · lockfile 30% smaller'], ['readme', 'Rewrite the README for the open-source release', 26, 'Draft 3 ready, 1,240 words'],
    ['birthday', "Ana's birthday · restaurant + gift", 8, 'Booked a table for Saturday'], ['docker', 'Shrink the Docker image', 52, 'From 1.4 GB to 380 MB'],
    ['standup', 'Notes from standup', 76, 'Three follow-ups saved'], ['backup', 'Backup job report', 100, 'Last 7 nightly runs passed'], ['login', 'Login refactor', 120, 'Session library chosen']] as const)
    chat(`thread-conv-${id}`, title, hours * 3600, { latestVisibleMessage: { id: `conv-${id}-m`, role: 'assistant', text, updatedAt: ago(hours * 3600) } });

  // Beta has a few chats of its own, so the phone sheet's bot faces show a short list (frame c4wEW) beside Alpha's long one.
  for (const [id, title, hours, text] of [['week', 'Plan the week', 1, 'Mon focus, Wed review'], ['budget', 'Budget check', 5, 'Three subscriptions to cancel'],
    ['reading', 'Reading list', 30, '7 papers, 2 marked urgent'], ['packing', 'Trip packing', 72, 'Carry-on only']] as const)
    chat(`thread-conv-beta-${id}`, title, hours * 3600, { projectId: 'project-beta', latestVisibleMessage: { id: `conv-beta-${id}-m`, role: 'assistant', text, updatedAt: ago(hours * 3600) } });

  const requests = new Map<string, FixtureRequest[]>([[prod.id, [request]], [ci.id, [ciRequest]]]);
  const calls: { threadId: string; decision?: unknown }[] = [];
  return {
    requests, messages, inspect: () => ({ fixtureOnly: true, scenario: 'conversation', calls }), armFailure: () => false,
    respond(tag: string, payload: { type?: string; threadId?: string; requestId?: string; decision?: unknown }) {
      if (tag !== 'orchestration.dispatchCommand' || payload.type !== 'runtime-request.respond') return null;
      const waiting = [{ chat: prod, entry: request, run: 'conv-prod-2', card: 6 }, { chat: ci, entry: ciRequest, run: 'conv-ci-1', card: 2 }]
        .find((candidate) => candidate.chat.id === payload.threadId && candidate.entry.id === payload.requestId && candidate.entry.status === 'pending');
      if (!waiting) return { error: 'Unknown conversation request' };
      const { chat: answered } = waiting;
      waiting.entry.status = 'resolved';
      answered.pendingRuntimeRequest = null;
      Object.assign(answered, { status: 'idle', activeRunId: null, latestRunCompletedAt: ago(0) });
      const paused = runs.get(answered.id)!.find((entry) => entry.id === waiting.run);
      if (paused) Object.assign(paused, { status: 'completed', completedAt: ago(0) });
      const card = items.get(answered.id)!.find((entry) => entry.id === `${answered.id}-${waiting.card}`);
      if (card) Object.assign(card, { status: 'completed', completedAt: ago(0) });
      calls.push({ threadId: answered.id, decision: payload.decision });
      return { ok: true };
    },
  } satisfies FixtureInteractions & { messages: Map<string, FixtureMessage[]> };
}
