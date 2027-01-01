// Offline scope entries for dev previews start at 0x7000. Reserve the
// preceding id for the resident only, so a preview retains its test menus.
export const innkeeper = {
  netId: 0x6fff,
  npcType: 255,
  x: 123.84,
  y: 135.34,
  scale: 0.91,
  instances: new WeakSet<object>(),
} as const;
