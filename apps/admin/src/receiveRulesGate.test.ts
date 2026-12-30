import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

test('receive rules gate covers the clerk checklist and entry chooser', async () => {
  const gate = await readFile(new URL('./ReceiveRulesGate.tsx', import.meta.url), 'utf8');
  assert.match(gate, /READ BEFORE DOING INVENTORY/);
  assert.doesNotMatch(gate, /Receive checklist/);
  assert.match(gate, /885909950824/);
  assert.match(gate, /Wrong photo/);
  assert.match(gate, /last step \(Review\)/);
  assert.match(gate, /missing parts/i);
  assert.match(gate, /Mark the item Used/);
  assert.match(gate, /Do not list \/ Do not ship/);
  assert.match(gate, /Receive issue ticket/);
  assert.doesNotMatch(gate, /\bcarton\b/i);
  assert.match(gate, /Continue/);
  assert.match(gate, /Scroll to bottom to continue/);
  assert.doesNotMatch(gate, /Scroll for more rules/);
  assert.match(gate, /Don.t ask again for today/);
  assert.match(gate, /receive-rules-skip-today-reserve/);
  assert.match(gate, /checklistReachedEnd/);
  assert.match(gate, /setReceiveRulesSkippedToday/);
  assert.doesNotMatch(gate, /scroll all the way down/);
  assert.match(gate, /disabled=\{!readAll\}/);
  assert.match(gate, /Barcode scan/);
  assert.match(gate, /Video scan/);
  assert.match(gate, /Manual entry/);
  assert.match(gate, /receive-rules-scroll/);

  const app = await readFile(new URL('./appMode/AppReceive.tsx', import.meta.url), 'utf8');
  assert.match(app, /ReceiveRulesGate/);
  assert.match(app, /isReceiveRulesSkippedToday/);
  assert.match(app, /pickMethod/);
  assert.match(app, /setGate\(storePhone \? null : 'choose'\)/);
  assert.match(app, /skipChoose=\{storePhone\}/);

  const desk = await readFile(new URL('./GatedReceivePanel.tsx', import.meta.url), 'utf8');
  assert.match(desk, /ReceiveRulesGate/);
  assert.match(desk, /isReceiveRulesSkippedToday/);
  assert.match(desk, /initialManual/);

  const wizard = await readFile(new URL('./ReceiveWizard.tsx', import.meta.url), 'utf8');
  assert.match(wizard, /entry === 'manual' \? 'photo'/);
  assert.match(wizard, /if \(entry === 'manual'\) return;/);
  const panel = await readFile(new URL('./ReceivePanel.tsx', import.meta.url), 'utf8');
  assert.match(panel, /initialManual \? 'manual'/);
});
