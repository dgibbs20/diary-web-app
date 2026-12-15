// Checks where the AI chat scrolls (client/src/lib/chatScroll.ts): a user
// message goes to the bottom, an AI reply's start goes to the top of the
// panel, a loaded saved chat opens at its beginning, and id swaps / clears
// do nothing.
// Run: node scripts/check-chat-scroll.mjs
import { build } from 'esbuild';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const dir = mkdtempSync(join(tmpdir(), 'chat-scroll-'));
const out = join(dir, 'chatScroll.mjs');
try {
  await build({
    entryPoints: ['client/src/lib/chatScroll.ts'],
    bundle: true, format: 'esm', platform: 'node', outfile: out, logLevel: 'silent',
  });
  const { chatScrollAction, scrollTopForElementStart } = await import(pathToFileURL(out).href);

  const u = { role: 'user' };
  const a = { role: 'assistant' };

  // The user sends: bottom.
  assert.equal(chatScrollAction(1, [a, u], false), 'bottom');
  // An AI reply arrives: its start.
  assert.equal(chatScrollAction(2, [a, u, a], false), 'replyStart');
  // An error reply (assistant, local only) is a reply too.
  assert.equal(chatScrollAction(0, [a], false), 'replyStart');
  // Opening a saved chat ending in an AI reply: no scroll to that reply.
  assert.equal(chatScrollAction(0, [u, a, u, a], true), 'top');
  // A saved message's id swapped (same count), an edit, or a clear: nothing.
  assert.equal(chatScrollAction(3, [a, u, a], false), 'none');
  assert.equal(chatScrollAction(3, [], false), 'none');

  // Reply 900 px below the panel's top, panel scrolled 200, 16 px padding.
  assert.equal(scrollTopForElementStart(200, 100, 1000, 16), 200 + 900 - 16);
  // Already above the top: scrolls up to it, never below 0.
  assert.equal(scrollTopForElementStart(500, 100, 50, 16), 434);
  assert.equal(scrollTopForElementStart(0, 100, 110, 16), 0);

  console.log('chat scroll: all checks passed');
} finally {
  rmSync(dir, { recursive: true, force: true });
}
