import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const css = readFileSync(join(dirname(fileURLToPath(import.meta.url)), 'paul-ui.css'), 'utf8');

test('paul-ui.css does not @import Google Fonts (blocks whole admin CSS on store phones)', () => {
  assert.doesNotMatch(css, /@import\s+url\(['"]?https?:\/\/fonts\.googleapis/i);
});

test('paul tab bar is pinned to the screen bottom and clears the home indicator', () => {
  assert.match(css, /\.app-mode-root \.app-tabbar \{[\s\S]*?bottom:\s*0\s*!important/i);
  assert.match(
    css,
    /\.app-mode-root \.app-tabbar \{[\s\S]*?padding:\s*4px 6px var\(--floor-tab-safe,\s*env\(safe-area-inset-bottom,\s*0px\)\)\s*!important/i,
  );
});
