// prepare.py fills this table only in the local checkout. Missing entries
// keep the original loader, while [] is a verified world without cards.
const baked: {
  palette?: readonly string[];
  worlds?: Readonly<Record<number, readonly number[]>>;
} = /* local grass */ {};

export function localGrass(world: number): Uint8Array | undefined {
  const slots = baked.worlds?.[world];
  if (!slots) return;
  if (!slots.length) return new Uint8Array(0);
  if (slots.length !== 3) return;
  const bytes = new Uint8Array(64 * 3 * 4);
  for (const [slot, index] of slots.entries()) {
    if (index === -1) continue;
    const text = baked.palette?.[index];
    if (!text) return;
    const rgb = atob(text);
    if (rgb.length !== 64 * 3) return;
    for (let row = 0; row < 64; row++) {
      const at = (row * 3 + slot) * 4;
      for (let channel = 0; channel < 3; channel++)
        bytes[at + channel] = rgb.charCodeAt(row * 3 + channel);
      bytes[at + 3] = 255;
    }
  }
  return bytes;
}
