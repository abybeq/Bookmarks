// ============================================
// RAINDROP SYNC: ORDER HELPERS
// Raindrop keeps links and subcollections as two separate lists. The browser
// keeps one mixed list per folder. These helpers move as few items as
// possible, because every Raindrop move is one network request.
// ============================================

export interface Move<T> {
  id: T;
  /** Position in the list after the item is taken out (insert-at-index). */
  index: number;
}

/** Indexes (into `values`) of one longest strictly increasing run. */
function longestIncreasing(values: number[]): number[] {
  const tails: number[] = [];
  const previous = new Array<number>(values.length).fill(-1);
  for (let i = 0; i < values.length; i++) {
    let low = 0, high = tails.length;
    while (low < high) {
      const middle = (low + high) >> 1;
      if (values[tails[middle]] < values[i]) low = middle + 1; else high = middle;
    }
    if (low > 0) previous[i] = tails[low - 1];
    tails[low] = i;
  }
  const result: number[] = [];
  for (let i = tails.length ? tails[tails.length - 1] : -1; i >= 0; i = previous[i]) result.push(i);
  return result.reverse();
}

/**
 * Plans moves that turn `current` into `target` (same items, other order).
 * Items that keep their relative order stay put; only the rest move.
 * `forced` items always move, for example new ones whose position is unknown.
 * Each move puts the item right after its predecessor in `target`.
 */
export function planMoves<T>(current: T[], target: T[], forced: ReadonlySet<T> = new Set()): Move<T>[] {
  const position = new Map(current.map((id, index) => [id, index]));
  // Positions in `current` for target items that may stay put.
  const candidates: number[] = [];
  const candidateIds: T[] = [];
  for (const id of target) {
    if (forced.has(id) || !position.has(id)) continue;
    candidates.push(position.get(id)!);
    candidateIds.push(id);
  }
  const stay = new Set(longestIncreasing(candidates).map(index => candidateIds[index]));
  const list = current.filter(id => target.includes(id));
  for (const id of target) if (!list.includes(id)) list.push(id);
  const moves: Move<T>[] = [];
  for (let t = 0; t < target.length; t++) {
    const id = target[t];
    if (stay.has(id)) continue;
    list.splice(list.indexOf(id), 1);
    const index = t === 0 ? 0 : list.indexOf(target[t - 1]) + 1;
    list.splice(index, 0, id);
    moves.push({ id, index });
  }
  return moves;
}

/**
 * Builds a folder's new mixed order. Items picked by `inGroup` keep the slots
 * they already occupy, but are placed into those slots in `groupOrder`.
 * Everything else stays exactly where it is. This is how the browser keeps
 * its own mix of folders and links while Raindrop decides each list's order.
 */
export function fillSlots(children: string[], inGroup: (id: string) => boolean, groupOrder: string[]): string[] {
  const queue = groupOrder.filter(id => children.includes(id) && inGroup(id));
  const queued = new Set(queue);
  const result = children.slice();
  let next = 0;
  for (let i = 0; i < result.length; i++) {
    if (queued.has(result[i])) result[i] = queue[next++];
  }
  return result;
}

/** True when two lists hold the same items in the same order. */
export function sameOrder<T>(a: T[], b: T[]): boolean {
  return a.length === b.length && a.every((value, index) => value === b[index]);
}

/** Keeps only the items present in `keep`, preserving order. */
export function onlyIn<T>(list: T[], keep: ReadonlySet<T>): T[] {
  return list.filter(id => keep.has(id));
}
