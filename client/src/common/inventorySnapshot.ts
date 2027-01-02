/** F3/10 holds both grids. Commit only a complete, decoded snapshot. */
export function replaceInventory<T>(
  entries: readonly { slot: number; item: T }[],
  bag: (T | null)[],
  stall: (T | null)[],
  firstStallSlot: number
): boolean {
  const seen = new Set<number>();
  for (const { slot } of entries) {
    if (!Number.isInteger(slot) || slot < 0 || slot >= firstStallSlot + stall.length ||
        seen.has(slot)) return false;
    seen.add(slot);
  }
  // Keep MobX observers on the original grids. Extension slots can be
  // beyond the initial bag allocation, but never inside the personal shop.
  bag.fill(null);
  stall.fill(null);
  for (const { slot, item } of entries) {
    if (slot < firstStallSlot) bag[slot] = item;
    else stall[slot - firstStallSlot] = item;
  }
  return true;
}
