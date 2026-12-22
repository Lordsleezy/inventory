import test from 'node:test';
import assert from 'node:assert/strict';
import { checklistReachedEnd } from './checklistScroll.ts';

function scrollBox(opts: { scrollTop: number; scrollHeight: number; clientHeight: number; endTop: number; endBottom: number }) {
  return {
    scrollTop: opts.scrollTop,
    scrollHeight: opts.scrollHeight,
    clientHeight: opts.clientHeight,
    getBoundingClientRect: () => ({ top: 100, bottom: 100 + opts.clientHeight, height: opts.clientHeight }),
    querySelector: () => ({
      getBoundingClientRect: () => ({ top: opts.endTop, bottom: opts.endBottom, height: opts.endBottom - opts.endTop }),
    }),
  } as unknown as HTMLElement;
}

test('checklist unlocks when the end mark is visible even if padding leaves the scroll short of the bottom', () => {
  const el = scrollBox({ scrollTop: 400, scrollHeight: 520, clientHeight: 80, endTop: 150, endBottom: 172 });
  assert.equal(checklistReachedEnd(el, false), true);
});

test('checklist stays locked while the end mark is still below the scroll box', () => {
  const el = scrollBox({ scrollTop: 200, scrollHeight: 520, clientHeight: 80, endTop: 190, endBottom: 212 });
  assert.equal(checklistReachedEnd(el, false), false);
});

test('checklist stays unlocked until the clerk scrolls clearly back up', () => {
  const stillNear = scrollBox({ scrollTop: 380, scrollHeight: 520, clientHeight: 80, endTop: 190, endBottom: 212 });
  const scrolledUp = scrollBox({ scrollTop: 300, scrollHeight: 520, clientHeight: 80, endTop: 220, endBottom: 242 });
  assert.equal(checklistReachedEnd(stillNear, true), true);
  assert.equal(checklistReachedEnd(scrolledUp, true), false);
});
