/** Unlock a clerk checklist once the end mark is on screen, or the scroll is at the bottom. */
export function checklistReachedEnd(scroll: HTMLElement, wasRead: boolean): boolean {
  const left = scroll.scrollHeight - (scroll.scrollTop + scroll.clientHeight);
  const end = scroll.querySelector('.receive-rules-end-mark');
  let endSeen = false;
  if (end && typeof end.getBoundingClientRect === 'function') {
    const box = scroll.getBoundingClientRect();
    const mark = end.getBoundingClientRect();
    endSeen = mark.height > 0 && mark.bottom <= box.bottom + 1 && mark.top >= box.top - 1;
  }
  if (wasRead) return left <= 72 || endSeen;
  return left <= 28 || endSeen;
}
