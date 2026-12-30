// A complete deployment has no selection tags. Only the selective installer
// sets these, before boot reads a saved language or a server profile.
function installed(name: string) {
  const meta = globalThis.document?.querySelector?.<HTMLMetaElement>('meta[name="munew-' + name + '"]');
  return meta ? new Set(meta.content.trim().split(/\s+/)) : undefined;
}

export function installedVersions<T extends { id: string }>(registry: readonly T[]) {
  const ids = installed('editions');
  if (!ids) return registry;
  const result = registry.filter(v => ids.has(v.id === 'season6' ? 's6' : v.id));
  if (!result.length) throw Error('No supported edition installed');
  return result;
}

const folders: Record<string, string> = {
  en: 'Eng', bg: 'Bul', zh: 'Chi', fr: 'Fre', de: 'Ger', it: 'Ita', ja: 'Jpn',
  ko: 'Kor', pl: 'Pol', pt: 'Por', ro: 'Rom', ru: 'Rus', es: 'Spn', th: 'Tha', vi: 'Vie',
};

export function installedLanguages<T extends { code: string }>(layers: readonly T[], edition: string) {
  const codes = installed('languages-' + (edition === 'season6' ? 's6' : edition));
  return codes ? layers.filter(l => l.code === 'en' || !folders[l.code] || codes.has(folders[l.code])) : layers;
}
