import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.dirname(fileURLToPath(import.meta.url));

test('Settings does not show the shipping labels note', async () => {
  const associate = await readFile(path.join(root, 'AssociateSettings.tsx'), 'utf8');
  const settings = await readFile(path.join(root, 'SettingsPage.tsx'), 'utf8');
  assert.doesNotMatch(associate, /Shipping labels|LabelPaperSetting|4×6 label/);
  assert.doesNotMatch(settings, /Shipping labels|LabelPaperSetting|4×6 label/);
});
