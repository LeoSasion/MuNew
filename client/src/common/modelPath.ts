// Keep producer, picker, cache upgrades and the renderer on the same keys.
// Special items can repeat a basename in different event subdirectories.
export function modelPath(path: string) {
  const m = /^\.\/game-assets\/(Object[0-9]+|Monster|NPC|Item|Skill|Effect|Logo)\/((?:[\w-]+\/)?[^/?#%\\]+\.glb)$/.exec(path);
  if (!m) return;
  const [, folder, name] = m;
  if (name.includes('/') && folder !== 'Item' && folder !== 'Effect') return;
  return { folder, name, predownloadOnly: /^(Item|Skill|Effect|Logo)$/.test(folder) };
}

// A core-only deployment has no scene catalogs. Do not probe those URLs.
export function modelScope(query: URLSearchParams): boolean | 'core' {
  if (query.has('nogz')) return false;
  if (query.get('sharedModels') === '1') return true;
  return query.get('sharedCore') === '1' && 'core';
}
