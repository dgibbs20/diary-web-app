// Checks the quick chat history the web sends to /api/ai/companion
// (client/src/lib/companionHistory.ts): media goes as not_on_device notes,
// videos say kind 'video' (so the server adds what is said in them), and a
// slow media-records load never blocks a message for long.
// Run: node scripts/check-companion-history.mjs
import { build } from 'esbuild';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const dir = mkdtempSync(join(tmpdir(), 'companion-history-'));
const out = join(dir, 'companionHistory.mjs');
try {
  await build({
    entryPoints: ['client/src/lib/companionHistory.ts'],
    bundle: true,
    format: 'esm',
    platform: 'node',
    outfile: out,
    logLevel: 'silent',
  });
  const { buildCompanionHistory, hasUnknownMediaKind, withTimeout } = await import(pathToFileURL(out).href);

  const P = '11111111-1111-4111-8111-111111111111';
  const V = '22222222-2222-4222-8222-222222222222';
  const messages = [
    { role: 'user', content: 'look', mediaIds: [P, V] },
    { role: 'assistant', content: 'Nice.' },
    { role: 'user', content: 'and?' },
  ];

  // Videos are noted as videos; photos as before (no kind needed).
  const kinds = { [P]: 'image', [V]: 'video' };
  assert.deepEqual(buildCompanionHistory(messages, true, kinds), [
    {
      role: 'user',
      content: 'look',
      media_ids: [P, V],
      media_notes: [
        { id: P, reason: 'not_on_device', kind: 'image' },
        { id: V, reason: 'not_on_device', kind: 'video' },
      ],
    },
    { role: 'assistant', content: 'Nice.' },
    { role: 'user', content: 'and?' },
  ]);
  // Unknown kind: no kind key (the server checks its records).
  assert.deepEqual(buildCompanionHistory(messages, true, {})[0].media_notes,
    [{ id: P, reason: 'not_on_device' }, { id: V, reason: 'not_on_device' }]);
  // Journal-entry chats never send per-turn media.
  assert.deepEqual(buildCompanionHistory(messages, false, kinds)[0], { role: 'user', content: 'look' });
  // Never attachments from the web.
  assert.ok(buildCompanionHistory(messages, true, kinds).every(t => !('attachments' in t)));

  assert.equal(hasUnknownMediaKind(messages, true, {}), true);
  assert.equal(hasUnknownMediaKind(messages, true, kinds), false);
  assert.equal(hasUnknownMediaKind(messages, false, {}), false);

  assert.deepEqual(await withTimeout(Promise.resolve({ [V]: 'video' }), 50, {}), { [V]: 'video' });
  assert.deepEqual(await withTimeout(new Promise(() => {}), 20, {}), {});
  assert.deepEqual(await withTimeout(Promise.reject(new Error('offline')), 50, {}), {});

  console.log('companion history: all checks passed');
} finally {
  rmSync(dir, { recursive: true, force: true });
}
