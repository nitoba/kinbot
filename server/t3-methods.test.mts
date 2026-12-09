// Every `orchestration.*` method the app's own code names must be one T3 Code has (#190: `orchestration.getShellSnapshot` passed the
// tests against a fake that answered it, and failed against T3).
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { REAL_ORCHESTRATION_METHODS, realT3, unknownT3Method } from '../scripts/t3-methods.mts';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SOURCES = ['server', 'shared', 'web/src'];
const isSource = (name: string) => /\.(mts|ts|tsx)$/.test(name) && !/\.test\.(mts|ts|tsx)$/.test(name);

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === 'node_modules' ? [] : sourceFiles(full);
    return isSource(entry.name) ? [full] : [];
  });
}

test('the app calls only orchestration methods T3 Code has', () => {
  const unknown: string[] = [];
  for (const file of SOURCES.flatMap((dir) => sourceFiles(path.join(root, dir)))) {
    for (const [, method] of readFileSync(file, 'utf8').matchAll(/["'`](orchestration\.[A-Za-z]+)["'`]/g)) {
      if (!REAL_ORCHESTRATION_METHODS.has(method)) unknown.push(`${path.relative(root, file)}: ${method}`);
    }
  }
  assert.deepEqual(unknown, []);
});

test('a fake T3 made with realT3 refuses a method T3 Code does not have, and passes the rest through', async () => {
  assert.equal(unknownT3Method('orchestration.subscribeShell'), null);
  assert.equal(unknownT3Method('projects.mutate'), null);
  assert.equal(unknownT3Method('orchestration.getShellSnapshot'), 'Unknown RPC method: orchestration.getShellSnapshot');
  const fake = realT3({ call: async (tag: string) => tag, stream: (tag: string) => ({ tag }) });
  assert.equal(await fake.call('orchestration.getThreadProjection'), 'orchestration.getThreadProjection');
  await assert.rejects(fake.call('orchestration.madeUp'), /Unknown RPC method: orchestration\.madeUp/);
  assert.throws(() => fake.stream('orchestration.madeUp'), /Unknown RPC method/);
  const pool = realT3({ call: async (_environmentId: string, tag: string) => tag }, 1);
  await assert.rejects(pool.call('env-nas', 'orchestration.getShellSnapshot'), /Unknown RPC method/);
});
