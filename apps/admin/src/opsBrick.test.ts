import test from 'node:test';
import assert from 'node:assert/strict';
import {
  EBAY_MARKDOWN_BRICK_KEY,
  EBAY_MARKDOWN_RENEW_DAYS,
  ebayMarkdownBrickCopy,
  parseOpsBrick,
} from './opsBrick.ts';

test('parseOpsBrick requires key + due_at', () => {
  assert.equal(parseOpsBrick(null), null);
  assert.equal(parseOpsBrick({ title: 'x' }), null);
  const brick = parseOpsBrick({
    key: EBAY_MARKDOWN_BRICK_KEY,
    title: 'Renew',
    body: 'Do it',
    due_at: '2026-12-08T12:00:00Z',
    renew_days: EBAY_MARKDOWN_RENEW_DAYS,
  });
  assert.ok(brick);
  assert.equal(brick!.key, EBAY_MARKDOWN_BRICK_KEY);
  assert.equal(brick!.renew_days, 45);
});

test('ebay markdown copy names the renew window', () => {
  const copy = ebayMarkdownBrickCopy('2026-12-08T20:00:00Z');
  assert.match(copy.title, /markdown/i);
  assert.match(copy.body, /45/);
  assert.match(copy.body, /Pacific/);
});
