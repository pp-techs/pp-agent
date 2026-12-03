/**
 * `ids` with `id` moved into `gap`, a position between items counted before the move (0 is above
 * the first, `ids.length` below the last). The same array when that changes nothing.
 */
export function moveTo(ids: string[], id: string, gap: number): string[] {
  const from = ids.indexOf(id);
  if (from === -1 || gap === from || gap === from + 1) return ids;
  const next = ids.toSpliced(from, 1);
  next.splice(gap > from ? gap - 1 : gap, 0, id);
  return next;
}
