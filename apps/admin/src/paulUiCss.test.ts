import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const css = readFileSync(join(dirname(fileURLToPath(import.meta.url)), 'paul-ui.css'), 'utf8');

test('paul-ui.css does not @import Google Fonts (blocks whole admin CSS on store phones)', () => {
  assert.doesNotMatch(css, /@import\s+url\(['"]?https?:\/\/fonts\.googleapis/i);
});

test('replacement dialog stays opaque above the phone page', () => {
  assert.match(css, /\.app-mode-root \.mboard-modal \{[\s\S]*?z-index:\s*90\s*!important/i);
  assert.match(css, /\.app-mode-root \.mboard-modal-card \{[\s\S]*?background-color:\s*var\(--paul-surface\)\s*!important/i);
  assert.match(css, /\.mboard-modal-card \.ticket \{[\s\S]*?background-color:\s*var\(--paul-bg\)\s*!important/i);
});

test('paul tab bar is pinned to the screen bottom and clears the home indicator', () => {
  assert.match(css, /\.app-mode-root \.app-tabbar \{[\s\S]*?bottom:\s*0\s*!important/i);
  assert.match(
    css,
    /\.app-mode-root \.app-tabbar \{[\s\S]*?padding:\s*4px 6px var\(--floor-tab-safe,\s*env\(safe-area-inset-bottom,\s*0px\)\)\s*!important/i,
  );
});

test('phone dock uses text labels from the inventory board', async () => {
  const board = await import('node:fs/promises').then((fs) => fs.readFile(new URL('./inventory-board.css', import.meta.url), 'utf8'));
  assert.match(board, /\.app-tabbar svg \{ display: none; \}/);
  assert.match(board, /font-weight: 700 !important/);
  assert.match(board, /html\.app-mode \.inv-card \.app-thumb \{[\s\S]*?font-size: 10px;/);
});
