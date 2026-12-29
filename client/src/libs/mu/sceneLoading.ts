type PlacedObject = {
  id: number;
  pos: { x: number; y: number; z: number };
};

// World creation is serialized. Only its dynamic map setup can borrow this
// list, before map fixups mutate records or the next warp takes ownership.
let creating: { map: number; objects: readonly PlacedObject[] } | undefined;

export async function withSceneObjects(
  map: number, objects: readonly PlacedObject[], create: () => Promise<void>
) {
  const scope = { map, objects };
  creating = scope;
  try {
    await create();
  } finally {
    if (creating === scope) creating = undefined;
  }
}

export function roomObjects(map: number) {
  return creating?.map === map ? creating.objects : undefined;
}

// Speculative character scenery shares the loader's container promises. Stop
// dispatching as soon as another scene owns the progress indicator.
export async function warmSceneModels(
  files: string[], load: (path: string) => Promise<void>, current: () => boolean,
  progress?: (fraction: number) => void
) {
  const total = files.length + 1;
  let next = 0, done = 1; // the already-loaded object list
  if (!current()) return;
  progress?.(done / total);
  async function worker() {
    while (next < files.length && current()) {
      const file = files[next++];
      try {
        await load(file);
      } catch {
        // The foreground loader retries a missing or failed model.
      }
      if (current()) progress?.(++done / total);
    }
  }
  await Promise.all(Array.from({ length: Math.min(4, files.length) }, worker));
}
